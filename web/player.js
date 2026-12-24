// Bộ phát: chia chương thành câu, tạo giọng trước vài câu, phát nối tiếp và báo vị trí đang đọc.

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
const AHEAD = 8; // số câu tạo sẵn phía trước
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
  let ready = null; // câu đang nằm trong thẻ audio, để tiếp tục đúng giữa câu
  const cache = new Map(); // "chương|câu" -> { url, cancel }
  let key = "";

  audio.preservesPitch = true;

  function drop(keep = () => false) {
    for (const [k, c] of cache) if (!keep(k)) { cache.delete(k); c.cancel(); c.url.then(URL.revokeObjectURL, () => {}); }
  }
  function prepare(chapter, list, n) {
    const k = `${chapter}|${n}`;
    if (!cache.has(k)) {
      const job = synth(voice, list[n].text, (got, total) => {
        if (playing) on.status(total ? `Đang tải giọng đọc lần đầu… ${Math.round((got / total) * 100)}%` : "Đang tải giọng đọc lần đầu…");
      });
      const url = job.promise.then((b) => URL.createObjectURL(b));
      url.catch(() => { if (cache.get(k)?.url === url) cache.delete(k); }); // lỗi thì lần sau tạo lại
      cache.set(k, { url, cancel: job.cancel });
    }
    return cache.get(k).url;
  }

  function done() {
    const total = starts.at(-1), n = Math.min(pos, chunks.length);
    const inside = n < chunks.length && ready === `${key}|${pos}` && audio.duration > 0 ? Math.min(1, audio.currentTime / audio.duration) : 0;
    return total ? (starts[n] + inside * ((starts[n + 1] ?? total) - starts[n])) / total : 0;
  }
  const report = () => on.progress(done());
  audio.addEventListener("timeupdate", () => { if (playing) report(); });

  // Màn hình khóa: mỗi câu là một file riêng nên máy chỉ thấy vài giây. Ở đây báo thời lượng cả chương,
  // ước tính từ số chữ và tốc độ đọc thật của những câu đã phát.
  const GUESS = { chars: 1000, seconds: 70 }; // mức khởi điểm, để tổng thời gian không nhảy mạnh ở vài câu đầu
  let timed = { ...GUESS };
  const whole = () => starts.at(-1) * timed.seconds / timed.chars;
  function tellSystem() {
    const duration = whole();
    if (!duration) return;
    try { navigator.mediaSession?.setPositionState({ duration, position: Math.min(duration, done() * duration), playbackRate: rate }); } catch { /* trình duyệt cũ */ }
  }
  const onChunk = () => ready === `${key}|${pos}` && pos < chunks.length && audio.duration > 0.1;
  audio.addEventListener("loadedmetadata", () => {
    if (!onChunk()) return;
    timed.chars += chunks[pos].text.length; timed.seconds += audio.duration;
  });
  audio.addEventListener("playing", () => { if (onChunk()) tellSystem(); });

  function goTo(n) {
    stopSound(); pos = n; ready = null;
    on.para(chunks[n].para);
    report(); tellSystem();
    if (playing) step();
  }

  function stopSound() {
    run++;
    audio.pause();
    globalThis.speechSynthesis?.cancel();
  }

  async function step() {
    const my = ++run;
    if (pos >= chunks.length) { playing = false; ready = null; report(); on.state(false); on.ended(); return; }
    on.para(chunks[pos].para);
    report();
    if (voice.device) { tellSystem(); return speakDevice(my); }
    const current = prepare(key, chunks, pos);
    for (let n = pos + 1; n < Math.min(pos + AHEAD, chunks.length); n++) prepare(key, chunks, n);
    drop((k) => { const [c, n] = k.split("|"); return c !== key || (Number(n) >= pos - 1 && Number(n) < pos + AHEAD); });
    const slow = setTimeout(() => { if (my === run) on.status("Đang chuẩn bị giọng đọc…"); }, 400);
    let url;
    try { url = await current; } catch (e) {
      clearTimeout(slow);
      if (my === run) { pause(); on.error(`${e.message}. Kiểm tra mạng rồi bấm phát lại, hoặc chọn giọng khác.`); }
      return;
    }
    clearTimeout(slow);
    if (my !== run) return;
    on.status("");
    audio.src = url;
    ready = `${key}|${pos}`;
    startAudio(my);
  }

  function startAudio(my) {
    audio.defaultPlaybackRate = audio.playbackRate = rate;
    audio.onended = () => { if (my === run) { pos++; step(); } };
    audio.play().catch((e) => {
      if (my !== run || e.name === "AbortError") return;
      pause();
      on.error("Trình duyệt chưa cho phát tiếng. Hãy bấm nút phát lần nữa.");
    });
  }

  function speakDevice(my) {
    ready = null;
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
    if (!voice.device && ready === `${key}|${pos}` && !audio.ended) return startAudio(++run);
    // iPhone chỉ cho phát khi có thao tác bấm: phát một đoạn im lặng ngay lúc bấm để mở khóa.
    if (!voice.device) { audio.onended = null; audio.src = SILENCE; audio.play().catch(() => {}); }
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
      key = chapterKey; ready = null;
      chunks = toChunks(paras);
      pos = Math.max(0, chunks.findIndex((c) => c.para >= para));
      starts = [0];
      for (const c of chunks) starts.push(starts.at(-1) + c.text.length);
      drop((k) => k.startsWith(key + "|"));
      report(); tellSystem();
      if (playing) step();
    },
    /** Tạo sẵn vài câu đầu của chương sau để chuyển chương không bị khựng. */
    preload(chapterKey, paras) {
      if (voice.device || !playing) return;
      const list = toChunks(paras).slice(0, 3);
      list.forEach((_, n) => prepare(chapterKey, list, n));
    },
    remaining() { return chunks.length - pos; },
    seek(para) {
      const n = chunks.findIndex((c) => c.para >= para);
      if (n >= 0) goTo(n);
    },
    /** Tua theo giây của cả chương, dùng cho thanh trên màn hình khóa. */
    seekSeconds(t) { if (whole()) this.seekTo(Math.min(1, t / whole())); },
    /** Tua tới một phần của chương (0..1), bắt đầu từ đầu câu gần nhất phía trước. */
    seekTo(part) {
      if (!chunks.length) return;
      const at = part * starts.at(-1);
      goTo(Math.max(0, starts.slice(0, -1).findLastIndex((s) => s <= at)));
    },
    setVoice(id) {
      const next = findVoice(id);
      if (next.id === voice.id) return;
      stopSound(); drop(); ready = null; voice = next;
      timed = { ...GUESS };
      if (playing) step();
    },
    setRate(r) {
      rate = r;
      audio.defaultPlaybackRate = audio.playbackRate = r;
      tellSystem();
      if (playing && voice.device) { stopSound(); step(); }
    },
    stop() { pause(); stopSound(); drop(); chunks = []; ready = null; on.status(""); },
    async sample(id) {
      pause();
      const v = findVoice(id), text = "Xin chào, đây là giọng đọc bạn vừa chọn. Chúc bạn nghe truyện vui vẻ.";
      const my = ++run;
      ready = null;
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
