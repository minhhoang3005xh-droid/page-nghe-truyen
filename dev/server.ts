// Máy chủ thử trên máy cá nhân: chạy đúng schema.sql và Edge Function thật,
// chỉ giả lập phần đăng nhập và lịch chạy của Supabase.
//   deno run -A dev/server.ts      -> http://localhost:8100, mã mời THUNGHIEM
import { PGlite } from "npm:@electric-sql/pglite@0.6.4";

const PORT = Number(Deno.env.get("PORT") ?? 8100);
Deno.env.set("SUPABASE_URL", `http://localhost:${PORT}`);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-key");
Deno.env.set("NO_SERVE", "1");

const STUBS = `
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth; create schema cron; create schema net;
  grant usage on schema public, auth to anon, authenticated, service_role;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text unique, password text);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.uid', true), '')::uuid $$;
  create function cron.schedule(text, text, text) returns bigint language sql as 'select 1::bigint';
  create table net.calls (url text, headers jsonb);
  create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int) returns bigint
    language sql as 'insert into net.calls values (url, headers); select 1::bigint';
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`;

export async function openDb() {
  const db = new PGlite();
  await db.exec(STUBS);
  const file = await Deno.readTextFile(new URL("../supabase/schema.sql", import.meta.url));
  const sql = file.split("\n").filter((l) => !l.startsWith("create extension")).join("\n");
  await db.exec(sql);
  await db.exec(sql); // chạy lại lần hai phải không lỗi
  return db;
}

// deno-lint-ignore no-explicit-any
type Any = any;
const HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "*",
};
const json = (d: Any, status = 200) => new Response(JSON.stringify(d ?? null), { status, headers: HEADERS });

function uidOf(token: string): string {
  try { return JSON.parse(atob(token.split(".")[1])).sub; } catch { return ""; }
}

function session(id: string) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replaceAll("=", "");
  const access_token = `${b64({ alg: "none" })}.${b64({ sub: id, exp, role: "authenticated" })}.x`;
  const user = { id, aud: "authenticated", role: "authenticated" };
  return { access_token, token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: id, user };
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript",
  css: "text/css",
  svg: "image/svg+xml",
  png: "image/png",
};

export function makeHandler(db: PGlite, api: (r: Request) => Promise<Response>) {
  async function rpc(fn: string, req: Request, token: string) {
    const args = await req.json().catch(() => ({}));
    const names = Object.keys(args);
    if (![fn, ...names].every((n) => /^\w+$/.test(n))) return json({}, 400);
    const uid = token === "service-key" ? "" : uidOf(token);
    const role = token === "service-key" ? "service_role" : uid ? "authenticated" : "anon";
    const call = names.map((n, i) => `${n} => $${i + 1}`).join(", ");
    const values = names.map((n) => (args[n] && typeof args[n] === "object" ? JSON.stringify(args[n]) : args[n]));
    try {
      return await db.transaction(async (tx) => {
        await tx.query("select set_config('request.uid', $1, true)", [uid]);
        await tx.exec(`set local role ${role}`);
        const r = await tx.query(`select * from public.${fn}(${call})`, values);
        const single = r.fields.length === 1 && r.fields[0].name === fn;
        return json(single ? (r.rows[0] as Any)?.[fn] : r.rows);
      });
    } catch (e) {
      const message = String((e as Error).message);
      return json({ message }, message.includes("permission denied") ? 403 : 400);
    }
  }

  async function auth(path: string, url: URL, req: Request, token: string) {
    if (path === "/auth/v1/token") {
      const b = await req.json();
      const refresh = url.searchParams.get("grant_type") === "refresh_token";
      const r = refresh
        ? await db.query("select id from auth.users where id = $1", [b.refresh_token])
        : await db.query("select id from auth.users where email = $1 and password = $2", [b.email, b.password]);
      if (!r.rows.length) return json({ error_code: "invalid_credentials", msg: "Invalid login credentials" }, 400);
      return json(session((r.rows[0] as Any).id));
    }
    if (path === "/auth/v1/user") return uidOf(token) ? json({ id: uidOf(token) }) : json({ msg: "bad jwt" }, 401);
    if (path === "/auth/v1/logout") return json({});
    if (token !== "service-key") return json({ msg: "forbidden" }, 403);
    const id = path.split("/")[5];
    if (req.method === "DELETE") {
      await db.query("delete from auth.users where id = $1", [id]);
      return json({});
    }
    const b = await req.json();
    if (req.method === "PUT") {
      await db.query("update auth.users set password = $2 where id = $1", [id, b.password]);
      return json({ id });
    }
    try {
      const r = await db.query("insert into auth.users (email, password) values ($1, $2) returning id", [b.email, b.password]);
      return json(r.rows[0]);
    } catch {
      return json({ error_code: "email_exists", msg: "exists" }, 422);
    }
  }

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const path = url.pathname;
    if (req.method === "OPTIONS") return json({});
    const token = req.headers.get("authorization")?.slice(7) ?? "";
    if (path === "/functions/v1/api") return await api(req);
    if (path.startsWith("/rest/v1/rpc/")) return await rpc(path.slice(13), req, token);
    if (path.startsWith("/auth/v1/")) return await auth(path, url, req, token);
    if (path === "/config.js") {
      const body = `export const SUPABASE_URL = "${url.origin}";\nexport const SUPABASE_KEY = "dev-key";\n`;
      return new Response(body, { headers: { "Content-Type": "text/javascript" } });
    }
    const file = path.endsWith("/") ? path + "index.html" : path;
    try {
      const data = await Deno.readFile(new URL("../web" + file, import.meta.url));
      const type = TYPES[file.split(".").pop()!] ?? "application/octet-stream";
      return new Response(data, { headers: { "Content-Type": type, "Cache-Control": "no-store" } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  };
}

if (import.meta.main) {
  const db = await openDb();
  await db.exec("update public.app_config set invite_code = 'THUNGHIEM'");
  const { handler } = await import("../supabase/functions/api/index.ts");
  Deno.serve({ port: PORT, hostname: "127.0.0.1" }, makeHandler(db, handler));
  // Thay cho pg_cron: 20 giây gọi một lần.
  setInterval(async () => {
    const r = await db.query("select cron_secret from public.app_config");
    const res = await fetch(`http://localhost:${PORT}/functions/v1/api`, {
      method: "POST",
      headers: { "x-cron-secret": (r.rows[0] as Any).cron_secret },
      body: '{"action":"tick"}',
    });
    await res.body?.cancel();
  }, 20_000);
}
