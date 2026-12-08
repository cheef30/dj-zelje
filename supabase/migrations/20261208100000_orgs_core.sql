-- DJ Želje: organizacije, lokacije, DJ-evi, nastupi, predlozi, glasovi, kuponi, događaji, audit.
-- Server je sudija: klijenti NIŠTA ne upisuju direktno u tabele, sve ide kroz RPC funkcije.
-- RLS je uključen na svakoj tabeli. Gosti (anonimni) ne vide nijednu tabelu direktno.

-- ---------------------------------------------------------------------------
-- 0. Stara šema (DJ panel kao sudija, sanduče poruka). Tabele su prazne.
-- ---------------------------------------------------------------------------
select cron.unschedule(jobname) from cron.job where jobname in ('djz-cleanup', 'djz-demo-cleanup');
drop policy if exists "djz: listen" on realtime.messages;
drop policy if exists "djz: dj presence" on realtime.messages;
do $$ begin
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'requests') then
    alter publication supabase_realtime drop table public.requests;
  end if;
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sessions') then
    alter publication supabase_realtime drop table public.sessions;
  end if;
end $$;
drop table if exists public.requests cascade;
drop table if exists public.sessions cascade;
drop function if exists public.sessions_touch() cascade;
drop function if exists public.requests_guard() cascade;
drop function if exists public.requests_answer_only() cascade;
drop function if exists public.is_session_owner(text) cascade;
drop function if exists public.is_session_active(text) cascade;

-- Interne funkcije (nisu izložene preko API-ja).
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Tabele
-- ---------------------------------------------------------------------------
create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) between 2 and 40),
  name text not null check (length(btrim(name)) between 1 and 80),
  code_prefix text not null check (code_prefix ~ '^[A-Z]{2,4}$'),
  coupon_seq integer not null default 0,
  status text not null default 'active' check (status in ('active', 'paused', 'archived')),
  created_at timestamptz not null default now()
);

create table public.org_slug_redirects (
  old_slug text primary key,
  org_id uuid not null references public.organizations (id),
  created_at timestamptz not null default now()
);

create table public.org_themes (
  org_id uuid primary key references public.organizations (id),
  theme jsonb not null default '{}'::jsonb check (jsonb_typeof(theme) = 'object' and pg_column_size(theme) < 16384),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

create table public.locations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) between 2 and 40),
  name text not null check (length(btrim(name)) between 1 and 80),
  address text check (address is null or length(address) <= 160),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, slug)
);

create table public.dj_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (length(btrim(display_name)) between 1 and 60),
  status text not null default 'active' check (status in ('active', 'blocked')),
  created_at timestamptz not null default now()
);

create table public.org_members (
  org_id uuid not null references public.organizations (id),
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'dj' check (role in ('dj', 'org_admin')),
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

-- Uloga se dodeljuje ISKLJUČIVO SQL-om u bazi. Nema nijednu politiku ni grant.
create table public.super_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id),
  location_id uuid references public.locations (id),
  dj_user_id uuid not null references auth.users (id),
  title text not null check (length(btrim(title)) between 1 and 80),
  status text not null default 'live' check (status in ('scheduled', 'live', 'ended')),
  scheduled_at timestamptz,
  started_at timestamptz,
  ended_at timestamptz,
  end_reason text check (end_reason in ('dj', 'auto', 'admin')),
  last_activity_at timestamptz not null default now(),
  max_per_hour integer not null default 2 check (max_per_hour between 1 and 10),
  cooldown_min integer not null default 60 check (cooldown_min between 30 and 120),
  paused boolean not null default false,
  auto_end_hours numeric(4, 2) not null default 3 check (auto_end_hours > 0 and auto_end_hours <= 24),
  now_playing_id bigint,
  seq bigint not null default 0,
  pub jsonb,
  pub_at timestamptz,
  pub_dirty boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.requests (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.sessions (id) on delete cascade,
  keys text[] not null check (cardinality(keys) between 1 and 2),
  dz_id bigint check (dz_id is null or dz_id between 1 and 10000000000000),
  artist text not null check (length(artist) between 1 and 100),
  title text not null check (length(title) between 1 and 100),
  cover text check (cover is null or cover ~ '^[0-9a-f]{32}$'),
  guest_id uuid not null,
  tbl smallint check (tbl is null or tbl between 1 and 50),
  via_boost boolean not null default false,
  status text not null default 'queued' check (status in ('queued', 'played', 'rejected', 'removed')),
  boost_at timestamptz,
  boost_tbl smallint check (boost_tbl is null or boost_tbl between 1 and 50),
  ded_id text,
  ded_text text check (ded_text is null or length(ded_text) <= 120),
  ded_status text check (ded_status in ('pending', 'approved', 'rejected')),
  ded_at timestamptz,
  prev_np_id bigint,
  created_at timestamptz not null default clock_timestamp(),
  played_at timestamptz,
  rejected_at timestamptz
);
alter table public.sessions
  add constraint sessions_now_playing_fk foreign key (now_playing_id) references public.requests (id) on delete set null;

create table public.votes (
  request_id bigint not null references public.requests (id) on delete cascade,
  guest_id uuid not null,
  tbl smallint check (tbl is null or tbl between 1 and 50),
  created_at timestamptz not null default clock_timestamp(),
  primary key (request_id, guest_id)
);

create table public.bans (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations (id),
  session_id uuid references public.sessions (id) on delete cascade,
  type text not null check (type in ('artist', 'song')),
  label text not null check (length(label) <= 210),
  norm text,
  keys text[],
  created_by uuid,
  created_at timestamptz not null default now()
);

create table public.guest_presence (
  session_id uuid not null references public.sessions (id) on delete cascade,
  guest_id uuid not null,
  role text not null default 'guest' check (role in ('guest', 'tv')),
  tbl smallint check (tbl is null or tbl between 1 and 50),
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  primary key (session_id, guest_id)
);

create table public.coupon_batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id),
  name text not null check (length(btrim(name)) between 1 and 80),
  size integer not null check (size between 1 and 500),
  expires_at timestamptz,
  status text not null default 'active' check (status in ('active', 'void')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.coupons (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.coupon_batches (id),
  org_id uuid not null references public.organizations (id),
  serial text not null unique,
  code_hash bytea not null unique,
  status text not null default 'unused' check (status in ('unused', 'sold', 'redeemed', 'void')),
  sold_at timestamptz,
  redeemed_at timestamptz,
  redeemed_session_id uuid references public.sessions (id),
  redeemed_request_id bigint references public.requests (id) on delete set null,
  redeemed_guest_id uuid,
  created_at timestamptz not null default now()
);

create table public.coupon_attempts (
  id bigint generated always as identity primary key,
  guest_id uuid not null,
  org_id uuid,
  session_id uuid,
  ok boolean not null,
  at timestamptz not null default now()
);

create table public.events (
  id bigint generated always as identity primary key,
  org_id uuid,
  session_id uuid,
  actor uuid,
  kind text not null,
  reason text,
  data jsonb,
  at timestamptz not null default clock_timestamp()
);

create table public.admin_audit_log (
  id bigint generated always as identity primary key,
  actor uuid not null,
  action text not null,
  target_type text not null,
  target_id text,
  before jsonb,
  after jsonb,
  at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 2. Indeksi
-- ---------------------------------------------------------------------------
create unique index sessions_one_live_per_dj on public.sessions (dj_user_id) where status = 'live';
create index sessions_org_status on public.sessions (org_id, status);
create index sessions_location_status on public.sessions (location_id, status);
create index sessions_started on public.sessions (started_at desc);
create index sessions_dirty on public.sessions (id) where pub_dirty;
create index requests_session_status on public.requests (session_id, status);
create index requests_session_guest on public.requests (session_id, guest_id, created_at);
create index requests_played on public.requests (session_id, played_at desc) where status = 'played';
create index votes_guest on public.votes (guest_id);
create index bans_org on public.bans (org_id);
create index bans_session on public.bans (session_id);
create index presence_seen on public.guest_presence (session_id, last_seen);
create index coupons_org_status on public.coupons (org_id, status);
create index coupons_batch on public.coupons (batch_id);
create index coupon_attempts_guest on public.coupon_attempts (guest_id, at);
create index coupon_attempts_org on public.coupon_attempts (org_id, at);
create index events_session on public.events (session_id, at);
create index events_org on public.events (org_id, at);
create index events_actor on public.events (actor, at);
create index audit_at on public.admin_audit_log (at desc);
create index org_members_user on public.org_members (user_id);
create index locations_org on public.locations (org_id);

-- ---------------------------------------------------------------------------
-- 3. Okidači: stalni slug, nepromenljiva polja
-- ---------------------------------------------------------------------------
create function private.slug_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.slug is distinct from old.slug then
    raise exception 'slug se ne menja posle kreiranja' using errcode = 'P0001';
  end if;
  -- Ugnježdeno: organizations nema org_id, a PL/pgSQL ne skraćuje „and”.
  if tg_table_name = 'locations' then
    if new.org_id is distinct from old.org_id then
      raise exception 'lokacija ne menja organizaciju' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
create trigger organizations_slug before update on public.organizations
  for each row execute function private.slug_immutable();
create trigger locations_slug before update on public.locations
  for each row execute function private.slug_immutable();

-- ---------------------------------------------------------------------------
-- 4. Pomoćne funkcije za RLS (izložene, ali vraćaju samo true/false za pozivaoca)
-- ---------------------------------------------------------------------------
create function public.is_super_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((auth.jwt() ->> 'is_anonymous')::boolean, true) = false
     and exists (select 1 from public.super_admins s where s.user_id = auth.uid());
$$;

create function public.is_org_member(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((auth.jwt() ->> 'is_anonymous')::boolean, true) = false
     and exists (select 1 from public.org_members m where m.org_id = p_org and m.user_id = auth.uid());
$$;

create function public.is_org_admin(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((auth.jwt() ->> 'is_anonymous')::boolean, true) = false
     and exists (select 1 from public.org_members m
                 where m.org_id = p_org and m.user_id = auth.uid() and m.role = 'org_admin');
$$;

-- ---------------------------------------------------------------------------
-- 5. RLS: uključen svuda. Pisanje NIKO direktno (nema insert/update/delete politika).
--    Čitanje: super admin sve; član organizacije podatke svoje organizacije.
-- ---------------------------------------------------------------------------
alter table public.organizations enable row level security;
alter table public.org_slug_redirects enable row level security;
alter table public.org_themes enable row level security;
alter table public.locations enable row level security;
alter table public.dj_profiles enable row level security;
alter table public.org_members enable row level security;
alter table public.super_admins enable row level security;
alter table public.sessions enable row level security;
alter table public.requests enable row level security;
alter table public.votes enable row level security;
alter table public.bans enable row level security;
alter table public.guest_presence enable row level security;
alter table public.coupon_batches enable row level security;
alter table public.coupons enable row level security;
alter table public.coupon_attempts enable row level security;
alter table public.events enable row level security;
alter table public.admin_audit_log enable row level security;

create policy "organizations: admin ili član" on public.organizations for select to authenticated
  using (public.is_super_admin() or public.is_org_member(id));
create policy "org_slug_redirects: admin" on public.org_slug_redirects for select to authenticated
  using (public.is_super_admin());
create policy "org_themes: admin ili član" on public.org_themes for select to authenticated
  using (public.is_super_admin() or public.is_org_member(org_id));
create policy "locations: admin ili član" on public.locations for select to authenticated
  using (public.is_super_admin() or public.is_org_member(org_id));
create policy "dj_profiles: admin ili sam" on public.dj_profiles for select to authenticated
  using (public.is_super_admin() or user_id = auth.uid());
create policy "org_members: admin, sam ili org admin" on public.org_members for select to authenticated
  using (public.is_super_admin() or user_id = auth.uid() or public.is_org_admin(org_id));
create policy "sessions: admin ili član" on public.sessions for select to authenticated
  using (public.is_super_admin() or public.is_org_member(org_id));
create policy "requests: admin ili član" on public.requests for select to authenticated
  using (public.is_super_admin() or exists (
    select 1 from public.sessions s where s.id = session_id and public.is_org_member(s.org_id)));
create policy "votes: admin" on public.votes for select to authenticated
  using (public.is_super_admin());
create policy "bans: admin ili član" on public.bans for select to authenticated
  using (public.is_super_admin() or public.is_org_member(org_id));
create policy "guest_presence: admin" on public.guest_presence for select to authenticated
  using (public.is_super_admin());
create policy "coupon_batches: admin ili org admin" on public.coupon_batches for select to authenticated
  using (public.is_super_admin() or public.is_org_admin(org_id));
create policy "coupons: admin ili org admin" on public.coupons for select to authenticated
  using (public.is_super_admin() or public.is_org_admin(org_id));
create policy "coupon_attempts: admin" on public.coupon_attempts for select to authenticated
  using (public.is_super_admin());
create policy "events: admin ili org admin" on public.events for select to authenticated
  using (public.is_super_admin() or (org_id is not null and public.is_org_admin(org_id)));
create policy "admin_audit_log: admin" on public.admin_audit_log for select to authenticated
  using (public.is_super_admin());
-- super_admins: namerno BEZ politike (niko ne čita ni ne piše sa klijenta).

-- ---------------------------------------------------------------------------
-- 6. Prava: anon (bez prijave) ne vidi ništa. authenticated samo SELECT (kroz RLS).
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
grant select on public.organizations, public.org_slug_redirects, public.org_themes, public.locations,
  public.dj_profiles, public.org_members, public.sessions, public.requests, public.votes, public.bans,
  public.guest_presence, public.coupon_batches, public.coupon_attempts, public.events,
  public.admin_audit_log to authenticated;
-- coupons: sve kolone OSIM code_hash.
grant select (id, batch_id, org_id, serial, status, sold_at, redeemed_at, redeemed_session_id,
  redeemed_request_id, created_at) on public.coupons to authenticated;

-- Buduće tabele i funkcije u public ne dobijaju automatski prava za anon/authenticated.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
-- PUBLIC dobija EXECUTE globalno (ne po šemi), pa se i opoziv radi globalno.
alter default privileges revoke execute on functions from public;
