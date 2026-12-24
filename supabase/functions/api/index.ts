// deno-lint-ignore-file no-control-regex
// Edge Function "api": đăng ký, tìm truyện, tạo truyện, kéo chương và quản trị.
// Giữ BẬT "Verify JWT": cổng của Supabase kiểm tra khóa công khai trong header apikey/Authorization.
// Phiên của người dùng gửi ở header x-user-token và hàm tự kiểm tra quyền ở từng action.

const SITE = "https://truyenfull.live";
const UA = "NgheTruyen/1.0";
const GAP_MS = Number(Deno.env.get("CRAWL_GAP_MS") ?? 1000); // giãn cách giữa hai lần tải để không gây tải cho trang nguồn
const RUN_MS = 52_000; // mỗi lượt kéo; lịch chạy mỗi phút sẽ gọi lượt kế tiếp
const BATCH = 10;
const EMAIL_DOMAIN = "users.nghe-truyen.invalid"; // Supabase cần email; tên miền .invalid không bao giờ nhận thư

class UserError extends Error {}

// ------------------------------------------------------------------ Đọc HTML trang nguồn

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", ndash: "–", mdash: "—" };

export function decode(s: string): string {
  return s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

const text = (html: string) => decode(html.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

function between(html: string, start: string, end: string): string {
  const i = html.indexOf(start);
  if (i < 0) return "";
  const j = html.indexOf(end, i + start.length);
  return html.slice(i + start.length, j < 0 ? undefined : j);
}

export function parseStory(html: string) {
  const title = text(html.match(/<h3 class="title"[^>]*>([\s\S]*?)<\/h3>/)?.[1] ?? "");
  if (!title) throw new UserError("Trang này không phải trang truyện.");
  const info = between(html, 'class="info"', 'class="col-xs-12 col-sm-8');
  const row = (label: string) => text(between(info, `<h3>${label}:</h3>`, "</div>")) || null;
  return { title, author: row("Tác giả"), genres: row("Thể loại"), status: row("Trạng thái") };
}

export function parseList(html: string, story: string) {
  const last = Number(html.match(/<input[^>]*id="total-page"[^>]*value="(\d+)"/)?.[1] ?? 1) || 1;
  const block = between(html, 'id="list-chapter"', 'id="truyen-id"');
  const chapters: { slug: string; title: string }[] = [];
  const seen = new Set<string>();
  for (const [, href, inner] of block.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const m = href.match(/^https?:\/\/[^/]+\/([a-z0-9-]+)\/([a-z0-9-]+)\/?$/);
    if (!m || m[1] !== story || /^trang-\d+$/.test(m[2]) || seen.has(m[2])) continue;
    seen.add(m[2]);
    chapters.push({ slug: m[2], title: text(inner) || m[2] });
  }
  return { last, chapters };
}

/** Trang kết quả tìm kiếm / thể loại / danh sách của trang nguồn. */
export function parseListing(html: string) {
  const items = html.split('itemtype="https://schema.org/Book"').slice(1).flatMap((row) => {
    const m = row.match(/class="truyen-title"[^>]*>\s*<a\s[^>]*href="https?:\/\/[^/]+\/([a-z0-9-]+)\/"[^>]*>([\s\S]*?)<\/a>/);
    if (!m) return [];
    return [{
      slug: m[1], title: text(m[2]),
      author: text(row.match(/itemprop="author"[^>]*>([\s\S]*?)<\/span>\s*<\/div>/)?.[1] ?? "") || null,
      full: row.includes("label-full"),
      latest: text(between(row, 'class="col-xs-2 text-info">', "</a>")) || null,
    }];
  });
  const pager = between(html, '<ul class="pagination', "</ul>");
  const pages = [...pager.matchAll(/(?:trang-|page=)(\d+)/g)].map((m) => Number(m[1]));
  return { items, last: Math.max(1, ...pages) };
}

/** Đường dẫn tương ứng trên trang nguồn. Trang nguồn chỉ cho lọc theo một tiêu chí mỗi lần. */
export function listingPath(b: Record<string, unknown>): string {
  const page = Math.min(Math.max(Math.trunc(Number(b.page)) || 1, 1), 5000);
  const group = String(b.group ?? "");
  if (group === "q") {
    const q = String(b.value ?? "").trim().slice(0, 200);
    if (!q) throw new UserError("Hãy nhập từ khóa.");
    return `/tim-kiem/?tukhoa=${encodeURIComponent(q)}${page > 1 ? `&page=${page}` : ""}`;
  }
  if (!["danh-sach", "the-loai", "top-truyen"].includes(group) || !isSlug(b.value)) throw new UserError("Bộ lọc không hợp lệ.");
  return `/${group}/${b.value}/${group === "the-loai" && b.full ? "hoan/" : ""}${page > 1 ? `trang-${page}/` : ""}`;
}

/** Nội dung chương, mỗi đoạn một dòng, đã bỏ link và câu quảng cáo của trang nguồn. */
export function parseChapter(html: string): string {
  const i = html.indexOf('id="chapter-c"');
  if (i < 0) return "";
  const from = html.indexOf(">", i) + 1;
  const ends = ['id="ads-chapter-bottom"', 'class="chapter-end"', 'id="chapter-nav-bot"'].map((m) => html.indexOf(m, from)).filter((n) => n > 0);
  let body = html.slice(from, ends.length ? Math.min(...ends) : undefined);
  body = body.slice(0, ends.length ? body.lastIndexOf("<") : undefined);
  body = body
    .replace(/<(script|style|iframe|ins)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<a\s[^>]*href="[^"]*truyenfull[^"]*"[^>]*>[\s\S]*?<\/a>/gi, "\u0001")
    .replace(/\s*\n\s*/g, " ")
    .replace(/<\/?(?:br|p|div|h\d|li|hr)\b[^>]*>/gi, "\n");
  body = decode(body.replace(/<[^>]+>/g, ""))
    // \u0001 đánh dấu chỗ link quảng cáo vừa bị bỏ.
    // Phần đuôi chỉ bị bỏ khi ngắn (tên miền viết lách kiểu "- www..."), tránh cắt nhầm lời truyện.
    .replace(/(?:Nguồn(?: truyện)?\s*:?|Bạn đang (?:đọc|xem|theo dõi)[^.!?\n]{0,60})?\s*\u0001[^\n]{0,60}(?=\n|$)/gi, "")
    .replace(/\u0001/g, "")
    .replace(/(?:https?:\/\/|www\.)\S*truyenfull\S*/gi, "");
  return body.split("\n").map((l) => l.replace(/[\s\u200b\ufeff]+/g, " ").trim()).filter((l) => /[\p{L}\p{N}]/u.test(l)).join("\n").normalize("NFC");
}

/** Nhận link truyện (hoặc link chương) của truyenfull.live, trả về slug; không phải link thì trả về null. */
export function slugFromInput(input: string): string | null {
  const s = input.trim();
  if (!/^(https?:\/\/|www\.|truyenfull\.)/i.test(s)) return null;
  let url: URL;
  try { url = new URL(/^https?:/i.test(s) ? s : "https://" + s); } catch { throw new UserError("Đường dẫn không hợp lệ."); }
  if (url.hostname.replace(/^www\./, "") !== "truyenfull.live") throw new UserError("Chỉ hỗ trợ link từ truyenfull.live.");
  const slug = url.pathname.split("/")[1] ?? "";
  if (!isSlug(slug)) throw new UserError("Link này không phải link truyện. Ví dụ đúng: https://truyenfull.live/vu-dong-can-khon/");
  return slug;
}

const isSlug = (s: unknown): s is string => typeof s === "string" && /^[a-z0-9-]{1,200}$/.test(s);

// ------------------------------------------------------------------ Gọi mạng

async function getPage(path: string): Promise<string> {
  const res = await fetch(SITE + path, { headers: { "User-Agent": UA, "Accept-Language": "vi" }, signal: AbortSignal.timeout(20_000) });
  if (new URL(res.url).hostname !== "truyenfull.live") { await res.body?.cancel(); throw new Error("Trang nguồn chuyển hướng sang trang khác"); }
  if (!res.ok) { await res.body?.cancel(); throw new Error(`Trang nguồn trả về lỗi ${res.status}`); }
  return await res.text();
}

const base = () => Deno.env.get("SUPABASE_URL")!;
const serviceKey = () => Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

async function supa(path: string, body?: unknown, method = "POST", token = serviceKey()) {
  const res = await fetch(base() + path, {
    method, headers: { apikey: serviceKey(), Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  const data = raw ? JSON.parse(raw) : null;
  if (!res.ok) throw Object.assign(new Error(data?.message ?? data?.msg ?? `HTTP ${res.status}`), { status: res.status, code: data?.error_code ?? data?.code });
  return data;
}
const rpc = (name: string, args: Record<string, unknown> = {}) => supa(`/rest/v1/rpc/${name}`, args);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

// ------------------------------------------------------------------ Kéo truyện

async function saveChapter(story_id: number, storySlug: string, c: { idx: number; slug: string }) {
  let content = "", error: string | null = null;
  try {
    content = parseChapter(await getPage(`/${storySlug}/${c.slug}/`));
    if (!content) error = "Chương không có nội dung chữ";
  } catch (e) { error = message(e); }
  await rpc("srv_save_chapter", { p_story: story_id, p_idx: c.idx, p_content: content || null, p_error: error });
  return error;
}

async function crawl() {
  if (!(await rpc("srv_lease", { p_seconds: 90 }))) return;
  const stop = Date.now() + RUN_MS;
  let failures = 0; // lỗi liên tiếp: có thể trang nguồn đang chặn hoặc sập, dừng lượt này
  try {
    while (Date.now() < stop && failures < 5) {
      const job = await rpc("srv_next_job", { p_batch: BATCH });
      if (!job) return;
      if (job.page) {
        const t = Date.now();
        try {
          const { last, chapters } = parseList(await getPage(`/${job.slug}/${job.page > 1 ? `trang-${job.page}/` : ""}`), job.slug);
          if (!chapters.length) throw new Error(`Không đọc được danh sách chương ở trang ${job.page}`);
          await rpc("srv_save_page", { p_story: job.story_id, p_page: job.page, p_last: last, p_chapters: chapters });
          failures = 0;
        } catch (e) {
          failures++;
          if (failures >= 3) { await rpc("srv_story_error", { p_story: job.story_id, p_error: message(e) }); failures = 0; }
        }
        await sleep(Math.max(0, GAP_MS - (Date.now() - t)));
        continue;
      }
      for (const c of job.chapters) {
        if (Date.now() >= stop || failures >= 5) break;
        const t = Date.now();
        failures = (await saveChapter(job.story_id, job.slug, c)) ? failures + 1 : 0;
        await sleep(Math.max(0, GAP_MS - (Date.now() - t)));
      }
    }
  } finally {
    await rpc("srv_unlease");
  }
}

function background(p: Promise<unknown>) {
  const safe = p.catch((e) => console.error("Lỗi kéo truyện:", e));
  // deno-lint-ignore no-explicit-any
  (globalThis as any).EdgeRuntime?.waitUntil(safe);
}

// ------------------------------------------------------------------ Các action

type Body = Record<string, unknown>;

function credentials(b: Body) {
  const username = String(b.username ?? "").trim().toLowerCase();
  const password = String(b.password ?? "");
  if (!/^[a-z0-9_]{3,30}$/.test(username)) throw new UserError("Tên đăng nhập gồm 3–30 ký tự: chữ không dấu, số hoặc dấu gạch dưới.");
  checkPassword(password);
  return { username, password };
}
function checkPassword(p: string) {
  if (!p) throw new UserError("Hãy nhập mật khẩu.");
}
/** Supabase đòi mật khẩu 6–72 ký tự, còn web này không giới hạn: gửi sang bản băm dài cố định. Phải trùng với web/app.js. */
export async function derive(username: string, password: string): Promise<string> {
  const data = new TextEncoder().encode(`nghe-truyen:${username}:${password.normalize("NFC")}`);
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function register(b: Body) {
  const { username, password } = credentials(b);
  const { invite_code } = await rpc("srv_config");
  if (String(b.invite ?? "").trim().toUpperCase() !== invite_code.toUpperCase()) throw new UserError("Mã mời không đúng.");
  let user;
  try {
    user = await supa("/auth/v1/admin/users", { email: `${username}@${EMAIL_DOMAIN}`, password: await derive(username, password), email_confirm: true });
  } catch (e) {
    const err = e as { status?: number; code?: string };
    if (err.code === "email_exists") throw new UserError("Tên đăng nhập này đã có người dùng.");
    throw e;
  }
  try {
    await rpc("srv_add_profile", { p_user: user.id, p_username: username, p_url: `${base()}/functions/v1/api`, p_key: Deno.env.get("SUPABASE_ANON_KEY") ?? "" });
  } catch (e) {
    await supa(`/auth/v1/admin/users/${user.id}`, undefined, "DELETE"); // không để lại tài khoản dở dang
    throw e;
  }
  return { ok: true };
}

async function create(uid: string, b: Body) {
  let slug = isSlug(b.slug) ? b.slug : null;
  if (!slug) {
    const input = String(b.input ?? "").trim().slice(0, 300);
    if (!input) throw new UserError("Hãy nhập tên truyện hoặc dán link.");
    slug = slugFromInput(input);
    if (!slug) {
      const results = parseListing(await getPage(listingPath({ group: "q", value: input }))).items.map(({ slug, title }) => ({ slug, title }));
      if (!results.length) throw new UserError(`Không tìm thấy truyện nào tên "${input}".`);
      if (results.length > 1) return { results };
      slug = results[0].slug;
    }
  }
  let html: string;
  try { html = await getPage(`/${slug}/`); } catch (e) {
    throw new UserError(/404/.test(message(e)) ? "Không tìm thấy truyện ở link này." : `Không mở được trang nguồn: ${message(e)}`);
  }
  const s = parseStory(html);
  const story_id = await rpc("srv_add_story", { p_user: uid, p_slug: slug, p_title: s.title, p_author: s.author, p_genres: s.genres, p_status: s.status });
  background(crawl());
  return { story_id };
}

/** Người đọc mở một chương chưa kéo tới: lấy ngay chương đó. */
async function chapterNow(uid: string, b: Body) {
  const story_id = Number(b.story_id), idx = Number(b.idx);
  if (!Number.isInteger(story_id) || !Number.isInteger(idx)) throw new UserError("Chương không hợp lệ.");
  const c = await rpc("srv_chapter_slug", { p_user: uid, p_story: story_id, p_idx: idx });
  if (!c) throw new UserError("Không tìm thấy chương này trong tủ sách của bạn.");
  if (!c.done) {
    const error = await saveChapter(story_id, c.story, { idx, slug: c.chapter });
    if (error) throw new UserError(`Chưa tải được chương này: ${error}`);
  }
  return { ok: true };
}

async function admin(b: Body) {
  if (b.action === "admin_list") return { users: await rpc("srv_users"), invite_code: (await rpc("srv_config")).invite_code };
  if (b.action === "admin_invite") {
    const code = String(b.code ?? "").trim();
    if (!/^[\p{L}\p{N}_-]{4,40}$/u.test(code)) throw new UserError("Mã mời gồm 4–40 chữ, số, gạch ngang hoặc gạch dưới.");
    await rpc("srv_set_invite", { p_code: code });
    return { ok: true };
  }
  const target = String(b.user_id ?? "");
  const member = /^[0-9a-f-]{36}$/.test(target) ? await rpc("srv_member", { p_user: target }) : null;
  if (!member) throw new UserError("Không tìm thấy tài khoản.");
  checkPassword(String(b.password ?? ""));
  await supa(`/auth/v1/admin/users/${target}`, { password: await derive(member.username, String(b.password)) }, "PUT");
  return { ok: true };
}

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-user-token", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  try {
    const b: Body = await req.json().catch(() => ({}));
    if (b.action === "register") return reply(await register(b));
    if (b.action === "tick") {
      const { cron_secret } = await rpc("srv_config");
      if (req.headers.get("x-cron-secret") !== cron_secret) return reply({ error: "Không có quyền." }, 403);
      background(crawl());
      return reply({ ok: true });
    }
    const token = req.headers.get("x-user-token") ?? "";
    const user = token ? await supa("/auth/v1/user", undefined, "GET", token).catch(() => null) : null;
    const member = user?.id ? await rpc("srv_member", { p_user: user.id }) : null;
    if (!member) return reply({ error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại." }, 401);
    if (b.action === "create") return reply(await create(user.id, b));
    if (b.action === "browse") return reply(parseListing(await getPage(listingPath(b)).catch((e) => {
      throw new UserError(`Không mở được trang nguồn: ${message(e)}`);
    })));
    if (b.action === "chapter") return reply(await chapterNow(user.id, b));
    if (String(b.action).startsWith("admin_")) {
      if (!member.is_admin) return reply({ error: "Chỉ quản trị viên được dùng chức năng này." }, 403);
      return reply(await admin(b));
    }
    return reply({ error: "Yêu cầu không hợp lệ." }, 400);
  } catch (e) {
    if (e instanceof UserError) return reply({ error: e.message }, 400);
    console.error(e);
    return reply({ error: "Máy chủ gặp lỗi, hãy thử lại sau ít phút." }, 500);
  }
}

if (!Deno.env.get("NO_SERVE")) Deno.serve(handler);
