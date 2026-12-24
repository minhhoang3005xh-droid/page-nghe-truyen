/* Tạo giọng đọc Piper ngay trong trình duyệt (chạy nền, không làm đứng giao diện). */
const ORT = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/";
const PHON = "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize";
const CACHE = "giong-doc-v1";

importScripts(ORT + "ort.wasm.min.js", PHON + ".js");
ort.env.wasm.wasmPaths = ORT;
// GitHub Pages không đặt được header COOP/COEP nên chỉ dùng được 1 luồng.
ort.env.wasm.numThreads = 1;

let phonFiles = null;
let current = null; // { url, session, config }

async function cachedFetch(url, onProgress) {
  let cache = null;
  try {
    cache = await caches.open(CACHE);
    const hit = await cache.match(url);
    if (hit) return await hit.arrayBuffer();
  } catch { /* chế độ ẩn danh có thể chặn cache: vẫn tải bình thường */ }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Không tải được giọng đọc (HTTP ${res.status})`);
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onProgress?.(got, total);
  }
  const blob = new Blob(parts);
  try { await cache?.put(url, new Response(blob)); } catch { /* hết chỗ lưu: bỏ qua */ }
  return await blob.arrayBuffer();
}

async function loadPhonemizer() {
  phonFiles ??= Promise.all([cachedFetch(PHON + ".wasm"), cachedFetch(PHON + ".data")])
    .catch((e) => { phonFiles = null; throw e; });
  return await phonFiles;
}

async function phonemize(text, voice) {
  const [wasmBinary, data] = await loadPhonemizer();
  return await new Promise((resolve, reject) => {
    let err = "";
    createPiperPhonemize({
      wasmBinary,
      getPreloadedPackage: () => data,
      locateFile: (f) => PHON.slice(0, PHON.lastIndexOf("/") + 1) + f,
      print: (line) => { try { resolve(JSON.parse(line).phonemes); } catch (e) { reject(e); } },
      printErr: (line) => { err += line + "\n"; },
    }).then((m) => {
      m.callMain(["-l", voice, "--input", JSON.stringify([{ text }]), "--espeak_data", "/espeak-ng-data"]);
      reject(new Error(err || "Không phân tích được âm vị")); // vô hại nếu đã resolve
    }).catch(reject);
  });
}

async function loadVoice(url, id) {
  if (current?.url === url) return current;
  const config = JSON.parse(new TextDecoder().decode(await cachedFetch(url + ".json")));
  const model = await cachedFetch(url, (got, total) => postMessage({ type: "progress", id, got, total }));
  await current?.session.release();
  current = null;
  const session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ["wasm"] });
  current = { url, session, config };
  return current;
}

function toIds(phonemes, map) {
  const ids = [...map["^"], ...map["_"]];
  for (const p of phonemes) if (map[p]) ids.push(...map[p], ...map["_"]);
  ids.push(...map["$"]);
  return ids;
}

function toWav(pcm, rate) {
  // Chỉ hạ âm lượng khi vượt ngưỡng, và chèn khoảng lặng ngắn cho tự nhiên giữa các câu.
  let peak = 0;
  for (const v of pcm) peak = Math.max(peak, Math.abs(v));
  const gain = peak > 1 ? 1 / peak : 1;
  const n = pcm.length + Math.round(rate * 0.2);
  const view = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o, s) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); view.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, "data"); view.setUint32(40, n * 2, true);
  for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, pcm[i] * gain * 32767, true);
  return new Blob([view.buffer], { type: "audio/wav" });
}

/** Làm dịu tiếng: giảm nhẹ phần âm cao gắt (trộn với bản đã lọc thông thấp). */
function soften(pcm, rate, amount) {
  const k = 1 - Math.exp((-2 * Math.PI * 3200) / rate), out = new Float32Array(pcm.length);
  let low = 0;
  for (let i = 0; i < pcm.length; i++) { low += k * (pcm[i] - low); out[i] = pcm[i] * (1 - amount) + low * amount; }
  return out;
}

// tune (tùy chọn) = { pitch, slow, noise, rhythm, soft }: tinh chỉnh một giọng có sẵn thành giọng mới.
async function synth({ id, url, speaker, tune = {}, text }) {
  const { session, config } = await loadVoice(url, id);
  const ids = toIds(await phonemize(text, config.espeak.voice), config.phoneme_id_map);
  const inf = config.inference, rate = config.audio.sample_rate, pitch = tune.pitch ?? 1;
  const feeds = {
    input: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
    input_lengths: new ort.Tensor("int64", BigInt64Array.of(BigInt(ids.length)), [1]),
    scales: new ort.Tensor("float32", Float32Array.of(tune.noise ?? inf.noise_scale, inf.length_scale * pitch * (tune.slow ?? 1), tune.rhythm ?? inf.noise_w), [3]),
  };
  if (config.num_speakers > 1) feeds.sid = new ort.Tensor("int64", BigInt64Array.of(BigInt(speaker || 0)), [1]);
  const { output } = await session.run(feeds);
  // Nâng cao độ bằng cách phát nhanh hơn; length_scale ở trên đã kéo dài bù lại nên nhịp đọc không đổi.
  return toWav(tune.soft ? soften(output.data, rate, tune.soft) : output.data, Math.round(rate * pitch));
}

// Xử lý lần lượt từng câu; câu đã bị hủy (đổi giọng, tua) thì bỏ qua.
let queue = Promise.resolve();
const cancelled = new Set();
onmessage = ({ data }) => {
  if (data.type === "cancel") { cancelled.add(data.id); return; }
  queue = queue.then(async () => {
    if (cancelled.delete(data.id)) return;
    try {
      postMessage({ type: "done", id: data.id, blob: await synth(data) });
    } catch (e) {
      postMessage({ type: "error", id: data.id, message: String(e?.message || e) });
    }
    cancelled.delete(data.id);
  });
};
