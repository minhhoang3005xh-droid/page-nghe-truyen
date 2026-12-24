// Bộ phát: chia chương thành câu, tạo giọng trước cho cả chương, ghép các câu thành file dài để phát liền và báo vị trí đang đọc.

const PIPER = "https://huggingface.co/rhasspy/piper-voices/resolve/main/vi/vi_VN/";
const VIVOS = PIPER + "vivos/x_low/vi_VN-vivos-x_low.onnx";
// Bộ 5 giọng của CakeByVPBank (giấy phép MIT), ghim đúng phiên bản đã thử. Các giọng dùng chung một file tải.
const BAC = "https://huggingface.co/CakeByVPBank/piper-pgl-v4-vi_VN-version39_epoch39/resolve/8ea50134bea762f6a1faac671e1a33c41871289c/vi_VN-csa-voice-piper-v3-medium.onnx";
export const VOICES = [
  { id: "bac-ngoc-lan", name: "Nữ Bắc – Ngọc Lan", url: BAC, speaker: 0 },
  { id: "nu-cao-bac", name: "Nữ Bắc – cao, trẻ trung", url: BAC, speaker: 3, tune: { pitch: 1.1, slow: 1.1, soft: -0.3 } },
  { id: "ngot-ngao", name: "Nữ Bắc – ngọt ngào", url: BAC, speaker: 0, tune: { pitch: 1.04, slow: 1.12, noise: 0.5, soft: 0.3 } },
  { id: "bac-thu-ha", name: "Nữ Bắc – Thu Hà", url: BAC, speaker: 3 },
  { id: "bac-minh-anh", name: "Nữ Bắc – Minh Anh", url: BAC, speaker: 1 },
  { id: "bac-quang-huy", name: "Nam Bắc – Quang Huy", url: BAC, speaker: 2 },
  { id: "vais1000", name: "Nữ – rõ nét (tải 63 MB)", old: true, url: PIPER + "vais1000/medium/vi_VN-vais1000-medium.onnx" },
  { id: "25hours", name: "Nữ – nhẹ nhàng (tải 63 MB)", old: true, url: PIPER + "25hours_single/low/vi_VN-25hours_single-low.onnx" },
  { id: "vivos-57", name: "Nam – trầm (tải 28 MB)", old: true, url: VIVOS, speaker: 57 },
  { id: "vivos-29", name: "Nam – vừa (tải 28 MB)", old: true, url: VIVOS, speaker: 29 },
  { id: "vivos-41", name: "Nam – sáng (tải 28 MB)", old: true, url: VIVOS, speaker: 41 },
  { id: "vivos-18", name: "Nữ – trầm (tải 28 MB)", old: true, url: VIVOS, speaker: 18 },
];
export const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const WAV_HEAD = 44; // số byte phần đầu file WAV do tts-worker.js tạo
const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";

/** Giọng tiếng Việt có sẵn trên thiết bị. */
export function deviceVoices() {
  return (globalThis.speechSynthesis?.getVoices() ?? []).filter((v) => /^vi\b/i.test(v.lang.replace("_", "-")))
    .map((v) => ({ id: "device:" + v.voiceURI, name: `Giọng máy – ${v.name}`, device: v }));
}
const findVoice = (id) => [...VOICES, ...deviceVoices()].find((v) => v.id === id) ?? VOICES[0];

/** Chia các đoạn văn thành câu vừa phải để bắt đầu nghe nhanh. */
export function toChunks(paras, max = 200) {
  const out = [];
  paras.forEach((p, para) => {
    let buf = "";
    const push = () => { if (/[\p{L}\p{N}]/u.test(buf)) out.push({ para, text: buf.trim() }); buf = ""; };
    for (const sentence of p.match(/[^.!?…]+[.!?…]*["”’»)\]]*\s*|[.!?…]+\s*/gu) ?? []) {
      // Câu quá dài thì cắt tiếp ở dấu phẩy, không có dấu phẩy thì cắt ở khoảng trắng.
      const parts = sentence.length <= max * 1.5 ? [sentence]
        : (sentence.match(/[^,;:]+[,;:]?\s*/g) ?? [sentence]).flatMap((s) => s.match(new RegExp(`.{1,${max}}(?:\\s|$)|.{1,${max}}`, "gsu")) ?? []);
      for (const part of parts) {
        if (buf && buf.length + part.length > max) push();
        buf += part;
      }
    }
    push();
  });
  return out;
}

// ------------------------------------------------------------------ Tạo giọng Piper

let worker = null, seq = 0;
const jobs = new Map(); // id -> { resolve, reject, onProgress }

function startWorker() {
  worker = new Worker(new URL("tts-worker.js", import.meta.url));
  worker.onmessage = ({ data }) => {
    const job = jobs.get(data.id);
    if (!job) return;
    if (data.type === "progress") return job.onProgress?.(data.got, data.total);
    jobs.delete(data.id);
    if (data.type === "done") job.resolve(data.blob); else job.reject(new Error(data.message));
  };
  worker.onerror = (e) => {
    e.preventDefault?.();
    for (const job of jobs.values()) job.reject(new Error("Không khởi động được bộ tạo giọng đọc"));
    jobs.clear(); worker.terminate(); worker = null;
  };
}

function synth(voice, text, onProgress) {
  if (!worker) startWorker();
  const id = ++seq;
  const promise = new Promise((resolve, reject) => jobs.set(id, { resolve, reject, onProgress }));
  worker.postMessage({ id, url: voice.url, speaker: voice.speaker, tune: voice.tune, text });
  return { promise, cancel() { if (jobs.delete(id)) worker?.postMessage({ type: "cancel", id }); } };
}

// ------------------------------------------------------------------ Bộ phát

/**
 * on: { state(playing), para(n), progress(0..1), status(text), ended(), error(message) }
 */
export function createPlayer(audio, on) {
  let chunks = [], pos = 0, playing = false, run = 0;
  let starts = [0]; // số ký tự đứng trước từng câu, để tính đã nghe bao nhiêu phần chương
  let voice = VOICES[0], rate = 1;
  let key = "", next = null; // next: chương sau { key, chunks }, tạo sẵn khi xong chương đang nghe
  // File đang nằm trong thẻ audio gồm nhiều câu ghép liền: { key, from, to, begins: giây bắt đầu của từng câu }.
  // Đổi file lúc khóa màn hình nghe khựng một nhịp, nên mỗi file gom hết các câu đã tạo xong.
  let file = null, fileUrl = "";
  const made = new Map(); // "chương|câu" -> { blob, seconds }
  const making = new Map(); // "chương|câu" -> việc đang giao cho bộ tạo giọng
  let waiter = null; // { k, resolve, reject }: câu đang phải chờ để phát

  audio.preservesPitch = true;

  // ---- Tạo giọng: câu cần nghe trước, rồi tới hết chương, rồi chương sau

  function cancelMaking(keep = () => false) {
    for (const [k, job] of making) if (!keep(k)) { making.delete(k); job.cancel(); }
  }
  function forget(keep = () => false) {
    cancelMaking(keep);
    for (const k of made.keys()) if (!keep(k)) made.delete(k);
  }
  function pick() {
    const free = (k) => !made.has(k) && !making.has(k);
    for (let n = pos; n < chunks.length; n++) if (free(`${key}|${n}`)) return [`${key}|${n}`, chunks[n].text];
    for (let n = 0; n < (next?.chunks.length ?? 0); n++) if (free(`${next.key}|${n}`)) return [`${next.key}|${n}`, next.chunks[n].text];
    return null;
  }
  function pump() {
    // Chỉ giao 2 câu một lúc, để khi tua thì câu mới được làm gần như ngay
    while (playing && !voice.device && making.size < 2) {
      const job = pick();
      if (!job) return;
      make(...job);
    }
  }
  async function make(k, text) {
    const job = synth(voice, text, (got, total) => {
      if (playing) on.status(total ? `Đang tải giọng đọc lần đầu… ${Math.round((got / total) * 100)}%` : "Đang tải giọng đọc lần đầu…");
    });
    making.set(k, job);
    try {
      const blob = await job.promise;
      const bytesPerSecond = new DataView(await blob.slice(0, WAV_HEAD).arrayBuffer()).getUint32(28, true);
      if (making.get(k) !== job) return; // đã hủy vì tua hoặc đổi giọng
      const seconds = (blob.size - WAV_HEAD) / bytesPerSecond;
      making.delete(k); made.set(k, { blob, seconds });
      timed.chars += text.length; timed.seconds += seconds;
      if (waiter?.k === k) { waiter.resolve(); waiter = null; }
      pump();
    } catch (e) {
      if (making.get(k) !== job) return;
      making.delete(k); // không giao tiếp nữa; tới lượt câu này thì step() thử lại
      if (waiter?.k === k) { waiter.reject(e); waiter = null; }
      else if (waiter) pump();
    }
  }
  const need = (k) => made.has(k) ? Promise.resolve() : new Promise((resolve, reject) => { waiter = { k, resolve, reject }; });

  /** Ghép các câu liền nhau đã tạo xong, bắt đầu từ câu hiện tại, thành một file WAV. */
  async function join() {
    const parts = [], begins = [0], from = pos, of = key;
    for (let n = from; made.has(`${of}|${n}`); n++) {
      const { blob, seconds } = made.get(`${of}|${n}`);
      parts.push(blob); begins.push(begins.at(-1) + seconds);
    }
    const head = new DataView(await parts[0].slice(0, WAV_HEAD).arrayBuffer());
    const size = parts.reduce((sum, b) => sum + b.size - WAV_HEAD, 0);
    head.setUint32(4, 36 + size, true); head.setUint32(40, size, true);
    const blob = new Blob([head.buffer, ...parts.map((b) => b.slice(WAV_HEAD))], { type: "audio/wav" });
    return { blob, file: { key: of, from, to: from + parts.length, begins } };
  }

  // ---- Vị trí

  const covers = (n) => !!file && file.key === key && n >= file.from && n < file.to;
  // Mức khởi điểm, để tổng thời gian không nhảy mạnh khi mới tạo được vài câu
  const GUESS = { chars: 1000, seconds: 70 };
  let timed = { ...GUESS };
  const lengthOf = (n) => made.get(`${key}|${n}`)?.seconds ?? chunks[n].text.length * timed.seconds / timed.chars;
  /** Số giây đã đọc trong câu hiện tại. */
  const inside = () => covers(pos) ? Math.min(lengthOf(pos), Math.max(0, audio.currentTime - file.begins[pos - file.from])) : 0;

  function report() {
    const total = starts.at(-1), n = Math.min(pos, chunks.length);
    const part = n < chunks.length ? inside() / lengthOf(n) : 0;
    on.progress(total ? (starts[n] + part * ((starts[n + 1] ?? total) - starts[n])) / total : 0);
  }
  // Màn hình khóa chỉ biết file đang phát, nên phải tự báo thời lượng và vị trí của cả chương.
  // Câu chưa tạo xong thì ước tính từ số chữ và tốc độ đọc của các câu đã tạo.
  function tellSystem() {
    let duration = 0, position = 0;
    for (let n = 0; n < chunks.length; n++) { if (n === pos) position = duration + inside(); duration += lengthOf(n); }
    if (!duration) return;
    if (pos >= chunks.length) position = duration;
    try { navigator.mediaSession?.setPositionState({ duration, position: Math.min(duration, position), playbackRate: rate }); } catch { /* trình duyệt cũ */ }
  }
  audio.addEventListener("timeupdate", () => {
    if (!playing) return;
    if (covers(pos)) {
      const at = audio.currentTime + 0.02;
      const n = Math.min(file.to - 1, file.from + Math.max(0, file.begins.findLastIndex((s) => s <= at)));
      if (n !== pos) {
        const moved = chunks[n].para !== chunks[pos].para;
        pos = n;
        if (moved) on.para(chunks[n].para);
        tellSystem();
        pump(); // lỡ có câu tạo lỗi thì thử lại
      }
    }
    report();
  });
  audio.addEventListener("playing", () => { if (covers(pos)) tellSystem(); });

  function goTo(n) {
    if (!voice.device && covers(n)) { // còn trong file đang mở: nhảy thẳng tới, không phải nạp lại
      pos = n; waiter = null;
      audio.currentTime = file.begins[n - file.from];
      on.status("");
      if (playing) startAudio(++run);
    } else {
      stopSound(); pos = n; file = null;
      cancelMaking((k) => k === `${key}|${n}`);
    }
    on.para(chunks[n].para);
    report(); tellSystem();
    if (playing && !file) step();
  }

  // ---- Phát

  function stopSound() {
    run++;
    waiter = null;
    audio.pause();
    globalThis.speechSynthesis?.cancel();
  }

  async function step() {
    const my = ++run;
    if (pos >= chunks.length) { playing = false; file = null; report(); on.state(false); on.ended(); return; }
    on.para(chunks[pos].para);
    report();
    if (voice.device) { tellSystem(); return speakDevice(my); }
    const slow = setTimeout(() => { if (my === run) on.status("Đang chuẩn bị giọng đọc…"); }, 400);
    let joined;
    try {
      const wait = need(`${key}|${pos}`);
      pump();
      await wait;
      if (my !== run) return;
      joined = await join();
    } catch (e) {
      if (my === run) { pause(); on.error(`${e.message}. Kiểm tra mạng rồi bấm phát lại, hoặc chọn giọng khác.`); }
      return;
    } finally { clearTimeout(slow); }
    if (my !== run) return;
    on.status("");
    const old = fileUrl;
    file = joined.file;
    audio.src = fileUrl = URL.createObjectURL(joined.blob);
    if (old) URL.revokeObjectURL(old);
    startAudio(my);
  }

  function startAudio(my) {
    pump();
    audio.defaultPlaybackRate = audio.playbackRate = rate;
    audio.onended = () => { if (my === run) { pos = file.to; step(); } };
    audio.play().catch((e) => {
      if (my !== run || e.name === "AbortError") return;
      pause();
      on.error("Trình duyệt chưa cho phát tiếng. Hãy bấm nút phát lần nữa.");
    });
  }

  function speakDevice(my) {
    file = null;
    on.status("");
    const u = new SpeechSynthesisUtterance(chunks[pos].text);
    u.voice = voice.device; u.lang = voice.device.lang; u.rate = rate;
    u.onend = () => { if (my === run) { pos++; step(); } };
    u.onerror = () => { if (my === run) { pause(); on.error("Giọng của máy bị lỗi, hãy chọn giọng khác."); } };
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    globalThis.__utterance = u; // giữ tham chiếu: Chrome có thể dọn mất trước khi đọc xong
  }

  function play() {
    if (playing || !chunks.length) return;
    playing = true;
    on.state(true);
    if (!voice.device && covers(pos) && !audio.ended) return startAudio(++run);
    // iPhone chỉ cho phát khi có thao tác bấm: phát một đoạn im lặng ngay lúc bấm để mở khóa.
    if (!voice.device) { file = null; audio.onended = null; audio.src = SILENCE; audio.play().catch(() => {}); }
    step();
  }
  function pause() {
    if (!playing) return;
    playing = false;
    tellSystem();
    stopSound();
    on.status("");
    on.state(false);
  }

  return {
    get playing() { return playing; },
    get para() { return chunks[Math.min(pos, chunks.length - 1)]?.para ?? 0; },
    play, pause,
    load(chapterKey, paras, para) {
      stopSound();
      key = chapterKey; file = next = null;
      chunks = toChunks(paras);
      pos = Math.max(0, chunks.findIndex((c) => c.para >= para));
      starts = [0];
      for (const c of chunks) starts.push(starts.at(-1) + c.text.length);
      forget((k) => k.startsWith(key + "|"));
      report(); tellSystem();
      if (playing) step();
    },
    /** Nhận chữ của chương sau để tạo giọng sẵn, tới nơi thì cả chương là một file. */
    preload(chapterKey, paras) {
      next = { key: chapterKey, chunks: toChunks(paras) };
      forget((k) => k.startsWith(key + "|") || k.startsWith(next.key + "|"));
      pump();
    },
    /** Đã đến lúc lấy chương sau: phần còn lại của chương này tạo xong hết, hoặc sắp đọc hết. */
    wantsNext() {
      if (chunks.length - pos <= 12) return true;
      for (let n = pos; n < chunks.length; n++) if (!made.has(`${key}|${n}`)) return false;
      return true;
    },
    seek(para) {
      const n = chunks.findIndex((c) => c.para >= para);
      if (n >= 0) goTo(n);
    },
    /** Tua theo giây của cả chương, dùng cho thanh trên màn hình khóa. */
    seekSeconds(t) {
      if (!chunks.length) return;
      let n = 0;
      for (let end = lengthOf(0); n < chunks.length - 1 && end <= t; end += lengthOf(n)) n++;
      goTo(n);
    },
    /** Tua tới một phần của chương (0..1), bắt đầu từ đầu câu gần nhất phía trước. */
    seekTo(part) {
      if (!chunks.length) return;
      const at = part * starts.at(-1);
      goTo(Math.max(0, starts.slice(0, -1).findLastIndex((s) => s <= at)));
    },
    setVoice(id) {
      const other = findVoice(id);
      if (other.id === voice.id) return;
      stopSound(); forget(); file = null; voice = other;
      timed = { ...GUESS };
      if (playing) step();
    },
    setRate(r) {
      rate = r;
      audio.defaultPlaybackRate = audio.playbackRate = r;
      tellSystem();
      if (playing && voice.device) { stopSound(); step(); }
    },
    stop() { pause(); stopSound(); forget(); chunks = []; starts = [0]; file = next = null; on.status(""); },
    async sample(id) {
      pause();
      const v = findVoice(id), text = "Xin chào, đây là giọng đọc bạn vừa chọn. Chúc bạn nghe truyện vui vẻ.";
      const my = ++run;
      file = null;
      if (v.device) {
        const u = new SpeechSynthesisUtterance(text);
        u.voice = v.device; u.lang = v.device.lang; u.rate = rate;
        speechSynthesis.cancel(); speechSynthesis.speak(u);
        return;
      }
      audio.onended = null; audio.src = SILENCE; audio.play().catch(() => {});
      on.status("Đang chuẩn bị giọng đọc…");
      try {
        const blob = await synth(v, text, (got, total) => my === run && on.status(`Đang tải giọng đọc lần đầu… ${total ? Math.round((got / total) * 100) : 0}%`)).promise;
        if (my !== run) return;
        on.status("");
        const url = URL.createObjectURL(blob);
        audio.src = url; audio.defaultPlaybackRate = audio.playbackRate = rate;
        audio.onended = () => URL.revokeObjectURL(url);
        await audio.play();
      } catch (e) { if (my === run) { on.status(""); on.error(e.message); } }
    },
  };
}
