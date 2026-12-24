// deno test -A dev/api_test.ts   (không gọi ra mạng: trang nguồn được giả lập)
import { assert, assertEquals } from "jsr:@std/assert@1";
import { makeHandler, openDb } from "./server.ts";
Deno.env.set("CRAWL_GAP_MS", "0");
const { derive, handler, parseChapter, listingPath, parseList, parseListing, parseStory, slugFromInput, decode } = await import("../supabase/functions/api/index.ts");

// deno-lint-ignore no-explicit-any
type Any = any;
const page = (body: string) => `x<div id="chapter-c" class="chapter-c"><div id="ads-chapter-top"></div>${body}</div><div id="ads-chapter-bottom"></div>`;

Deno.test("chương: bỏ mọi kiểu quảng cáo chèn cuối đoạn, giữ nguyên lời truyện", () => {
  const A = '<a href="https://truyenfull.vn" style="color:white;">';
  for (const ad of [
    `Nguồn truyện: ${A}Truyện FULL</a>`,
    `Bạn đang đọc truyện được lấy tại ${A}</a> chấm cơm.`,
    `Bạn đang đọc truyện tại ${A}</a> - http://truyenfull.vn`,
    `Bạn đang đọc truyện tại ${A}Truyện FULL</a> - www.Truyện FULL`,
    `Bạn đang đọc truyện được copy tại ${A}Truyện FULL</a>`,
    `${A}Nguồn: http://truyenfull.vn</a>`,
  ]) assertEquals(parseChapter(page(`Trời đã sáng... ${ad}<br><br>- Đi thôi!`)), "Trời đã sáng...\n- Đi thôi!");
});

Deno.test("chương: link quảng cáo giữa câu không làm mất chữ phía sau", () => {
  const tail = "ông lão vẫn ngồi đó rất lâu, chờ người con trai trở về sau mười hai năm xa cách, lòng đầy lo lắng.";
  assertEquals(parseChapter(page(`Hôm ấy <a href="http://truyenfull.vn/">x</a> ${tail}`)), `Hôm ấy ${tail}`);
});

Deno.test("chương: thực thể HTML, thẻ lạ, script, thiếu nội dung", () => {
  assertEquals(parseChapter(page("<p>&quot;A &amp; B&quot;</p><script>alert(1)</script><p>C&nbsp;D&#8230;</p><p>***</p>")), '"A & B"\nC D…');
  assertEquals(parseChapter("<html></html>"), "");
  assertEquals(decode("&#x1EA1;&#0;&la;"), "ạ&la;");
});

Deno.test("link nhập vào: chỉ nhận truyenfull.live", () => {
  assertEquals(slugFromInput(" https://truyenfull.live/vu-dong-can-khon/ "), "vu-dong-can-khon");
  assertEquals(slugFromInput("truyenfull.live/vu-dong-can-khon/chuong-5/"), "vu-dong-can-khon");
  assertEquals(slugFromInput("Vũ Động Càn Khôn"), null);
  for (const bad of ["https://evil.com/a/", "https://truyenfull.live.evil.com/a/", "https://truyenfull.live/", "http://127.0.0.1/a"]) {
    let failed = false;
    try { slugFromInput(bad); } catch { failed = true; }
    assert(failed, bad);
  }
});

Deno.test("bộ lọc: đúng đường dẫn trang nguồn, chặn giá trị lạ", () => {
  assertEquals(listingPath({ group: "q", value: "kiếm hiệp" }), "/tim-kiem/?tukhoa=ki%E1%BA%BFm%20hi%E1%BB%87p");
  assertEquals(listingPath({ group: "q", value: "a&b", page: 3 }), "/tim-kiem/?tukhoa=a%26b&page=3");
  assertEquals(listingPath({ group: "the-loai", value: "tien-hiep", full: true, page: 2 }), "/the-loai/tien-hiep/hoan/trang-2/");
  assertEquals(listingPath({ group: "danh-sach", value: "truyen-hot", full: true, page: -4 }), "/danh-sach/truyen-hot/");
  for (const bad of [{ group: "ajax", value: "x" }, { group: "the-loai", value: "../x" }, { group: "q", value: " " }, {}]) {
    let failed = false;
    try { listingPath(bad); } catch { failed = true; }
    assert(failed, JSON.stringify(bad));
  }
});

// ---- Trang nguồn giả: truyện "a" 3 trang / 7 chương, chương 4 luôn lỗi
let extra = 0;
let sourceCalls: string[] = [];
const CH = (n: number) => `<li><a href="https://truyenfull.live/a/chuong-${n}/" title="x"><span>Chương </span>${n}: Tên ${n}</a></li>`;
function source(path: string): string | null {
  sourceCalls.push(path);
  const list = (ns: number[]) =>
    `<div class="books"><img src="https://s.test/a.webp"></div> <div class="info"><div><h3>Tác giả:</h3><a>Ai Đó</a></div><div><h3>Thể loại:</h3><a>X</a>, <a>Y</a></div><div><h3>Trạng thái:</h3><span>Full</span></div></div><div class="col-xs-12 col-sm-8 col-md-8 desc"></div><h3 class="title">Truyện A</h3>` +
    `<div id="list-chapter">${ns.map(CH).join("")}<a href="https://truyenfull.live/a/trang-2/#list-chapter">2</a></div><input id="truyen-id"><input id="total-page" type="hidden" value="3">`;
  if (path === "/a/") return list([1, 2, 3]);
  if (path === "/a/trang-2/") return list([4, 5, 6]);
  if (path === "/a/trang-3/") return list(extra ? [7, 8] : [7]);
  if (path === "/a/chuong-4/") return null;
  const m = path.match(/^\/a\/chuong-(\d)\/$/);
  if (m) return page(`Nội dung ${m[1]}`);
  if (path.startsWith("/tim-kiem/")) {
    const item = (s: string) => `<div itemtype="https://schema.org/Book"><h3 class="truyen-title" itemprop="name"><a href="https://truyenfull.live/${s}/" title="t">Truyện ${s}</a></h3></div>`;
    return path.includes("nhieu") ? item("a") + item("b") : path.includes("mot") ? item("a") : "";
  }
  return null;
}

Deno.test("toàn luồng: tài khoản, kéo truyện, tủ sách, đồng bộ, phân quyền", async (t) => {
  const db = await openDb();
  await db.exec("update public.app_config set invite_code = 'MOI'");
  const app = makeHandler(db, handler);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Any, init?: Any) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input);
    if (url.hostname === "truyenfull.live") {
      const html = source(url.pathname + url.search);
      const res = new Response(html ?? "", { status: html === null ? 500 : 200 });
      Object.defineProperty(res, "url", { value: url.href });
      return res;
    }
    return await app(new Request(url, init));
  }) as typeof fetch;
  // Chờ việc kéo nền như Edge Runtime
  let bg: Promise<unknown> = Promise.resolve();
  (globalThis as Any).EdgeRuntime = { waitUntil: (p: Promise<unknown>) => { bg = p; } };

  const B = Deno.env.get("SUPABASE_URL")!;
  const post = async (path: string, body: unknown, token = "", headers = {}) => {
    const r = await fetch(B + path, { method: "POST", headers: { authorization: `Bearer ${token}`, "x-user-token": token, ...headers }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() as Any };
  };
  const api = (body: unknown, token = "", headers = {}) => post("/functions/v1/api", body, token, headers);
  const rpc = async (name: string, args: unknown, token = "") => (await post(`/rest/v1/rpc/${name}`, args, token));
  const login = async (u: string, p: string) => (await post("/auth/v1/token?grant_type=password", { email: `${u}@users.nghe-truyen.invalid`, password: await derive(u, p) })).data.access_token;

  try {
    await t.step("đăng ký: sai mã mời, tên xấu, mật khẩu trống, trùng tên; mật khẩu 1 ký tự vẫn được", async () => {
      assertEquals((await api({ action: "register", username: "an", password: "123456", invite: "MOI" })).status, 400);
      assertEquals((await api({ action: "register", username: "chu_nha", password: "123456", invite: "sai" })).data.error, "Mã mời không đúng.");
      assertEquals((await api({ action: "register", username: "chu_nha", password: "", invite: "MOI" })).status, 400);
      assertEquals((await api({ action: "register", username: "Chu_Nha", password: "123456", invite: "moi" })).status, 200);
      assertEquals((await api({ action: "register", username: "chu_nha", password: "123456", invite: "MOI" })).data.error, "Tên đăng nhập này đã có người dùng.");
      assertEquals((await api({ action: "register", username: "khach", password: "a", invite: "MOI" })).status, 200);
    });
    const chu = await login("chu_nha", "123456"), khach = await login("khach", "a");
      assert(khach);

    await t.step("người đầu tiên là quản trị, người sau thì không", async () => {
      assertEquals((await rpc("my_profile", {}, chu)).data.is_admin, true);
      assertEquals((await rpc("my_profile", {}, khach)).data.is_admin, false);
      for (const action of ["admin_list", "admin_invite", "admin_reset"]) assertEquals((await api({ action, code: "HACK1" }, khach)).status, 403);
    });

    await t.step("chưa đăng nhập hoặc gọi thẳng hàm nội bộ đều bị chặn", async () => {
      assertEquals((await api({ action: "create", input: "https://truyenfull.live/a/" })).status, 401);
      assertEquals((await api({ action: "tick" }, chu, { "x-cron-secret": "sai" })).status, 403);
      for (const fn of ["srv_config", "srv_users"]) assertEquals((await rpc(fn, {}, chu)).status, 403, fn);
      assertEquals((await rpc("srv_set_invite", { p_code: "x" }, chu)).status, 403);
      assertEquals((await rpc("my_library", {})).status, 403);
      for (const table of ["app_config", "profiles", "stories", "chapters", "library"]) {
        await db.transaction(async (tx) => {
          await tx.exec("set local role authenticated");
          let denied = false;
          try { await tx.query(`select * from public.${table}`); } catch { denied = true; }
          assert(denied, table);
          await tx.rollback();
        });
      }
    });

    await t.step("tìm theo tên: không có, nhiều kết quả, một kết quả", async () => {
      assertEquals((await api({ action: "create", input: "khong co" }, chu)).status, 400);
      assertEquals((await api({ action: "create", input: "nhieu" }, chu)).data.results.map((r: Any) => r.slug), ["a", "b"]);
      const r = await api({ action: "create", input: "mot" }, chu);
      assertEquals(r.status, 200);
      await bg;
    });

    await t.step("kéo đủ, đúng thứ tự, chương lỗi được đánh dấu sau 3 lần", async () => {
      const [s] = (await rpc("my_library", {}, chu)).data;
      assertEquals([s.title, s.author, s.genres, s.status, s.crawl_state, s.total, s.fetched, s.failed], ["Truyện A", "Ai Đó", "X, Y", "Full", "done", 7, 6, 1]);
      const list = (await rpc("story_chapters", { p_story: s.id }, chu)).data;
      assertEquals(list.map((c: Any) => [c[0], c[1], c[2]]), [1, 2, 3, 4, 5, 6, 7].map((n) => [n, `Chương ${n}: Tên ${n}`, n === 4 ? -1 : 1]));
      assertEquals((await rpc("read_chapter", { p_story: s.id, p_idx: 2 }, chu)).data.content, "Nội dung 2");
      assertEquals((await api({ action: "chapter", story_id: s.id, idx: 4 }, chu)).status, 400);
    });

    await t.step("tài khoản khác không thấy, không đọc, không sửa được", async () => {
      assertEquals((await rpc("my_library", {}, khach)).data, []);
      assertEquals((await rpc("story_chapters", { p_story: 1 }, khach)).data, []);
      assertEquals((await rpc("read_chapter", { p_story: 1, p_idx: 1 }, khach)).data, null);
      assertEquals((await api({ action: "chapter", story_id: 1, idx: 1 }, khach)).status, 400);
      await rpc("remove_story", { p_story: 1 }, khach);
      assertEquals((await rpc("my_library", {}, chu)).data.length, 1);
    });

    await t.step("thêm lại cùng truyện: dùng chung bản cũ và lấy thêm chương mới", async () => {
      extra = 1; sourceCalls = [];
      assertEquals((await api({ action: "create", input: "https://truyenfull.live/a/chuong-2/" }, khach)).data.story_id, 1);
      await bg;
      assertEquals(sourceCalls, ["/a/", "/a/trang-3/", "/a/chuong-8/"]);
      assertEquals((await rpc("my_library", {}, khach)).data[0].total, 8);
    });

    await t.step("vị trí đọc: riêng từng người, bản cũ không đè bản mới, chặn giờ tương lai", async () => {
      const now = Date.now(), at = (ms: number) => new Date(now + ms).toISOString();
      const pos = async (tk: string) => { const s = (await rpc("my_library", {}, tk)).data[0]; return [s.idx, s.para]; };
      await rpc("save_progress", { p_story: 1, p_idx: 3, p_para: 12, p_at: at(-5000) }, chu);
      await rpc("save_progress", { p_story: 1, p_idx: 1, p_para: 1, p_at: at(-9000) }, chu);
      assertEquals(await pos(chu), [3, 12]);
      await rpc("save_progress", { p_story: 1, p_idx: 99, p_para: 0, p_at: at(-1000) }, chu);
      assertEquals(await pos(chu), [3, 12]);
      await rpc("save_progress", { p_story: 1, p_idx: 5, p_para: 2, p_at: at(9e8) }, chu);
      await rpc("save_progress", { p_story: 1, p_idx: 6, p_para: 4, p_at: at(60_000) }, chu);
      assertEquals(await pos(chu), [6, 4]);
      assertEquals(await pos(khach), [1, 0]);
    });

    await t.step("cấu hình: 7 mức tốc độ, mức khác bị từ chối", async () => {
      for (const r of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) assertEquals((await rpc("save_prefs", { p_voice: "v", p_rate: r }, chu)).status, 200);
      assertEquals((await rpc("save_prefs", { p_voice: "v", p_rate: 3 }, chu)).status, 400);
      assertEquals((await rpc("my_profile", {}, chu)).data.rate == 2, true);
      assertEquals((await rpc("my_profile", {}, khach)).data.voice, null);
    });

    await t.step("tên hồ sơ: tự đổi tên mình, tối đa 40 ký tự, để trống thì về tên đăng nhập", async () => {
      assertEquals((await rpc("save_name", { p_name: "  Bạn   Đọc \n Khuya " }, chu)).data, "Bạn Đọc Khuya");
      const { data } = await rpc("my_profile", {}, chu);
      assertEquals([data.username, data.display_name], ["chu_nha", "Bạn Đọc Khuya"]);
      assertEquals((await rpc("my_profile", {}, khach)).data.display_name, null, "không đụng tới người khác");
      assertEquals((await api({ action: "admin_list" }, chu)).data.users.map((u: Any) => u.display_name), ["Bạn Đọc Khuya", null]);
      assertEquals((await rpc("save_name", { p_name: "x".repeat(41) }, chu)).status, 400);
      assertEquals((await rpc("save_name", { p_name: "x" }, "")).status, 403, "chưa đăng nhập");
      assertEquals((await rpc("save_name", { p_name: "  " }, chu)).data, null);
    });
    await t.step("quản trị: đổi mã mời, đặt lại mật khẩu", async () => {
      const { users } = (await api({ action: "admin_list" }, chu)).data;
      const id = users.find((u: Any) => u.username === "khach").user_id;
      assertEquals((await api({ action: "admin_reset", user_id: id, password: "matkhaumoi" }, chu)).status, 200);
      assertEquals(await login("khach", "a"), undefined);
      assert(await login("khach", "matkhaumoi"));
      assertEquals((await api({ action: "admin_invite", code: "MA-MOI" }, chu)).status, 200);
      assertEquals((await api({ action: "register", username: "khach2", password: "123456", invite: "MOI" })).status, 400);
    });

    await t.step("lịch nền: chỉ gọi khi có việc và không ai đang kéo", async () => {
      const calls = async () => { await db.exec("select public.crawl_tick()"); return Number(((await db.query("select count(*) n from net.calls")).rows[0] as Any).n); };
      assertEquals(await calls(), 0);
      await rpc("retry_failed", { p_story: 1 }, chu);
      await db.exec("update public.app_config set crawl_lease = now() + interval '1 minute'");
      assertEquals(await calls(), 0);
      await db.exec("update public.app_config set crawl_lease = '-infinity'");
      assertEquals(await calls(), 1);
    });

    await t.step("xóa truyện: chỉ mất hẳn khi không còn ai giữ", async () => {
      const count = async () => Number(((await db.query("select count(*) n from public.chapters")).rows[0] as Any).n);
      await rpc("remove_story", { p_story: 1 }, chu);
      assertEquals(await count(), 8);
      await rpc("remove_story", { p_story: 1 }, await login("khach", "matkhaumoi"));
      assertEquals(await count(), 0);
    });
  } finally {
    globalThis.fetch = realFetch;
    await db.close();
  }
});

Deno.test("trang thật đã lưu (bỏ qua nếu không có mẫu)", async () => {
  const dir = Deno.env.get("SAMPLES");
  if (!dir) return;
  const read = (f: string) => Deno.readTextFile(`${dir}/${f}`);
  const story = await read("story.html");
  const s = parseStory(story);
  assertEquals([s.title, s.author, s.genres, s.status], ["Vũ Động Càn Khôn", "Thiên Tàm Thổ Đậu", "Tiên Hiệp, Huyền Huyễn", "Full"]);
  const l = parseList(story, "vu-dong-can-khon");
  assertEquals([l.last, l.chapters.length, l.chapters[0].title], [27, 50, "Chương 1: Lâm Động"]);
  const end = parseList(await read("last.html"), "vu-dong-can-khon");
  assertEquals([end.chapters.length, end.chapters.at(-1)?.slug], [9, "chuong-1309"]);
  const found = parseListing(await read("s1.html")).items[0];
  assertEquals([found.slug, found.title, found.author, found.full, found.latest], ["vu-dong-can-khon", "Vũ Động Càn Khôn", "Thiên Tàm Thổ Đậu", true, "Chương 1309"]);
  for (const [f, last] of [["../glist.html", 49], ["../slist.html", 15]] as const) {
    const r = parseListing(await read(f));
    assertEquals(r.last, last);
    assert(r.items.length > 20 && r.items.every((x) => x.title && x.author && x.latest), f);
  }
  for (const f of ["c1.html", "c700.html"]) {
    const c = parseChapter(await read(f));
    assert(c.length > 5000 && c.split("\n").length > 50);
    assert(!/truyenfull|Truyện FULL|chấm cơm|Bạn đang đọc|[<>]/i.test(c), f);
  }
});
