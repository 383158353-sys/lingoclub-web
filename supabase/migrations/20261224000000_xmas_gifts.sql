-- 圣诞树贺卡（/xmas）：一人送一人的礼物。只由 /api/xmas-gift 用 service role 读写。
create table if not exists public.xmas_gifts (
  id text primary key check (id ~ '^[a-z0-9]{10}$'),
  data jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.xmas_gifts enable row level security;
revoke all on public.xmas_gifts from anon;
revoke all on public.xmas_gifts from authenticated;
grant select, insert on public.xmas_gifts to service_role;
