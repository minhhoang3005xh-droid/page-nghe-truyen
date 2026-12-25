import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/+esm";
import { SUPABASE_KEY, SUPABASE_URL } from "./config.js";
import { FILTERS } from "./filters.js";
import { createPlayer, deviceVoices, RATES, VOICES } from "./player.js";

const view = document.getElementById("view"), top_ = document.getElementById("top"), audio = document.getElementById("audio");
const EMAIL_DOMAIN = "users.nghe-truyen.invalid"; // phải trùng với Edge Function
let sb = null, session = null, profile = null;
let nav = 0;          // tăng mỗi lần chuyển màn, để bỏ kết quả tải về muộn
let leave = () => {}; // dọn dẹp màn đang mở
let timer = 0;

// ------------------------------------------------------------------ Tiện ích

/** Tạo phần tử DOM. Chữ luôn đi qua textContent nên nội dung truyện không thể chèn mã. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat().filter((k) => k != null && k !== false));
  return el;
}
const ICONS = {
  play: "M7 4v16l13-8z", pause: "M6 4h4.5v16H6zM13.5 4H18v16h-4.5z",
  moon: "M20.7 14.6A9 9 0 0 1 9.4 3.3 9 9 0 1 0 20.7 14.6z",
  sun: "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM11 1h2v4h-2zM11 19h2v4h-2zM1 11h4v2H1zM19 11h4v2h-4zM4.9 3.5l2.8 2.8-1.4 1.4-2.8-2.8zM17.7 16.3l2.8 2.8-1.4 1.4-2.8-2.8zM19.1 3.5l1.4 1.4-2.8 2.8-1.4-1.4zM6.3 16.3l1.4 1.4-2.8 2.8-1.4-1.4z",
  prev: "M5 5h3v14H5zM20 5v14L9 12z", next: "M16 5h3v14h-3zM4 5v14l11-7z",
  edit: "M4 16.6V20h3.4L17.8 9.6l-3.4-3.4zM20.4 7a1 1 0 0 0 0-1.4l-2-2a1 1 0 0 0-1.4 0l-1.5 1.5 3.4 3.4z",
  voice: "M12 15a3.5 3.5 0 0 0 3.5-3.5v-5a3.5 3.5 0 0 0-7 0v5A3.5 3.5 0 0 0 12 15zM18 11.5a6 6 0 0 1-12 0H4a8 8 0 0 0 7 7.9V22h2v-2.6a8 8 0 0 0 7-7.9z",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 2.2a6.8 6.8 0 1 1 0 13.6 6.8 6.8 0 0 1 0-13.6zM11 7.5h2v4.1l3 1.8-1 1.7-4-2.4z",
  down: "M12 16.4 4.6 9l2-2 5.4 5.4L17.4 7l2 2z",
  list: "M3 5h3v3H3zM8 5h13v3H8zM3 10.5h3v3H3zM8 10.5h13v3H8zM3 16h3v3H3zM8 16h13v3H8z",
};
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true"); path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}
const root = document.documentElement;
function applyTheme(theme) {
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === "dark" ? "#161c1a" : "#eef3f0";
}
applyTheme(root.dataset.theme);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
  if (!localStorage.getItem("giaodien")) { applyTheme(e.matches ? "dark" : "light"); document.querySelector(".theme")?.replaceWith(themeButton()); }
});
/** Nút mặt trăng / mặt trời: bản tối tràn ra từ nút, đổi về sáng thì thu lại vào nút. */
function themeButton() {
  const dark = () => root.dataset.theme === "dark";
  const btn = h("button", { class: "quiet theme", type: "button", onclick: () => {
    const next = dark() ? "light" : "dark";
    const change = () => { applyTheme(next); draw(); };
    try { localStorage.setItem("giaodien", next); } catch { /* không lưu được thì vẫn đổi màu */ }
    if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return change();
    const r = btn.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    // Hiệu ứng nằm trong style.css để vòng tròn có ngay từ khung hình đầu; gắn bằng mã sau khi chụp thì nền mới lóe lên trước một nhịp
    for (const [k, v] of [["--x", x], ["--y", y], ["--far", far]]) root.style.setProperty(k, `${v}px`);
    document.startViewTransition(change).ready.catch(() => { /* trình duyệt bỏ qua hiệu ứng: màu vẫn đã đổi */ });
  } });
  const draw = () => {
    btn.replaceChildren(icon(dark() ? "sun" : "moon"));
    btn.setAttribute("aria-label", dark() ? "Chuyển sang giao diện sáng" : "Chuyển sang giao diện tối");
  };
  draw();
  return btn;
}
// Cỡ chữ của web, nhớ riêng trên từng máy vì điện thoại và máy tính thường cần cỡ khác nhau.
const SIZES = [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5];
function sizeButton() {
  const current = () => { const n = SIZES.indexOf(Number(root.style.getPropertyValue("--fs") || 1)); return n < 0 ? SIZES.indexOf(1) : n; };
  return h("button", { class: "quiet size", type: "button", "aria-label": "Cỡ chữ", title: "Cỡ chữ", onclick: () => {
    const label = h("output", { "aria-live": "polite" });
    const set = (n) => {
      // Giữ nguyên đoạn đang đọc trên màn hình khi chữ to nhỏ làm trang dài ngắn lại
      const at = [...document.querySelectorAll(".text > *")].find((e) => e.getBoundingClientRect().bottom > 80);
      const top = at?.getBoundingClientRect().top;
      root.style.setProperty("--fs", SIZES[n]);
      if (at) scrollBy(0, at.getBoundingClientRect().top - top);
      try { localStorage.setItem("cochu", SIZES[n]); } catch { /* không lưu được thì vẫn đổi cỡ */ }
      draw();
    };
    const less = h("button", { type: "button", "aria-label": "Chữ nhỏ lại", onclick: () => set(current() - 1) }, "A−");
    const more = h("button", { type: "button", "aria-label": "Chữ to lên", onclick: () => set(current() + 1) }, "A+");
    const draw = () => { const n = current(); label.textContent = `${Math.round(SIZES[n] * 100)}%`; less.disabled = n === 0; more.disabled = n === SIZES.length - 1; };
    draw();
    dialog("Cỡ chữ", h("div", { class: "sizes" }, less, label, more),
      h("p", { class: "sample" }, "Sáng sớm, sương mù dày đặc bao phủ cả ngọn núi tĩnh lặng."),
      h("button", { class: "quiet", type: "button", onclick: () => set(SIZES.indexOf(1)) }, "Về mặc định"));
  } }, "Aa");
}
let toastTimer = 0;
function toast(text) {
  const t = document.getElementById("toast");
  t.textContent = text; t.classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), 5000);
}
const show = (...els) => view.replaceChildren(...els);
const NET = "Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.";

async function rpc(name, args = {}) {
  const { data, error } = await sb.rpc(name, args);
  if (error) { console.error(name, error); throw new Error(NET); }
  return data;
}
async function api(action, args = {}) {
  let res, data;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/api`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, "x-user-token": await token() },
      body: JSON.stringify({ action, ...args }),
    });
    data = await res.json();
  } catch { throw new Error(NET); }
  if (!res.ok) throw new Error(data.error ?? NET);
  return data;
}
async function token() {
  const { data } = await sb.auth.getSession(); // tự làm mới khi sắp hết hạn
  session = data.session;
  return session?.access_token ?? "";
}
/** Chạy một việc khi bấm nút: khóa nút trong lúc chờ, báo lỗi nếu hỏng. */
async function busy(btn, label, work, onError = toast) {
  const kids = [...btn.childNodes];
  btn.disabled = true; btn.textContent = label;
  try { return await work(); } catch (e) { onError(e.message); } finally { btn.disabled = false; btn.replaceChildren(...kids); }
}

// ------------------------------------------------------------------ Vị trí đọc
// Ghi vào máy trước, gửi lên máy chủ sau; gửi xong thì xóa bản trên máy. Mất mạng sẽ gửi lại khi mở tủ sách.

const posKey = (story) => `vitri:${session.user.id}:${story}`;

function savePos(story, idx, para, leaving = false) {
  const at = new Date().toISOString(), value = JSON.stringify({ idx, para, at });
  const key = posKey(story);
  try { localStorage.setItem(key, value); } catch { /* máy hết chỗ: vẫn gửi máy chủ */ }
  return sendPos(story, key, value, leaving);
}
async function sendPos(story, key, value, leaving) {
  const { idx, para, at } = JSON.parse(value);
  try {
    // keepalive: yêu cầu vẫn được gửi khi tab đang đóng. Lúc đóng không kịp chờ làm mới phiên.
    const access = leaving ? session.access_token : await token();
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/save_progress`, {
      method: "POST", keepalive: true,
      headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY, Authorization: `Bearer ${access}` },
      body: JSON.stringify({ p_story: story, p_idx: idx, p_para: para, p_at: at }),
    });
    if (res.ok && localStorage.getItem(key) === value) localStorage.removeItem(key);
  } catch { /* giữ bản trên máy, gửi lại sau */ }
}
async function flushPos() {
  const prefix = posKey("");
  const keys = Object.keys(localStorage).filter((k) => k.startsWith(prefix));
  await Promise.all(keys.map((k) => sendPos(Number(k.slice(prefix.length)), k, localStorage.getItem(k), false)));
}

// ------------------------------------------------------------------ Đăng nhập, đăng ký

/** Mật khẩu dài ngắn tùy ý được băm thành chuỗi dài cố định trước khi gửi Supabase. Phải trùng với Edge Function. */
async function derive(username, password) {
  const data = new TextEncoder().encode(`nghe-truyen:${username}:${password.normalize("NFC")}`);
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function loginView(mode = "login", note = "") {
  top_.replaceChildren(sizeButton(), themeButton());
  const signup = mode === "signup";
  const err = h("p", { class: "error", role: "alert" }, note);
  const user = h("input", { name: "username", autocomplete: "username", autocapitalize: "none", spellcheck: false, required: true, maxLength: 30 });
  const pass = h("input", { name: "password", type: "password", autocomplete: signup ? "new-password" : "current-password", required: true });
  const invite = h("input", { name: "invite", autocomplete: "off", required: true });
  const submit = h("button", { class: "primary" }, signup ? "Tạo tài khoản" : "Đăng nhập");
  const form = h("form", {
    onsubmit: (e) => {
      e.preventDefault();
      err.textContent = "";
      const username = user.value.trim().toLowerCase();
      busy(submit, "Đang xử lý…", async () => {
        if (signup) await api("register", { username, password: pass.value, invite: invite.value });
        const { error } = await sb.auth.signInWithPassword({ email: `${username}@${EMAIL_DOMAIN}`, password: await derive(username, pass.value) });
        if (error) throw new Error(error.code === "invalid_credentials" ? "Tên đăng nhập hoặc mật khẩu không đúng." : NET);
        await start();
      }, (m) => { err.textContent = m; });
    },
  },
    h("label", {}, "Tên đăng nhập", user),
    h("label", {}, "Mật khẩu", pass),
    signup && h("label", {}, "Mã mời", invite),
    signup && h("p", { class: "muted small" }, "Tên đăng nhập gồm chữ không dấu, số, gạch dưới. Hãy nhớ mật khẩu: nếu quên, chỉ quản trị viên đặt lại được."),
    err, submit);
  show(h("section", { class: "login card" },
    h("img", { src: "icon.svg", alt: "" }),
    h("h1", {}, signup ? "Tạo tài khoản" : "Tủ sách nghe"),
    form,
    h("button", { class: "quiet", type: "button", onclick: () => loginView(signup ? "login" : "signup") },
      signup ? "Đã có tài khoản? Đăng nhập" : "Chưa có tài khoản? Đăng ký")));
  user.focus();
}

function header() {
  top_.replaceChildren(
    h("a", { class: "brand back", href: "#/", title: "Về tủ sách" }, h("img", { src: "icon.svg", alt: "" }), "Tủ sách"),
    profile.is_admin ? h("a", { class: "btn quiet", href: "#/quan-tri" }, "Quản trị") : "",
    h("button", {
      class: "quiet", onclick: async () => {
        leave(true); leave = () => {};
        await flushPos();
        await sb.auth.signOut({ scope: "local" });
        session = profile = null; clearTimeout(timer); nav++;
        location.hash = "#/"; loginView();
      },
    }, "Đăng xuất"), sizeButton(), themeButton());
}

// ------------------------------------------------------------------ Tủ sách

function crawlInfo(s) {
  if (s.crawl_state === "error") return { text: `Đang dừng: ${s.crawl_error}`, bad: true };
  if (s.crawl_state === "listing") return { text: s.total ? `Đang lấy danh sách chương… (${s.total})` : "Đang lấy danh sách chương…", active: true };
  if (s.crawl_state === "crawling") return { text: `Đang kéo truyện: ${s.fetched}/${s.total} chương`, active: true };
  if (s.failed) return { text: `${s.failed} chương chưa tải được`, bad: true };
  return null;
}
function crawlBlock(s, reload) {
  const c = crawlInfo(s);
  if (!c) return null;
  return h("div", {},
    h("p", { class: c.bad ? "small error" : "small muted" }, c.text),
    s.crawl_state === "crawling" ? h("div", { class: "bar" }, h("i", { style: `width:${(s.fetched / s.total) * 100}%` })) : null,
    c.bad && h("button", { class: "quiet", onclick: (e) => busy(e.target, "Đang gửi…", async () => { await rpc("retry_failed", { p_story: s.id }); await reload(); }) }, "Thử tải lại"));
}
function cover(s) {
  // Trang nguồn không cho web khác dùng ảnh bìa, nên vẽ bìa màu riêng theo tên truyện.
  const hue = [...s.title].reduce((n, c) => (n * 31 + c.codePointAt(0)) % 360, 7);
  return h("div", { class: "cover", style: `--hue:${hue}`, "aria-hidden": "true" }, h("span", {}, s.title));
}

async function libraryView(my) {
  await flushPos();
  const draw = async () => {
    const list = await rpc("my_library");
    if (my !== nav) return;
    show(
      h("div", { class: "head" }, h("h1", {}, `Chào ${profile.display_name ?? profile.username} `,
        h("button", { class: "quiet edit", type: "button", "aria-label": "Sửa tên hồ sơ", title: "Sửa tên hồ sơ", onclick: () => nameDialog(draw) }, icon("edit"))), h("div", { class: "row" },
        h("a", { class: "btn", href: "#/tim" }, "Tìm truyện"), h("button", { class: "primary", onclick: createDialog }, "+ Tạo truyện"))),
      list.length ? h("div", { class: "shelf" }, list.map((s) => bookCard(s, draw))) : h("section", { class: "card empty" },
        h("h2", {}, "Tủ sách còn trống"),
        h("p", { class: "muted" }, "Nhập tên truyện hoặc dán link từ truyenfull.live để bắt đầu nghe."),
        h("button", { class: "primary", onclick: createDialog }, "Tạo truyện đầu tiên"),
        h("a", { class: "btn quiet", href: "#/tim" }, "Hoặc tìm theo thể loại, truyện hot…")));
    poll(my, list.some((s) => crawlInfo(s)?.active), draw);
  };
  await draw();
}
function poll(my, active, draw) {
  clearTimeout(timer);
  if (!active) return;
  timer = setTimeout(async () => {
    if (my !== nav) return;
    if (document.hidden) return poll(my, true, draw);
    try { await draw(); } catch { poll(my, true, draw); }
  }, 5000);
}
function bookCard(s, reload) {
  const started = !!s.read_at;
  return h("article", { class: "card book" }, cover(s), h("div", { class: "grow" },
    h("h2", {}, h("a", { href: `#/t/${s.id}` }, s.title)),
    h("p", { class: "muted small" }, [s.author, s.status].filter(Boolean).join(" · ")),
    s.total ? h("p", { class: "small" }, started ? `Đang ở: ${s.chapter_title}` : `${s.total} chương`) : null,
    crawlBlock(s, reload),
    h("div", { class: "row" },
      s.total ? h("a", { class: "btn primary", href: `#/t/${s.id}/${s.idx}` }, started ? "Nghe tiếp" : "Bắt đầu") : null,
      h("a", { class: "btn quiet", href: `#/t/${s.id}` }, "Chương"),
      h("button", { class: "quiet danger", "aria-label": `Xóa truyện ${s.title}`, onclick: () => removeDialog(s, reload) }, "Xóa"))));
}

function dialog(title, ...body) {
  const d = h("dialog", { "aria-label": title },
    h("div", { class: "head" }, h("h2", {}, title), h("button", { class: "quiet", type: "button", onclick: () => d.close() }, "Đóng")), ...body);
  d.addEventListener("close", () => d.remove());
  d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
  document.body.append(d);
  d.showModal();
  return d;
}
function nameDialog(done) {
  const input = h("input", { value: profile.display_name ?? profile.username, maxLength: 40, autocomplete: "nickname" });
  const save = h("button", { class: "primary" }, "Lưu");
  const d = dialog("Tên hồ sơ", h("form", { onsubmit: (e) => {
    e.preventDefault();
    busy(save, "Đang lưu…", async () => {
      const name = input.value.normalize("NFC").trim();
      profile.display_name = await rpc("save_name", { p_name: name === profile.username ? "" : name });
      d.close(); toast("Đã đổi tên hồ sơ."); done();
    });
  } }, h("label", {}, "Tên hiển thị", input),
    h("p", { class: "muted small" }, `Bạn vẫn đăng nhập bằng "${profile.username}". Để trống thì web hiện tên đăng nhập.`), save));
  input.select();
}
function removeDialog(s, reload) {
  const d = dialog("Xóa truyện?",
    h("p", {}, `"${s.title}" và vị trí đang đọc sẽ bị xóa khỏi tủ sách của bạn. Muốn nghe lại thì phải tạo lại truyện.`),
    h("div", { class: "row", style: "margin-top:20px" },
      h("button", { class: "danger", onclick: (e) => busy(e.target, "Đang xóa…", async () => {
        localStorage.removeItem(posKey(s.id));
        await rpc("remove_story", { p_story: s.id }); d.close(); await reload();
      }) }, "Xóa truyện"),
      h("button", { onclick: () => d.close() }, "Giữ lại")));
}
function createDialog() {
  const input = h("input", { required: true, maxLength: 300, placeholder: "https://truyenfull.live/vu-dong-can-khon/" });
  const err = h("p", { class: "error", role: "alert" }), results = h("div", { class: "results" });
  const submit = h("button", { class: "primary" }, "Tạo");
  const go = (btn, args) => busy(btn, "Đang tìm…", async () => {
    err.textContent = "";
    const r = await api("create", args);
    if (r.results) {
      results.replaceChildren(h("p", { class: "muted" }, "Có nhiều truyện khớp, hãy chọn một:"),
        ...r.results.map((x) => h("button", { type: "button", onclick: (e) => go(e.currentTarget, { slug: x.slug }) }, x.title)));
      return;
    }
    d.close();
    toast("Đã thêm vào tủ sách. Truyện đang được kéo về.");
    if (location.hash === "#/" || !location.hash) route(); else location.hash = "#/";
  }, (m) => { err.textContent = m; });
  const d = dialog("Tạo truyện", h("form", { onsubmit: (e) => { e.preventDefault(); results.replaceChildren(); go(submit, { input: input.value }); } },
    h("label", {}, "Tên truyện hoặc link", input), err, submit), results);
  input.focus();
}

// ------------------------------------------------------------------ Tìm truyện trên trang nguồn

const findHash = (group, value, page = 1, full = false) => `#/tim/${group}/${encodeURIComponent(value)}/${page}${full ? "/full" : ""}`;

async function findView(my, group = "danh-sach", value = "truyen-hot", page = 1, full = false) {
  const word = h("input", { type: "search", placeholder: "Tên truyện hoặc tác giả", "aria-label": "Từ khóa", required: true, maxLength: 200, value: group === "q" ? value : "" });
  const pick = h("select", { "aria-label": "Bộ lọc", onchange: () => { const [g, v] = pick.value.split("/"); location.hash = findHash(g, v, 1, g === "the-loai" && onlyFull.checked); } },
    h("option", { value: "", disabled: true }, "Chọn bộ lọc…"),
    FILTERS.map(([g, name, items]) => h("optgroup", { label: name }, items.map(([v, t]) => h("option", { value: `${g}/${v}` }, t)))));
  pick.value = group === "q" ? "" : `${group}/${value}`;
  const onlyFull = h("input", { type: "checkbox", checked: full, onchange: () => { location.hash = findHash(group, value, 1, onlyFull.checked); } });
  const holder = h("div", {}, h("p", { class: "muted center" }, "Đang tìm trên truyenfull.live…"));
  show(h("div", { class: "head" }, h("h1", {}, "Tìm truyện")),
    h("section", { class: "card finder" },
      h("form", { onsubmit: (ev) => { ev.preventDefault(); const q = word.value.trim(); if (q) location.hash = findHash("q", q); } }, word, h("button", { class: "primary" }, "Tìm")),
      h("div", { class: "row" }, h("div", { class: "grow" }, pick),
        group === "the-loai" ? h("label", { class: "check" }, onlyFull, "Chỉ truyện đã hoàn thành") : null)),
    holder);
  const [r, mine] = await Promise.all([api("browse", { group, value, page, full }), rpc("my_library")]);
  if (my !== nav) return;
  const have = new Map(mine.map((s) => [s.slug, s.id]));
  if (!r.items.length) return holder.replaceChildren(h("p", { class: "muted center" }, "Không có truyện nào khớp. Thử từ khóa ngắn hơn hoặc bộ lọc khác."));
  holder.replaceChildren(
    h("div", { class: "shelf" }, r.items.map((s) => foundCard(s, have))),
    r.last > 1 ? h("div", { class: "pager" },
      h("button", { disabled: page <= 1, onclick: () => { location.hash = findHash(group, value, page - 1, full); } }, "← Trước"),
      h("span", { class: "muted" }, `Trang ${page}/${r.last}`),
      h("button", { disabled: page >= r.last, onclick: () => { location.hash = findHash(group, value, page + 1, full); } }, "Sau →")) : "");
}
function foundCard(s, have) {
  const open = (id) => h("a", { class: "btn", href: `#/t/${id}` }, "Đã có – mở truyện");
  const action = h("div", { class: "row" }, have.has(s.slug) ? open(have.get(s.slug)) : h("button", {
    class: "primary", "aria-label": `Tạo truyện ${s.title}`,
    onclick: (ev) => busy(ev.currentTarget, "Đang tạo…", async () => {
      const { story_id } = await api("create", { slug: s.slug });
      action.replaceChildren(open(story_id));
      toast(`Đã thêm "${s.title}" vào tủ sách.`);
    }),
  }, "Tạo truyện"));
  return h("article", { class: "card book" }, cover(s), h("div", { class: "grow" },
    h("h2", {}, s.title), h("p", { class: "muted small" }, [s.author, s.latest, s.full && "Full"].filter(Boolean).join(" · ")), action));
}

// ------------------------------------------------------------------ Danh sách chương

function chapterList(story, list, current) {
  const ul = h("ul", { class: "chapters" }, list.map(([idx, title, state]) => h("li", {},
    h("a", {
      href: `#/t/${story}/${idx}`, "aria-current": idx === current ? "true" : null,
      class: idx === current ? "now" : state === 1 ? "" : state === 0 ? "wait" : "bad",
    }, title))));
  const find = h("input", {
    type: "search", placeholder: "Tìm số chương hoặc tên chương", "aria-label": "Tìm chương",
    oninput: () => {
      const q = find.value.trim().toLowerCase();
      [...ul.children].forEach((li, i) => {
        li.hidden = q !== "" && (/^\d+$/.test(q) ? !new RegExp(`(^|\\D)${q}(\\D|$)`).test(list[i][1]) : !list[i][1].toLowerCase().includes(q));
      });
    },
  });
  // Nhảy tới đầu khoảng 1–99, 100–199, 200–299…; danh sách vẫn giữ đủ mọi chương
  const last = list.at(-1)?.[0] ?? 0;
  const range = h("select", {
    "aria-label": "Đi tới khoảng chương", hidden: last < 100,
    onchange: () => {
      const li = ul.children[list.findIndex(([idx]) => idx >= Number(range.value))];
      range.value = ""; // để chọn lại đúng khoảng vừa rồi vẫn nhảy
      find.value = "";
      for (const e of ul.children) e.hidden = false;
      if (!li) return;
      const jump = () => li.scrollIntoView({ block: "start" });
      jump(); requestAnimationFrame(jump); // các dòng ngoài màn hình chỉ có chiều cao ước lượng, nên căn lại sau khi vẽ
      li.classList.add("flash"); setTimeout(() => li.classList.remove("flash"), 1600);
    },
  }, h("option", { value: "" }, "Đi tới…"),
    Array.from({ length: Math.floor(last / 100) + 1 }, (_, n) => h("option", { value: n * 100 || 1 }, n * 100 === last ? `${last}` : `${n * 100 || 1}–${Math.min(n * 100 + 99, last)}`)));
  return h("div", {}, h("div", { class: "pickers" }, find, range), ul);
}
async function storyView(my, id) {
  await flushPos();
  const holder = h("div");
  let shown = -1;
  const draw = async () => {
    const [s] = await rpc("my_library", { p_story: id });
    if (my !== nav) return;
    if (!s) return show(notFound());
    // Danh sách dài nên chỉ vẽ lại khi số chương thay đổi, để không mất chữ đang tìm.
    if (s.total !== shown) {
      const list = await rpc("story_chapters", { p_story: id });
      if (my !== nav) return;
      holder.replaceChildren(chapterList(id, list, s.idx)); shown = s.total;
    }
    document.title = s.title;
    show(h("section", { class: "card book", style: "margin-bottom:20px" }, cover(s), h("div", { class: "grow" },
      h("h1", {}, s.title),
      h("p", { class: "muted small" }, [s.author, s.genres, s.status].filter(Boolean).join(" · ")),
      crawlBlock(s, draw),
      s.total ? h("div", { class: "row" }, h("a", { class: "btn primary", href: `#/t/${id}/${s.idx}` }, s.read_at ? `Nghe tiếp: ${s.chapter_title}` : "Bắt đầu nghe")) : null)),
    h("section", { class: "card" }, h("h2", { style: "margin-bottom:12px" }, `Danh sách chương (${s.total})`), holder));
    poll(my, crawlInfo(s)?.active, draw);
  };
  await draw();
}
const notFound = () => h("section", { class: "card empty" }, h("h2", {}, "Truyện này không có trong tủ sách của bạn"), h("a", { class: "btn primary", href: "#/" }, "Về tủ sách"));

// ------------------------------------------------------------------ Màn đọc và nghe

let ui = null; // các phần tử của màn đọc đang mở
const player = createPlayer(audio, {
  state(on) {
    if (ui) { ui.play.replaceChildren(icon(on ? "pause" : "play")); ui.play.setAttribute("aria-label", on ? "Tạm dừng" : "Phát"); }
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = on ? "playing" : "paused";
  },
  status(text) { if (ui) ui.status.textContent = text; },
  error: toast,
  para(n) { ui?.onPara(n); },
  progress(part) { ui?.onProgress(part); },
  ended() { return ui ? ui.onEnded() : keepPlaying; }, // ui trống là đang mở chương khác: giữ tiếng chờ chương đó
});

function savePrefs() {
  try { localStorage.setItem("cauhinh", JSON.stringify({ voice: profile.voice, rate: profile.rate })); } catch { /* bỏ qua */ }
  rpc("save_prefs", { p_voice: profile.voice, p_rate: profile.rate }).catch(() => toast("Chưa lưu được cấu hình giọng đọc lên máy chủ."));
}

/** Lấy nội dung chương; chương chưa kéo tới thì yêu cầu máy chủ lấy ngay. */
async function loadChapter(story, idx) {
  let c = await rpc("read_chapter", { p_story: story, p_idx: idx });
  if (c && !c.content) { await api("chapter", { story_id: story, idx }); c = await rpc("read_chapter", { p_story: story, p_idx: idx }); }
  return c && { ...c, paras: [c.title, ...c.content.split("\n")] };
}

/**
 * Thu/mở thanh nghe: khung co dần về góc phải (hoặc nở ra), nút phát và mũi tên trượt theo, các nút khác mờ dần.
 * Luôn vẽ trên bố cục đầy đủ, chỉ cắt bớt bằng clip-path nên chữ và nút không bị xô lệch giữa chừng.
 */
function morphBar(bar, closing) {
  const box = bar.firstElementChild, play = bar.querySelector(".play"), fold = bar.querySelector(".fold");
  const measure = (mini) => { bar.classList.toggle("mini", mini); return [box, play, fold].map((e) => e.getBoundingClientRect()); };
  const small = measure(true), full = measure(false);
  const dx = small[0].right - full[0].right; // màn rộng: thanh đầy đủ nằm giữa, nút nhỏ nằm sát mép phải
  const opts = { duration: 320, easing: "cubic-bezier(.3, .75, .25, 1)", fill: "both", direction: closing ? "normal" : "reverse" };
  // Chạy ngược thì đường cong cũng ngược, nên đảo lại để lúc mở vẫn nhanh trước chậm sau
  if (!closing) opts.easing = "cubic-bezier(.75, 0, .7, .25)";
  const move = (el, i) => {
    const mid = (r) => [r.left + r.width / 2, r.top + r.height / 2], [a, b] = [mid(full[i]), mid(small[i])];
    return el.animate({ transform: ["none", `translate(${b[0] - a[0] - dx}px, ${b[1] - a[1]}px) scale(${small[i].width / full[i].width})`] }, opts);
  };
  const others = [...bar.querySelectorAll(".controls > *, .settings > *, .status, .progress")].filter((e) => e !== play && e !== fold);
  return [
    box.animate({
      clipPath: ["inset(-30px -30px -30px -30px round 50px)", `inset(${full[0].height - small[0].height}px 0px 0px ${full[0].width - small[0].width}px round 32px)`],
      transform: ["none", `translateX(${dx}px)`],
    }, opts),
    move(play, 1), move(fold, 2),
    fold.firstElementChild.animate({ transform: ["none", "rotate(180deg)"] }, opts),
    ...others.map((e) => e.animate({ opacity: [getComputedStyle(e).opacity, 0, 0], offset: [0, 0.5, 1] }, opts)),
  ];
}

// ------------------------------------------------------------------ Hẹn giờ ngừng nghe
// Tính theo giờ thật nên vẫn đúng khi sang chương khác hoặc khóa màn hình. Tải lại trang thì hẹn giờ mất.

const SLEEP = [15, 30, 45, 60, 90]; // phút
const FADE = 6000; // ms cuối cùng nhỏ tiếng dần
let sleepAt = 0, sleepChapter = false, sleepTick = 0;

function setSleep(minutes, chapter = false) {
  sleepAt = minutes ? Date.now() + minutes * 60_000 : 0;
  sleepChapter = chapter;
  audio.volume = 1;
  clearInterval(sleepTick);
  if (sleepAt) sleepTick = setInterval(checkSleep, 1000);
  drawSleep();
}
function checkSleep() {
  if (!sleepAt) return;
  const left = sleepAt - Date.now();
  if (left > 0) { if (left < FADE) audio.volume = left / FADE; return drawSleep(); }
  keepPlaying = false; // đang chuyển chương thì chương mới cũng không tự phát
  const was = player.playing;
  if (was) (ui?.pause ?? player.pause)();
  setSleep(0);
  if (was) toast("Đã ngừng nghe theo hẹn giờ.");
}
audio.addEventListener("timeupdate", checkSleep); // bộ đếm có thể bị làm chậm khi khóa màn hình, còn tiếng đang phát thì không

const sleepLeft = () => {
  const s = Math.max(0, Math.ceil((sleepAt - Date.now()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
function drawSleep() {
  const btn = ui?.sleep;
  if (btn) {
    const text = sleepAt ? `${Math.max(1, Math.ceil((sleepAt - Date.now()) / 60_000))}′` : sleepChapter ? "Hết" : "";
    if (btn.dataset.text !== text) { btn.dataset.text = text; btn.replaceChildren(text || icon("clock")); btn.classList.toggle("on", !!text); }
    btn.title = sleepAt ? `Hẹn giờ ngừng nghe: còn ${sleepLeft()}` : sleepChapter ? "Hẹn giờ ngừng nghe: khi hết chương này" : "Hẹn giờ ngừng nghe";
    btn.setAttribute("aria-label", btn.title);
  }
  const now = document.getElementById("sleep-now");
  if (now) now.textContent = sleepAt ? `Sẽ ngừng sau ${sleepLeft()}` : sleepChapter ? "Sẽ ngừng khi hết chương này" : "Chưa hẹn giờ";
}
function sleepDialog() {
  const pick = (...args) => { setSleep(...args); d.close(); toast(sleepAt ? `Sẽ ngừng nghe sau ${args[0]} phút.` : sleepChapter ? "Sẽ ngừng khi hết chương này." : "Đã tắt hẹn giờ."); };
  const own = h("input", { type: "number", min: 1, max: 600, step: 1, required: true, inputMode: "numeric", placeholder: "Số phút khác", "aria-label": "Số phút khác" });
  const d = dialog("Hẹn giờ ngừng nghe",
    h("p", { id: "sleep-now", class: "muted" }),
    h("div", { class: "choices" }, SLEEP.map((m) => h("button", { type: "button", onclick: () => pick(m) }, `${m} phút`)),
      h("button", { type: "button", onclick: () => pick(0, true) }, "Hết chương")),
    h("form", { class: "own", onsubmit: (e) => { e.preventDefault(); pick(Number(own.value)); } }, own, h("button", { class: "primary" }, "Đặt")),
    (sleepAt || sleepChapter) && h("button", { class: "quiet danger", type: "button", onclick: () => pick(0) }, "Tắt hẹn giờ"));
  drawSleep();
}

let nextUp = null;   // chương sau đã tải sẵn: { key, promise }
let keepPlaying = false; // đang nghe thì sang chương mới phát tiếp luôn

async function readerView(my, id, idx) {
  if (!keepPlaying) show(h("p", { class: "muted center" }, "Đang mở chương…"));
  const key = `${id}/${idx}`;
  const [[s], c] = await Promise.all([
    flushPos().then(() => rpc("my_library", { p_story: id })),
    nextUp?.key === key ? nextUp.promise : loadChapter(id, idx),
  ]);
  if (my !== nav) return;
  if (!s || !c) { player.stop(); return show(notFound()); }

  let para = player.live(key) ? player.para : s.idx === idx ? Math.min(s.para, c.paras.length - 1) : 0;
  let sentAt = 0, moved = false;
  const go = (n) => { if (n >= 1 && n <= s.total) location.hash = `#/t/${id}/${n}`; };
  const els = c.paras.map((t, n) => h(n ? "p" : "h1", { onclick: () => { if (!String(getSelection())) player.seek(n); } }, t));
  const mark = () => { els.forEach((e, n) => e.classList.toggle("now", n === para)); };
  const save = (leaving) => { sentAt = Date.now(); return savePos(id, idx, para, leaving); };

  const voiceSel = h("select", {
    "aria-label": "Giọng đọc",
    onchange: () => { profile.voice = voiceSel.value; player.setVoice(profile.voice); savePrefs(); },
  });
  const fillVoices = () => {
    const opt = (v) => h("option", { value: v.id }, v.name), dev = deviceVoices();
    voiceSel.replaceChildren(h("optgroup", { label: "Giọng Bắc (tải một lần 77 MB)" }, VOICES.filter((v) => !v.old).map(opt)),
      h("optgroup", { label: "Giọng cũ, có thể lẫn vùng miền" }, VOICES.filter((v) => v.old).map(opt)),
      ...(dev.length ? [h("optgroup", { label: "Giọng có sẵn trên máy này" }, dev.map(opt))] : []));
    // Giọng đã lưu có thể chỉ có ở thiết bị khác: tạm dùng giọng mặc định, không ghi đè cấu hình.
    voiceSel.value = profile.voice ?? VOICES[0].id;
    if (voiceSel.selectedIndex < 0) voiceSel.value = VOICES[0].id;
    player.setVoice(voiceSel.value);
  };
  const rateSel = h("select", { class: "rate", "aria-label": "Tốc độ đọc", onchange: () => { profile.rate = Number(rateSel.value); player.setRate(profile.rate); savePrefs(); } },
    RATES.map((r) => h("option", { value: r }, `${r}x`)));
  rateSel.value = profile.rate;

  const playBtn = h("button", { class: "play primary", "aria-label": player.playing ? "Tạm dừng" : "Phát", onclick: () => (player.playing ? pause() : play()) }, icon(player.playing ? "pause" : "play"));
  const status = h("p", { class: "status", role: "status" });
  const play = () => { moved = true; player.play(); };
  const pause = () => { keepPlaying = false; player.pause(); save(); };
  const nextBtn = (attrs, ...kids) => h("button", { ...attrs, disabled: idx >= s.total, onclick: () => go(idx + 1) }, ...kids);
  const prevBtn = (attrs, ...kids) => h("button", { ...attrs, disabled: idx <= 1, onclick: () => go(idx - 1) }, ...kids);

  const sleepBtn = h("button", { class: "sleep", type: "button", onclick: sleepDialog }, icon("clock"));

  // Thanh tiến độ chương: đang kéo thì chỉ hiện số, thả tay mới tua
  let dragging = false, autoScroll = 0;
  const percent = h("span", { class: "percent" });
  const seek = h("input", {
    type: "range", min: 0, max: 1000, value: 0, "aria-label": "Tiến độ chương",
    oninput: () => { dragging = true; drawProgress(seek.value / 1000); },
    onchange: () => { dragging = false; player.seekTo(seek.value / 1000); save(); },
  });
  const drawProgress = (part) => {
    const text = `${Math.round(part * 100)}%`;
    seek.value = Math.round(part * 1000);
    seek.style.setProperty("--p", `${part * 100}%`);
    seek.setAttribute("aria-valuetext", text); percent.textContent = text;
  };

  ui = {
    onProgress(part) { if (!dragging) drawProgress(part); },
    play: playBtn, status, pause, sleep: sleepBtn,
    onPara(n) {
      const changed = n !== para;
      para = n; mark();
      autoScroll = Date.now() + 1200;
      if (!document.hidden) els[n].scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      if (changed && Date.now() - sentAt > 5000) save();
      if (player.wantsNext() && idx < s.total && nextUp?.key !== `${id}/${idx + 1}`) {
        const k = `${id}/${idx + 1}`, promise = loadChapter(id, idx + 1);
        nextUp = { key: k, promise };
        promise.then((x) => { if (x && nextUp?.key === k) player.preload(k, x.paras); }, () => { if (nextUp?.key === k) nextUp = null; });
      }
    },
    onEnded() {
      if (sleepChapter) {
        setSleep(0); toast("Đã ngừng nghe khi hết chương.");
        if (idx < s.total) go(idx + 1); else save(); // mở sẵn chương sau, không tự phát
        return null;
      }
      if (idx >= s.total) { save(); toast("Bạn đã nghe hết các chương hiện có."); return null; }
      keepPlaying = true; go(idx + 1);
      ui = null; // bộ phát đọc luôn chương sau, đừng ghi vị trí của nó vào chương này
      return `${id}/${idx + 1}`;
    },
  };

  const pickBtn = h("button", { class: "pick", "aria-label": "Chọn chương", title: "Chọn chương", onclick: () => busy(pickBtn, "…", async () => {
    const list = await rpc("story_chapters", { p_story: id });
    if (my !== nav) return;
    const d = dialog("Chọn chương", chapterList(id, list, idx));
    d.addEventListener("click", (ev) => { if (ev.target.closest("a")) d.close(); });
    d.querySelector(".now")?.scrollIntoView({ block: "center" });
  }) }, icon("list"));

  // Thu gọn thanh nghe: còn lại nút phát và nút mở ra ở góc phải; máy này nhớ lựa chọn cho các chương sau.
  const foldBtn = h("button", { class: "quiet fold", type: "button", onclick: () => {
    endFold?.(); // bấm liên tiếp: kết thúc ngay chuyển động đang chạy rồi mới đổi tiếp
    const mini = !bar.classList.contains("mini");
    try { localStorage.setItem("thugon", mini ? "1" : ""); } catch { /* không lưu được thì vẫn thu gọn */ }
    const settle = () => { bar.classList.toggle("mini", mini); labelFold(); };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return settle();
    const anims = morphBar(bar, mini);
    endFold = () => { endFold = null; anims.forEach((a) => a.cancel()); settle(); };
    anims[0].onfinish = () => endFold?.();
  } }, icon("down"));
  let endFold = null;
  const labelFold = () => {
    const text = bar.classList.contains("mini") ? "Hiện thanh nghe" : "Ẩn thanh nghe";
    foldBtn.title = text; foldBtn.setAttribute("aria-label", text);
  };
  const bar = h("section", { class: "player", "aria-label": "Trình phát" }, h("div", {},
    status,
    h("div", { class: "progress" }, seek, percent),
    h("div", { class: "controls" }, prevBtn({ "aria-label": "Chương trước" }, icon("prev")), playBtn, nextBtn({ "aria-label": "Chương sau" }, icon("next")), foldBtn),
    h("div", { class: "settings" }, pickBtn, h("span", { class: "voice" }, icon("voice"), voiceSel), h("button", { class: "try", onclick: () => { if (player.playing) pause(); player.sample(voiceSel.value); } }, "Nghe thử"), rateSel, sleepBtn)));
  try { bar.classList.toggle("mini", localStorage.getItem("thugon") === "1"); } catch { /* bị chặn lưu trữ */ }
  labelFold();
  drawSleep();

  document.title = `${c.title} – ${s.title}`;
  show(h("article", { class: "reader" },
    h("div", { class: "crumb" }, h("a", { class: "back", href: `#/t/${id}`, title: "Quay lại danh sách chương" }, s.title)),
    h("div", { class: "text" }, els),
    h("div", { class: "pager" }, prevBtn({}, "← Chương trước"), nextBtn({}, "Chương sau →"))),
  bar);

  fillVoices();
  globalThis.speechSynthesis?.addEventListener?.("voiceschanged", fillVoices);
  player.setRate(profile.rate);
  mark();
  if (para) els[para].scrollIntoView({ block: "center" }); else scrollTo(0, 0);
  player.load(key, c.paras, para);
  if (keepPlaying && !player.playing) play();
  moved ||= player.playing;
  keepPlaying = false;
  save();

  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: c.title, artist: [s.title, s.author].filter(Boolean).join(" · "), album: s.title,
      artwork: [{ src: new URL("icon-512.png", location.href).href, sizes: "512x512", type: "image/png" }] });
    const set = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch { /* trình duyệt cũ */ } };
    set("play", play); set("pause", pause); set("previoustrack", () => go(idx - 1)); set("nexttrack", () => go(idx + 1));
    set("seekto", (e) => { player.seekSeconds(e.seekTime); save(); });
  }

  // Đọc bằng mắt (chưa bấm phát): nhớ theo đoạn đang ở đầu màn hình. Chỉ tính khi người dùng tự cuộn.
  let touched = false, scrollTimer = 0;
  const touch = () => { touched = true; };
  const onScroll = () => {
    if (!touched || moved || Date.now() < autoScroll) return; // bỏ qua lúc trang tự cuộn
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      const n = els.findIndex((e) => e.getBoundingClientRect().bottom > 80);
      if (moved || n < 0 || n === para) return;
      player.load(key, c.paras, n);
      para = n; mark(); save();
    }, 700);
  };
  const onHide = () => { if (document.hidden) save(true); };
  const onLeavePage = () => save(true);
  ["wheel", "touchmove", "keydown"].forEach((t) => addEventListener(t, touch, { passive: true }));
  addEventListener("scroll", onScroll, { passive: true });
  document.addEventListener("visibilitychange", onHide);
  addEventListener("pagehide", onLeavePage);

  leave = (signingOut) => {
    clearTimeout(scrollTimer);
    ["wheel", "touchmove", "keydown"].forEach((t) => removeEventListener(t, touch));
    removeEventListener("scroll", onScroll);
    document.removeEventListener("visibilitychange", onHide);
    removeEventListener("pagehide", onLeavePage);
    globalThis.speechSynthesis?.removeEventListener?.("voiceschanged", fillVoices);
    ui = null;
    // Sang chương khác của cùng truyện thì vị trí mới sẽ được lưu ở màn sau.
    if (!signingOut && location.hash.startsWith(`#/t/${id}/`)) keepPlaying ||= player.playing;
    else { save(true); player.stop(); keepPlaying = false; setSleep(0); }
  };
}

// ------------------------------------------------------------------ Quản trị

async function adminView(my) {
  const { users, invite_code } = await api("admin_list");
  if (my !== nav) return;
  const code = h("input", { value: invite_code, required: true, minLength: 4, maxLength: 40 });
  const saveBtn = h("button", { class: "primary" }, "Lưu mã mời");
  show(h("div", { class: "head" }, h("h1", {}, "Quản trị")),
    h("section", { class: "card", style: "margin-bottom:20px" }, h("form", { onsubmit: (e) => { e.preventDefault(); busy(saveBtn, "Đang lưu…", async () => { await api("admin_invite", { code: code.value }); toast("Đã đổi mã mời."); }); } },
      h("label", {}, "Mã mời đăng ký (gửi cho người bạn muốn cho vào)", code), saveBtn)),
    h("section", { class: "card scroll" }, h("h2", {}, `Tài khoản (${users.length})`),
      h("table", {}, h("thead", {}, h("tr", {}, ["Tên", "Số truyện", "Ngày tạo", ""].map((t) => h("th", {}, t)))),
        h("tbody", {}, users.map((u) => h("tr", {},
          h("td", {}, (u.display_name ? `${u.display_name} – ${u.username}` : u.username) + (u.is_admin ? " (quản trị)" : "")), h("td", {}, String(u.stories)),
          h("td", {}, new Date(u.created_at).toLocaleDateString("vi-VN")),
          h("td", {}, h("button", { class: "quiet", onclick: () => resetDialog(u) }, "Đặt lại mật khẩu"))))))));
}
function resetDialog(u) {
  const pass = h("input", { autocomplete: "off", spellcheck: false, required: true });
  const btn = h("button", { class: "primary" }, "Lưu mật khẩu mới");
  const d = dialog(`Mật khẩu mới cho ${u.username}`, h("form", { onsubmit: (e) => {
    e.preventDefault();
    busy(btn, "Đang lưu…", async () => { await api("admin_reset", { user_id: u.user_id, password: pass.value }); d.close(); toast("Đã đặt lại mật khẩu."); });
  } }, h("label", {}, "Mật khẩu mới", pass), btn));
}

// ------------------------------------------------------------------ Điều hướng

async function route() {
  if (!profile) return;
  leave(); leave = () => {};
  clearTimeout(timer);
  document.querySelectorAll("dialog").forEach((d) => d.close());
  const my = ++nav;
  document.title = "Tủ sách nghe";
  const [, a, b, c, d, e] = location.hash.split("/");
  document.body.classList.toggle("home", !a);
  try {
    if (a === "t" && c) await readerView(my, Number(b), Number(c));
    else if (a === "t") await storyView(my, Number(b));
    else if (a === "tim") await findView(my, b, c && decodeURIComponent(c), Number(d) || 1, e === "full");
    else if (a === "quan-tri" && profile.is_admin) await adminView(my);
    else await libraryView(my);
    if (my === nav && !(a === "t" && c)) scrollTo(0, 0);
  } catch (e) {
    if (my !== nav) return;
    player.stop(); keepPlaying = false; nextUp = null;
    show(h("section", { class: "card empty" }, h("h2", {}, "Chưa mở được"), h("p", { class: "error" }, e.message),
      h("div", { class: "row" }, h("button", { class: "primary", onclick: route }, "Thử lại"), h("a", { class: "btn", href: "#/" }, "Về tủ sách"))));
  }
}

async function start() {
  ({ data: { session } } = await sb.auth.getSession());
  if (!session) return loginView();
  profile = await rpc("my_profile");
  if (!profile) { await sb.auth.signOut({ scope: "local" }); return loginView("login", "Tài khoản này chưa được đăng ký đúng cách."); }
  let local = {};
  try { local = JSON.parse(localStorage.getItem("cauhinh")) ?? {}; } catch { /* bỏ qua */ }
  profile.voice ??= local.voice ?? null;
  profile.rate = RATES.includes(Number(profile.rate)) ? Number(profile.rate) : 1;
  header();
  await route();
}

if (!SUPABASE_URL) {
  show(h("section", { class: "card empty" }, h("h1", {}, "Web chưa được nối với máy chủ dữ liệu"), h("p", { class: "muted" }, "Điền địa chỉ Supabase vào file web/config.js rồi đẩy lên GitHub.")));
} else {
  sb = createClient(SUPABASE_URL, SUPABASE_KEY);
  sb.auth.onAuthStateChange((event, s) => {
    if (s) session = s;
    if (event === "SIGNED_OUT" && profile) { profile = null; player.stop(); leave = () => {}; nav++; loginView("login", "Phiên đăng nhập đã kết thúc, hãy đăng nhập lại."); }
  });
  addEventListener("hashchange", route);
  document.addEventListener("touchstart", () => {}, { passive: true }); // Safari trên iPhone cần dòng này để nhận trạng thái nhấn giữ
  start().catch((e) => show(h("section", { class: "card empty" }, h("h2", {}, "Chưa mở được"), h("p", { class: "error" }, e.message), h("button", { class: "primary", onclick: () => location.reload() }, "Thử lại"))));
}
