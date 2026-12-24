-- Cơ sở dữ liệu của web nghe truyện.
-- Chạy toàn bộ file này trong Supabase > SQL Editor. Chạy lại nhiều lần không mất dữ liệu.
--
-- Bảo mật: mọi bảng đều bật RLS và KHÔNG có policy nào, nên trình duyệt không đọc/ghi
-- bảng trực tiếp được. Mọi thao tác đi qua các hàm bên dưới, hàm tự kiểm tra auth.uid().

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- ---------------------------------------------------------------- Bảng

create table if not exists public.app_config (
  id            int primary key default 1 check (id = 1),
  invite_code   text not null default upper(substr(md5(gen_random_uuid()::text), 1, 8)),
  cron_secret   text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  function_url  text,
  function_key  text, -- khóa công khai (anon) để lịch chạy nền qua được cổng Verify JWT
  crawl_lease   timestamptz not null default '-infinity'
);
alter table public.app_config add column if not exists function_key text;
insert into public.app_config (id) values (1) on conflict do nothing;

create table if not exists public.profiles (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  username    text not null unique,
  is_admin    boolean not null default false,
  voice       text,
  rate        numeric(3, 2) not null default 1
              check (rate in (0.5, 0.75, 1, 1.25, 1.5, 1.75, 2)),
  created_at  timestamptz not null default now()
);

create table if not exists public.stories (
  id            bigint generated always as identity primary key,
  slug          text not null unique,
  title         text not null,
  author        text,
  genres        text,
  status        text,
  -- listing: đang lấy danh sách chương; crawling: đang lấy nội dung; done: xong
  crawl_state   text not null default 'listing' check (crawl_state in ('listing', 'crawling', 'done', 'error')),
  crawl_error   text,
  next_page     int not null default 1,
  last_crawled  timestamptz not null default '-infinity',
  created_at    timestamptz not null default now()
);

create table if not exists public.chapters (
  story_id  bigint not null references public.stories (id) on delete cascade,
  idx       int not null,
  slug      text not null,
  title     text not null,
  content   text,
  attempts  int not null default 0,
  error     text,
  primary key (story_id, idx),
  unique (story_id, slug)
);
create index if not exists chapters_done on public.chapters (story_id, idx) where content is not null;

create table if not exists public.library (
  user_id    uuid not null references public.profiles (user_id) on delete cascade,
  story_id   bigint not null references public.stories (id) on delete cascade,
  added_at   timestamptz not null default now(),
  -- Vị trí đọc gần nhất: chương thứ mấy, đoạn thứ mấy, lúc nào.
  idx        int not null default 1,
  para       int not null default 0,
  read_at    timestamptz,
  primary key (user_id, story_id)
);
create index if not exists library_story on public.library (story_id);

alter table public.app_config enable row level security;
alter table public.profiles add column if not exists display_name text; -- tên hồ sơ tự đặt; trống thì hiện tên đăng nhập
alter table public.profiles   enable row level security;
alter table public.stories    enable row level security;
alter table public.chapters   enable row level security;
alter table public.library    enable row level security;

-- Truyện không còn trong tủ sách của ai thì xóa luôn để giải phóng dung lượng.
create or replace function public.drop_orphan_story() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.stories s where s.id = old.story_id
    and not exists (select 1 from public.library l where l.story_id = old.story_id);
  return null;
end $$;
drop trigger if exists library_orphan on public.library;
create trigger library_orphan after delete on public.library
  for each row execute function public.drop_orphan_story();

-- ---------------------------------------------------------------- Hàm cho người dùng

create or replace function public.my_profile() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('username', username, 'display_name', display_name, 'is_admin', is_admin, 'voice', voice, 'rate', rate)
  from public.profiles where user_id = auth.uid();
$$;

create or replace function public.save_prefs(p_voice text, p_rate numeric) returns void
language sql security definer set search_path = '' as $$
  update public.profiles set voice = left(p_voice, 200), rate = p_rate where user_id = auth.uid();
$$;

-- Đổi tên hồ sơ của chính mình; để trống thì quay về tên đăng nhập. Tên đăng nhập không đổi.
create or replace function public.save_name(p_name text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_name text := nullif(btrim(regexp_replace(p_name, '\s+', ' ', 'g')), '');
begin
  if length(v_name) > 40 then raise exception 'Tên hồ sơ dài tối đa 40 ký tự.'; end if;
  update public.profiles set display_name = v_name where user_id = auth.uid();
  return v_name;
end $$;

create or replace function public.my_library(p_story bigint default null)
returns table (id bigint, slug text, title text, author text, genres text, status text,
               crawl_state text, crawl_error text, total int, fetched int, failed int,
               idx int, para int, read_at timestamptz, chapter_title text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.slug, s.title, s.author, s.genres, s.status, s.crawl_state, s.crawl_error,
         (select count(*) from public.chapters c where c.story_id = s.id)::int,
         (select count(*) from public.chapters c where c.story_id = s.id and c.content is not null)::int,
         (select count(*) from public.chapters c where c.story_id = s.id and c.content is null and c.attempts >= 3)::int,
         l.idx, l.para, l.read_at,
         (select c.title from public.chapters c where c.story_id = s.id and c.idx = l.idx)
  from public.library l join public.stories s on s.id = l.story_id
  where l.user_id = auth.uid() and (p_story is null or s.id = p_story)
  order by coalesce(l.read_at, l.added_at) desc;
$$;

-- Trả về một mảng JSON để không bị giới hạn 1.000 dòng mỗi lần gọi.
create or replace function public.story_chapters(p_story bigint) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_array(c.idx, c.title,
           case when c.content is not null then 1 when c.attempts >= 3 then -1 else 0 end) order by c.idx), '[]')
  from public.chapters c
  where c.story_id = p_story
    and exists (select 1 from public.library l where l.user_id = auth.uid() and l.story_id = p_story);
$$;

create or replace function public.read_chapter(p_story bigint, p_idx int) returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('idx', c.idx, 'title', c.title, 'content', c.content, 'error', c.error)
  from public.chapters c
  where c.story_id = p_story and c.idx = p_idx
    and exists (select 1 from public.library l where l.user_id = auth.uid() and l.story_id = p_story);
$$;

-- Chỉ ghi khi mới hơn vị trí đang lưu, để thiết bị cũ mở lại không đè mất vị trí mới.
-- Giờ do thiết bị gửi lên nên chặn giờ ở tương lai (đồng hồ thiết bị chạy sai).
create or replace function public.save_progress(p_story bigint, p_idx int, p_para int, p_at timestamptz) returns void
language sql security definer set search_path = '' as $$
  update public.library l set idx = p_idx, para = greatest(p_para, 0), read_at = least(p_at, now())
  where l.user_id = auth.uid() and l.story_id = p_story
    and (l.read_at is null or l.read_at <= least(p_at, now()))
    and exists (select 1 from public.chapters c where c.story_id = p_story and c.idx = p_idx);
$$;

create or replace function public.remove_story(p_story bigint) returns void
language sql security definer set search_path = '' as $$
  delete from public.library where user_id = auth.uid() and story_id = p_story;
$$;

create or replace function public.retry_failed(p_story bigint) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.library where user_id = auth.uid() and story_id = p_story) then return; end if;
  update public.chapters set attempts = 0, error = null where story_id = p_story and content is null;
  update public.stories set crawl_error = null,
    crawl_state = case when crawl_state = 'error' then 'listing' when crawl_state = 'done' then 'crawling' else crawl_state end
  where id = p_story;
end $$;

-- ---------------------------------------------------------------- Hàm nội bộ (chỉ Edge Function gọi)

create or replace function public.srv_config() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('invite_code', invite_code, 'cron_secret', cron_secret) from public.app_config;
$$;

create or replace function public.srv_set_invite(p_code text) returns void
language sql security definer set search_path = '' as $$
  update public.app_config set invite_code = p_code where id = 1;
$$;

-- Người đăng ký đầu tiên là quản trị. Khóa dòng cấu hình để hai người đăng ký cùng lúc không cùng thành quản trị.
drop function if exists public.srv_add_profile(uuid, text, text);
create or replace function public.srv_add_profile(p_user uuid, p_username text, p_url text, p_key text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.app_config where id = 1 for update;
  insert into public.profiles (user_id, username, is_admin)
  values (p_user, p_username, not exists (select 1 from public.profiles));
  update public.app_config set function_url = p_url, function_key = p_key where id = 1;
end $$;

create or replace function public.srv_member(p_user uuid) returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('username', username, 'is_admin', is_admin) from public.profiles where user_id = p_user;
$$;

create or replace function public.srv_users() returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object('user_id', p.user_id, 'username', p.username, 'display_name', p.display_name, 'is_admin', p.is_admin,
    'created_at', p.created_at, 'stories', (select count(*) from public.library l where l.user_id = p.user_id))
    order by p.created_at), '[]') from public.profiles p;
$$;

-- Thêm truyện vào tủ sách. Truyện đã có sẵn thì dùng chung bản cũ và kiểm tra chương mới từ trang cuối.
create or replace function public.srv_add_story(p_user uuid, p_slug text, p_title text, p_author text,
  p_genres text, p_status text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  insert into public.stories (slug, title, author, genres, status)
  values (p_slug, p_title, p_author, p_genres, p_status)
  on conflict (slug) do update set title = excluded.title, author = excluded.author, genres = excluded.genres,
    status = excluded.status, crawl_error = null, crawl_state = 'listing'
  returning id into v_id;
  insert into public.library (user_id, story_id) values (p_user, v_id) on conflict do nothing;
  return v_id;
end $$;

-- Chỉ một lượt kéo chạy tại một thời điểm. Trả về true nếu giành được lượt.
create or replace function public.srv_lease(p_seconds int) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.app_config set crawl_lease = now() + make_interval(secs => p_seconds)
  where id = 1 and crawl_lease < now();
  return found;
end $$;

create or replace function public.srv_unlease() returns void
language sql security definer set search_path = '' as $$
  update public.app_config set crawl_lease = '-infinity' where id = 1;
$$;

-- Việc kế tiếp: luân phiên giữa các truyện để truyện mới không phải chờ truyện cũ xong hết.
create or replace function public.srv_next_job(p_batch int) returns json
language plpgsql security definer set search_path = '' as $$
declare s public.stories; v_chapters json;
begin
  loop
    select * into s from public.stories where crawl_state in ('listing', 'crawling')
    order by last_crawled, id limit 1;
    if not found then return null; end if;
    update public.stories set last_crawled = clock_timestamp() where id = s.id;
    if s.crawl_state = 'listing' then
      return json_build_object('story_id', s.id, 'slug', s.slug, 'page', s.next_page);
    end if;
    select json_agg(json_build_object('idx', t.idx, 'slug', t.slug) order by t.idx) into v_chapters
    from (select idx, slug from public.chapters where story_id = s.id and content is null and attempts < 3
          order by attempts, idx limit p_batch) t;
    if v_chapters is not null then
      return json_build_object('story_id', s.id, 'slug', s.slug, 'chapters', v_chapters);
    end if;
    update public.stories set crawl_state = 'done' where id = s.id;
  end loop;
end $$;

-- Lưu một trang danh sách. Chương đã có thì bỏ qua, chương mới nối tiếp vào cuối.
create or replace function public.srv_save_page(p_story bigint, p_page int, p_last int, p_chapters json) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.stories where id = p_story for update;
  insert into public.chapters (story_id, idx, slug, title)
  select p_story, (select coalesce(max(idx), 0) from public.chapters where story_id = p_story)
         + row_number() over (order by x.ord), x.slug, x.title
  from (select e.value ->> 'slug' as slug, e.value ->> 'title' as title, e.ord
        from json_array_elements(p_chapters) with ordinality as e(value, ord)) x
  where not exists (select 1 from public.chapters c where c.story_id = p_story and c.slug = x.slug);
  -- Giữ next_page ở trang cuối để lần sau kiểm tra chương mới từ đó.
  update public.stories set next_page = least(p_page + 1, p_last), crawl_error = null,
    crawl_state = case when p_page >= p_last then 'crawling' else 'listing' end
  where id = p_story;
end $$;

create or replace function public.srv_save_chapter(p_story bigint, p_idx int, p_content text, p_error text) returns void
language sql security definer set search_path = '' as $$
  update public.chapters set content = coalesce(p_content, content), error = p_error,
    attempts = case when p_content is null then attempts + 1 else attempts end
  where story_id = p_story and idx = p_idx;
$$;

create or replace function public.srv_story_error(p_story bigint, p_error text) returns void
language sql security definer set search_path = '' as $$
  update public.stories set crawl_state = 'error', crawl_error = p_error where id = p_story;
$$;

create or replace function public.srv_chapter_slug(p_user uuid, p_story bigint, p_idx int) returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('story', s.slug, 'chapter', c.slug, 'done', c.content is not null)
  from public.library l join public.stories s on s.id = l.story_id
  join public.chapters c on c.story_id = s.id and c.idx = p_idx
  where l.user_id = p_user and l.story_id = p_story;
$$;

-- Mỗi phút gọi Edge Function một lần nếu còn truyện đang kéo dở.
create or replace function public.crawl_tick() returns void
language plpgsql security definer set search_path = '' as $$
declare c public.app_config;
begin
  select * into c from public.app_config where id = 1;
  if c.function_url is null or c.crawl_lease > now()
     or not exists (select 1 from public.stories where crawl_state in ('listing', 'crawling')) then return; end if;
  perform net.http_post(url := c.function_url, body := '{"action":"tick"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || coalesce(c.function_key, ''), 'x-cron-secret', c.cron_secret),
    timeout_milliseconds := 5000);
end $$;

-- ---------------------------------------------------------------- Phân quyền gọi hàm

revoke all on all tables in schema public from anon, authenticated;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname as name from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and p.proname in ('my_profile', 'save_prefs', 'save_name', 'my_library', 'story_chapters', 'read_chapter',
               'save_progress', 'remove_story', 'retry_failed', 'crawl_tick', 'drop_orphan_story',
               'srv_config', 'srv_set_invite', 'srv_add_profile', 'srv_member', 'srv_users', 'srv_add_story',
               'srv_lease', 'srv_unlease', 'srv_next_job', 'srv_save_page', 'srv_save_chapter',
               'srv_story_error', 'srv_chapter_slug')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.name like 'srv\_%' then
      execute format('grant execute on function %s to service_role', f.sig);
    elsif f.name not in ('crawl_tick', 'drop_orphan_story') then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end $$;

select cron.schedule('keo-truyen', '* * * * *', 'select public.crawl_tick()');

-- Mã mời để đăng ký tài khoản (người đăng ký đầu tiên là quản trị):
select invite_code as "MÃ MỜI" from public.app_config;
