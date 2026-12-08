-- DJ Želje: nastupi i zahtevi gostiju.
--
-- Model:
--  * DJ panel (vlasnik nastupa) je jedini koji menja listu. Javno stanje upisuje u sessions.pub.
--  * Gost svaki zahtev (pozdrav, predlog, glas, boost) upisuje kao red u requests.
--    Identitet gosta je auth.uid() (anonimna prijava) i ne može da se lažira.
--  * DJ panel prima zahteve preko Realtime-a, proverava ih istom logikom kao ranije
--    i upisuje odgovor u requests.res. Gost odgovor prima preko Realtime-a.
--  * Prisustvo (presence) na kanalu „djz:<id>” sme da objavi samo vlasnik nastupa,
--    da bi gosti znali da je DJ panel otvoren.

-- ---------------------------------------------------------------------------
-- Tabele
-- ---------------------------------------------------------------------------

create table public.sessions (
  id text primary key
    check (id ~ '^djz-[a-z0-9]+(-[a-z0-9]+)*$' and length(id) <= 80),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null default '' check (length(name) <= 80),
  active boolean not null default false,
  pub jsonb check (pub is null or pg_column_size(pub) < 131072),
  seq bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.requests (
  id bigint generated always as identity primary key,
  session_id text not null references public.sessions (id) on delete cascade,
  guest uuid not null default auth.uid(),
  tbl smallint check (tbl between 1 and 50),
  body jsonb not null check (jsonb_typeof(body) = 'object' and pg_column_size(body) < 4096),
  res jsonb check (res is null or pg_column_size(res) < 16384),
  created_at timestamptz not null default now()
);

create index requests_session_created on public.requests (session_id, created_at);
create index requests_guest_created on public.requests (guest, created_at);
create index sessions_owner on public.sessions (owner);

-- ---------------------------------------------------------------------------
-- Zaštita na nivou baze (radi i ako neko zaobiđe aplikaciju)
-- ---------------------------------------------------------------------------

create function public.sessions_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.owner := old.owner;
  new.created_at := old.created_at;
  return new;
end;
$$;

create trigger sessions_touch before update on public.sessions
  for each row execute function public.sessions_touch();

-- Gost: najviše 20 zahteva u 10 sekundi; vreme i odgovor postavlja baza.
create function public.requests_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.requests r
      where r.guest = new.guest and r.created_at > now() - interval '10 seconds') >= 20 then
    raise exception 'previse zahteva' using errcode = 'P0001';
  end if;
  new.created_at := now();
  new.res := null;
  return new;
end;
$$;

create trigger requests_guard before insert on public.requests
  for each row execute function public.requests_guard();

-- DJ menja samo odgovor, ništa drugo u zahtevu.
create function public.requests_answer_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.session_id := old.session_id;
  new.guest := old.guest;
  new.tbl := old.tbl;
  new.body := old.body;
  new.created_at := old.created_at;
  return new;
end;
$$;

create trigger requests_answer_only before update on public.requests
  for each row execute function public.requests_answer_only();

-- ---------------------------------------------------------------------------
-- Pravila pristupa (RLS)
-- ---------------------------------------------------------------------------

alter table public.sessions enable row level security;
alter table public.requests enable row level security;

create function public.is_session_owner(sid text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.sessions s where s.id = sid and s.owner = (select auth.uid()));
$$;

create function public.is_session_active(sid text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.sessions s where s.id = sid and s.active);
$$;

-- Nastup je javan za svakoga ko ima link (ime i lista pesama se ionako vide na TV-u).
create policy "sessions: read" on public.sessions
  for select to authenticated using (true);
create policy "sessions: create own" on public.sessions
  for insert to authenticated with check (owner = (select auth.uid()));
create policy "sessions: update own" on public.sessions
  for update to authenticated
  using (owner = (select auth.uid()))
  with check (owner = (select auth.uid()));

create policy "requests: guest sends" on public.requests
  for insert to authenticated
  with check (guest = (select auth.uid()) and res is null and public.is_session_active(session_id));
create policy "requests: guest or dj reads" on public.requests
  for select to authenticated
  using (guest = (select auth.uid()) or public.is_session_owner(session_id));
create policy "requests: dj answers" on public.requests
  for update to authenticated
  using (public.is_session_owner(session_id))
  with check (public.is_session_owner(session_id));
create policy "requests: dj cleans up" on public.requests
  for delete to authenticated
  using (public.is_session_owner(session_id));

revoke all on public.sessions, public.requests from anon;
grant select, insert, update on public.sessions to authenticated;
grant select, insert, update, delete on public.requests to authenticated;
revoke execute on function public.is_session_owner(text), public.is_session_active(text) from anon, public;
grant execute on function public.is_session_owner(text), public.is_session_active(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Realtime
-- ---------------------------------------------------------------------------

alter publication supabase_realtime add table public.sessions, public.requests;

-- Privatni kanali „djz:<id>”: prijavljeni korisnici slušaju, samo vlasnik objavljuje prisustvo.
create policy "djz: listen" on realtime.messages
  for select to authenticated
  using (realtime.topic() like 'djz:%');

create policy "djz: dj presence" on realtime.messages
  for insert to authenticated
  with check (
    realtime.messages.extension = 'presence'
    and realtime.topic() like 'djz:%'
    and public.is_session_owner(substr(realtime.topic(), 5))
  );

-- ---------------------------------------------------------------------------
-- Čišćenje (svake noći u 6:00 UTC)
-- ---------------------------------------------------------------------------

create extension if not exists pg_cron;

select cron.schedule('djz-cleanup', '0 6 * * *', $$
  delete from public.requests where created_at < now() - interval '2 days';
  delete from auth.users u
    where u.is_anonymous
      and u.created_at < now() - interval '30 days'
      and not exists (select 1 from public.sessions s where s.owner = u.id);
$$);
