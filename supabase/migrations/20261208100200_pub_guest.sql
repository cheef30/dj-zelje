-- Javno stanje nastupa (isti oblik kao publicState u js/logic.js), slanje preko Realtime
-- Broadcast-a i RPC funkcije za goste i TV. Gost NIKAD ne piše direktno u tabele.

-- ---------------------------------------------------------------------------
-- Pomoćne
-- ---------------------------------------------------------------------------
create function private.ms(t timestamptz) returns bigint
language sql immutable parallel safe set search_path = '' as $$
  select (extract(epoch from t) * 1000)::bigint;
$$;

-- „23 min” (zaokruženo naviše, najmanje 1 min) — formatWait iz logic.js.
create function private.fmt_wait(p_ms bigint) returns text
language sql immutable parallel safe set search_path = '' as $$
  select greatest(1, ceil(p_ms / 60000.0))::bigint::text || ' min';
$$;

create function private.item_id(p text) returns bigint
language sql immutable parallel safe set search_path = '' as $$
  select case when p ~ '^q[0-9]{1,15}$' then substr(p, 2)::bigint end;
$$;

create function private.tbl(p integer) returns smallint
language sql immutable parallel safe set search_path = '' as $$
  select case when p between 1 and 50 then p::smallint end;
$$;

create function private.ded_text(p_id text, p_tbl smallint) returns text
language sql immutable parallel safe set search_path = '' as $$
  select case p_id
    when 'sto' then case when p_tbl is not null then 'Za sto ' || p_tbl || ' 🍻' else '' end
    when 'slavljenik' then 'Za slavljenika 🎂'
    when 'sank' then 'Za ekipu sa šanka 🔥'
    when 'najlepsa' then 'Za najlepšu u lokalu 😍'
    else '' end;
$$;

create function private.ded_allowed(p_id text, p_tbl smallint) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select case p_id
    when 'sto' then p_tbl is not null
    when 'slavljenik' then true
    when 'sank' then true
    when 'najlepsa' then true
    when 'none' then true
    else false end;
$$;

-- Ograničenje brzine po gostu (10 zahteva u 10 s), kao MSG_RATE u logic.js.
create table private.guest_rate (
  guest_id uuid primary key,
  window_start timestamptz not null,
  n integer not null
);
alter table private.guest_rate enable row level security;

create function private.rate_ok(p_guest uuid) returns boolean
language plpgsql set search_path = '' as $$
declare r private.guest_rate;
begin
  insert into private.guest_rate as g (guest_id, window_start, n) values (p_guest, clock_timestamp(), 1)
  on conflict (guest_id) do update set
    window_start = case when g.window_start < clock_timestamp() - interval '10 seconds' then clock_timestamp() else g.window_start end,
    n = case when g.window_start < clock_timestamp() - interval '10 seconds' then 1 else g.n + 1 end
  returning * into r;
  return r.n <= 10;
end $$;

create function private.log_event(p_org uuid, p_session uuid, p_actor uuid, p_kind text, p_reason text, p_data jsonb)
returns void language sql set search_path = '' as $$
  insert into public.events (org_id, session_id, actor, kind, reason, data)
  values (p_org, p_session, p_actor, p_kind, p_reason, p_data);
$$;

-- ---------------------------------------------------------------------------
-- Javno stanje
-- ---------------------------------------------------------------------------
create function private.queue_sorted(p_session uuid)
returns table (id bigint, artist text, title text, cover text, dz_id bigint, v bigint, boost_at timestamptz,
               ded_text text, ded_status text, created_at timestamptz)
language sql stable set search_path = '' as $$
  select r.id, r.artist, r.title, r.cover, r.dz_id,
         (select count(*) from public.votes v where v.request_id = r.id) as v,
         r.boost_at, r.ded_text, r.ded_status, r.created_at
  from public.requests r
  where r.session_id = p_session and r.status = 'queued'
  order by (r.boost_at is null), r.boost_at, v desc, r.created_at, r.id;
$$;

-- Bodovi stolova: predlagač +2 za svoj sto, svaki drugi glasač +1 za svoj sto (samo puštene pesme).
create function private.table_points(p_session uuid)
returns table (tbl smallint, pts bigint)
language sql stable set search_path = '' as $$
  select x.tbl, sum(x.pts)::bigint
  from (
    select r.tbl, 2 as pts from public.requests r
      where r.session_id = p_session and r.status = 'played' and r.tbl is not null
    union all
    select v.tbl, 1 from public.requests r join public.votes v on v.request_id = r.id
      where r.session_id = p_session and r.status = 'played' and v.guest_id <> r.guest_id and v.tbl is not null
  ) x
  group by x.tbl
  having sum(x.pts) > 0
  order by sum(x.pts) desc, x.tbl asc;
$$;

create function private.build_pub(p_session uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  s public.sessions;
  o public.organizations;
  loc_name text;
  loc_slug text;
  dj_name text;
  np jsonb;
  q jsonb;
  la jsonb;
  tb jsonb;
  ded jsonb;
  n integer;
begin
  select * into s from public.sessions where id = p_session;
  if not found then
    return null;
  end if;
  select * into o from public.organizations where id = s.org_id;
  select l.name, l.slug into loc_name, loc_slug from public.locations l where l.id = s.location_id;
  select d.display_name into dj_name from public.dj_profiles d where d.user_id = s.dj_user_id;

  select jsonb_strip_nulls(jsonb_build_object('i', 'q' || r.id, 'a', r.artist, 't', r.title, 'c', r.cover))
    into np from public.requests r where r.id = s.now_playing_id;

  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'i', 'q' || x.id, 'a', x.artist, 't', x.title, 'v', x.v, 'c', x.cover, 'z', x.dz_id,
           'b', case when x.boost_at is not null then 1 end,
           'd', case when x.ded_status = 'approved' then x.ded_text end))), '[]'::jsonb),
         count(*)
    into q, n
    from private.queue_sorted(p_session) x;

  select jsonb_build_object('i', 'q' || r.id, 'a', r.artist, 't', r.title) into la
    from public.requests r where r.session_id = p_session and r.status = 'queued'
    order by r.created_at desc, r.id desc limit 1;

  select coalesce(jsonb_agg(jsonb_build_array(t.tbl, t.pts)), '[]'::jsonb) into tb
    from (select * from private.table_points(p_session) limit 10) t;

  select coalesce(jsonb_agg(d.j order by d.ded_at), '[]'::jsonb) into ded
    from (
      select r.ded_at, jsonb_build_object(
        'id', 'd' || r.id,
        'h', case when r.boost_tbl is not null then 'Sto ' || r.boost_tbl else 'Neko' end || ' je bacio Super Boost!',
        'x', r.ded_text, 'a', r.artist, 't', r.title, 'at', private.ms(r.ded_at)) as j
      from public.requests r
      where r.session_id = p_session and r.ded_status = 'approved' and r.ded_at is not null
      order by r.ded_at desc limit 5
    ) d;

  return jsonb_strip_nulls(jsonb_build_object(
    'name', s.title,
    'on', case when s.status = 'live' then 1 else 0 end,
    'p', case when s.paused then 1 else 0 end,
    'np', np,
    'q', q,
    'n', n,
    'la', la,
    'tb', tb,
    'ded', ded,
    'lim', jsonb_build_object('h', s.max_per_hour, 'cd', s.cooldown_min, 'max', 40),
    'org', jsonb_build_object('slug', o.slug, 'name', o.name),
    'loc', loc_name,
    'ls', loc_slug,
    'dj', dj_name,
    'now', private.ms(clock_timestamp())
  ));
end $$;

-- Najmanji razmak između dve poruke stanja jednog nastupa. Raste sa ukupnim brojem slušalaca,
-- da bi ceo projekat ostao ispod ~80 poruka u sekundi (besplatni plan: 100/s).
create function private.pub_interval() returns interval
language sql stable set search_path = '' as $$
  select make_interval(secs => greatest(1000, count(*) * 12) / 1000.0)
  from public.guest_presence p join public.sessions s on s.id = p.session_id
  where s.status = 'live' and p.last_seen > now() - interval '5 minutes';
$$;

-- Pošalji stanje odmah, ili ga označi za slanje (cron ga šalje čim istekne razmak).
create function private.publish(p_session uuid, p_force boolean default false) returns void
language plpgsql set search_path = '' as $$
declare
  s public.sessions;
  p jsonb;
  nseq bigint;
begin
  select * into s from public.sessions where id = p_session for update;
  if not found then
    return;
  end if;
  if not p_force and s.pub_at is not null and s.pub_at > clock_timestamp() - private.pub_interval() then
    if not s.pub_dirty then
      update public.sessions set pub_dirty = true where id = p_session;
    end if;
    return;
  end if;
  p := private.build_pub(p_session);
  nseq := greatest(s.seq + 1, private.ms(clock_timestamp()));
  update public.sessions set pub = p, seq = nseq, pub_at = clock_timestamp(), pub_dirty = false
    where id = p_session;
  perform realtime.send(jsonb_build_object('seq', nseq, 's', p), 'state', 's:' || p_session::text, true);
end $$;

create function private.flush_dirty() returns void
language plpgsql set search_path = '' as $$
declare sid uuid;
begin
  for sid in select id from public.sessions where pub_dirty loop
    perform private.publish(sid, false);
  end loop;
end $$;

-- Javi stranici organizacije (stalni QR) da se lista nastupa promenila.
create function private.notify_org(p_org uuid) returns void
language sql set search_path = '' as $$
  select realtime.send(jsonb_build_object('at', private.ms(clock_timestamp())), 'sessions', 'o:' || p_org::text, true);
$$;

-- Aktivnost (za automatski kraj) + slanje stanja.
create function private.touch(p_session uuid) returns void
language plpgsql set search_path = '' as $$
begin
  update public.sessions set last_activity_at = now() where id = p_session;
  perform private.publish(p_session, false);
end $$;

-- ---------------------------------------------------------------------------
-- Lično stanje gosta (personalState iz logic.js)
-- ---------------------------------------------------------------------------
create function private.proposal_wait(s public.sessions, p_guest uuid) returns bigint
language sql stable set search_path = '' as $$
  select coalesce((
    select greatest(1, private.ms(t.created_at + interval '1 hour') - private.ms(clock_timestamp()))
    from (
      select r.created_at from public.requests r
      where r.session_id = s.id and r.guest_id = p_guest and not r.via_boost
        and r.created_at > clock_timestamp() - interval '1 hour'
      order by r.created_at desc
      offset s.max_per_hour - 1 limit 1
    ) t), 0);
$$;

create function private.boost_block_wait(p_guest uuid) returns bigint
language sql stable set search_path = '' as $$
  select coalesce((
    select greatest(1, private.ms(t.at + interval '10 minutes') - private.ms(clock_timestamp()))
    from (
      select a.at from public.coupon_attempts a
      where a.guest_id = p_guest and not a.ok and a.at > clock_timestamp() - interval '10 minutes'
      order by a.at desc offset 4 limit 1
    ) t), 0);
$$;

create function private.me(p_session uuid, p_guest uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  s public.sessions;
  used integer;
begin
  select * into s from public.sessions where id = p_session;
  select count(*) into used from public.requests r
    where r.session_id = p_session and r.guest_id = p_guest and not r.via_boost
      and r.created_at > clock_timestamp() - interval '1 hour';
  return jsonb_build_object(
    'votes', coalesce((select jsonb_agg('q' || r.id order by r.id) from public.requests r
                       join public.votes v on v.request_id = r.id and v.guest_id = p_guest
                       where r.session_id = p_session and r.status = 'queued'), '[]'::jsonb),
    'mine', coalesce((select jsonb_agg('q' || r.id order by r.id) from public.requests r
                      where r.session_id = p_session and r.status = 'queued' and r.guest_id = p_guest), '[]'::jsonb),
    'left', greatest(0, s.max_per_hour - used),
    'wait', private.proposal_wait(s, p_guest),
    'bb', private.boost_block_wait(p_guest));
end $$;

-- ---------------------------------------------------------------------------
-- Zajednički početak svake akcije gosta: prijava, nastup uživo, brzina. Zaključava nastup
-- (sve promene jednog nastupa idu redom, kao kod jednog sudije).
-- ---------------------------------------------------------------------------
-- Vraća null ako sme dalje, inače odgovor sa greškom.
create function private.guest_begin(p_session uuid) returns jsonb
language plpgsql set search_path = '' as $$
declare
  s public.sessions;
  org_status text;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'msg', 'Neispravan zahtev.');
  end if;
  select * into s from public.sessions where id = p_session for update;
  if not found then
    return jsonb_build_object('ok', false, 'msg', 'DJ trenutno ne nastupa.', 'ended', true);
  end if;
  select o.status into org_status from public.organizations o where o.id = s.org_id;
  if s.status <> 'live' or org_status <> 'active' then
    return jsonb_build_object('ok', false, 'msg', 'DJ trenutno ne nastupa.', 'ended', true);
  end if;
  if not private.rate_ok(auth.uid()) then
    return jsonb_build_object('ok', false, 'msg', 'Previše zahteva. Sačekaj par sekundi.');
  end if;
  return null;
end $$;

-- Provera pesme od gosta (validateSong iz logic.js). Vraća null ako nije ispravna.
create function private.valid_song(p jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  a text;
  t text;
  k text;
  out_song jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    return null;
  end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('id', 'artist', 'title', 'cover') then
      return null;
    end if;
  end loop;
  if jsonb_typeof(p -> 'artist') <> 'string' or jsonb_typeof(p -> 'title') <> 'string' then
    return null;
  end if;
  a := private.clean_text(p ->> 'artist');
  t := private.clean_text(p ->> 'title');
  if a is null or t is null then
    return null;
  end if;
  out_song := jsonb_build_object('artist', a, 'title', t);
  if p ? 'id' then
    if jsonb_typeof(p -> 'id') <> 'number' or (p ->> 'id') !~ '^[0-9]{1,14}$'
       or (p ->> 'id')::numeric <= 0 or (p ->> 'id')::numeric > 10000000000000 then
      return null;
    end if;
    out_song := out_song || jsonb_build_object('id', (p ->> 'id')::bigint);
  end if;
  if p ? 'cover' then
    if jsonb_typeof(p -> 'cover') <> 'string' or (p ->> 'cover') !~ '^[0-9a-f]{32}$' then
      return null;
    end if;
    out_song := out_song || jsonb_build_object('cover', p ->> 'cover');
  end if;
  return out_song;
end $$;

-- Predlog (proposeSong iz logic.js). Vraća { ok, msg, item?, waitMs?, reason? }; NE šalje stanje.
create function private.propose(s public.sessions, p_guest uuid, p_tbl smallint, p_song jsonb, p_via_boost boolean)
returns jsonb
language plpgsql set search_path = '' as $$
declare
  k text[];
  existing bigint;
  cd bigint;
  wait bigint;
  new_id bigint;
  dz bigint := (p_song ->> 'id')::bigint;
begin
  k := private.song_keys(dz, p_song ->> 'artist', p_song ->> 'title');
  select r.id into existing from public.requests r
    where r.session_id = s.id and r.status = 'queued' and r.keys && k
    order by r.id limit 1;
  if existing is not null then
    if p_via_boost then
      return jsonb_build_object('ok', true, 'item', existing, 'changed', false);
    end if;
    if exists (select 1 from public.votes v where v.request_id = existing and v.guest_id = p_guest) then
      return jsonb_build_object('ok', true, 'msg', 'Pesma je već na listi i već imaš glas za nju.', 'item', existing, 'changed', false);
    end if;
    insert into public.votes (request_id, guest_id, tbl) values (existing, p_guest, p_tbl);
    return jsonb_build_object('ok', true, 'msg', 'Pesma je već na listi, dodat je tvoj glas.', 'item', existing, 'changed', true, 'reason', 'vote');
  end if;
  if s.paused then
    return jsonb_build_object('ok', false, 'msg', 'DJ je trenutno pauzirao predloge. Glasanje i dalje radi.', 'reason', 'paused');
  end if;
  if exists (select 1 from public.bans b
             where (b.session_id = s.id or (b.session_id is null and b.org_id = s.org_id))
               and ((b.type = 'artist' and b.norm <> '' and b.norm = private.norm_song(p_song ->> 'artist'))
                    or (b.type = 'song' and b.keys && k))) then
    return jsonb_build_object('ok', false, 'msg', 'DJ je isključio ovu pesmu.', 'reason', 'banned');
  end if;
  if exists (select 1 from public.requests r where r.session_id = s.id and r.status = 'rejected' and r.keys && k) then
    return jsonb_build_object('ok', false, 'msg', 'DJ je već odbio ovu pesmu večeras.', 'reason', 'rejected');
  end if;
  select max(private.ms(r.played_at + make_interval(mins => s.cooldown_min)) - private.ms(clock_timestamp()))
    into cd from public.requests r
    where r.session_id = s.id and r.status = 'played' and r.keys && k
      and r.played_at + make_interval(mins => s.cooldown_min) > clock_timestamp();
  if cd is not null and cd > 0 then
    return jsonb_build_object('ok', false, 'msg', 'Ova pesma je skoro puštena. Može ponovo za ' || private.fmt_wait(cd) || '.',
                              'waitMs', cd, 'reason', 'cooldown');
  end if;
  if private.profane(p_song ->> 'artist') or private.profane(p_song ->> 'title') then
    return jsonb_build_object('ok', false, 'msg', 'Unos sadrži nedozvoljene reči.', 'reason', 'profanity');
  end if;
  if (select count(*) from public.requests r where r.session_id = s.id and r.status = 'queued') >= 40 then
    return jsonb_build_object('ok', false, 'msg', 'Lista je puna. Glasaj za pesme koje su već na njoj.', 'reason', 'full');
  end if;
  if not p_via_boost then
    wait := private.proposal_wait(s, p_guest);
    if wait > 0 then
      return jsonb_build_object('ok', false,
        'msg', 'Iskoristio si predloge za ovaj sat. Sledeći predlog za ' || private.fmt_wait(wait) || '.',
        'waitMs', wait, 'reason', 'limit');
    end if;
  end if;
  insert into public.requests (session_id, keys, dz_id, artist, title, cover, guest_id, tbl, via_boost)
    values (s.id, k, dz, p_song ->> 'artist', p_song ->> 'title', p_song ->> 'cover', p_guest, p_tbl, p_via_boost)
    returning id into new_id;
  insert into public.votes (request_id, guest_id, tbl) values (new_id, p_guest, p_tbl);
  return jsonb_build_object('ok', true, 'msg', 'Predlog je poslat DJ-u.', 'item', new_id, 'changed', true, 'reason', 'new');
end $$;

-- ---------------------------------------------------------------------------
-- RPC: gost i TV
-- ---------------------------------------------------------------------------

-- Javno stanje za prvo učitavanje (posle toga stiže preko kanala s:<id>).
create function public.session_pub(p_session uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when auth.uid() is null then null else (
    select jsonb_build_object('status', s.status, 'seq', s.seq,
                              'pub', coalesce(s.pub, private.build_pub(s.id)),
                              'org', o.slug, 'orgStatus', o.status)
    from public.sessions s join public.organizations o on o.id = s.org_id
    where s.id = p_session) end;
$$;

-- Pozdrav (na ulasku i na svaka 2 minuta): broji goste, vraća lično stanje.
create function public.guest_hello(p_session uuid, p_role text default 'guest', p_table integer default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.sessions;
  org_status text;
  uid uuid := auth.uid();
begin
  if uid is null or p_role not in ('guest', 'tv') then
    return jsonb_build_object('ok', false, 'msg', 'Neispravan zahtev.');
  end if;
  select * into s from public.sessions where id = p_session;
  select o.status into org_status from public.organizations o where o.id = s.org_id;
  if not found or s.status <> 'live' or org_status <> 'active' then
    return jsonb_build_object('ok', false, 'msg', 'DJ trenutno ne nastupa.', 'ended', true);
  end if;
  if not private.rate_ok(uid) then
    return jsonb_build_object('ok', false, 'msg', 'Previše zahteva. Sačekaj par sekundi.');
  end if;
  insert into public.guest_presence as g (session_id, guest_id, role, tbl)
    values (p_session, uid, p_role, private.tbl(p_table))
  on conflict (session_id, guest_id) do update
    set last_seen = now(), role = excluded.role, tbl = excluded.tbl;
  if p_role = 'tv' then
    return jsonb_build_object('ok', true);
  end if;
  return jsonb_build_object('ok', true, 'me', private.me(p_session, uid));
end $$;

create function public.guest_propose(p_session uuid, p_song jsonb, p_table integer default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.sessions;
  err jsonb;
  song jsonb;
  res jsonb;
  uid uuid := auth.uid();
  t smallint := private.tbl(p_table);
begin
  err := private.guest_begin(p_session);
  if err is not null then
    return err;
  end if;
  select * into s from public.sessions where id = p_session;
  song := private.valid_song(p_song);
  if song is null then
    perform private.log_event(s.org_id, p_session, uid, 'propose_fail', 'bad_input', null);
    return jsonb_build_object('ok', false, 'msg', 'Neispravan zahtev.', 'me', private.me(p_session, uid));
  end if;
  res := private.propose(s, uid, t, song, false);
  if (res ->> 'ok')::boolean then
    perform private.log_event(s.org_id, p_session, uid,
      case when res ->> 'reason' = 'new' then 'propose' else 'vote' end, null,
      jsonb_build_object('item', res -> 'item', 'a', song ->> 'artist', 't', song ->> 'title', 'tbl', t));
  else
    perform private.log_event(s.org_id, p_session, uid, 'propose_fail', res ->> 'reason',
      jsonb_build_object('a', song ->> 'artist', 't', song ->> 'title'));
  end if;
  if coalesce((res ->> 'changed')::boolean, false) then
    perform private.touch(p_session);
  end if;
  return jsonb_build_object('ok', res -> 'ok', 'msg', res -> 'msg', 'waitMs', res -> 'waitMs',
                            'me', private.me(p_session, uid));
end $$;

create function public.guest_vote(p_session uuid, p_item text, p_on boolean, p_table integer default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  err jsonb;
  org uuid;
  rid bigint := private.item_id(p_item);
  uid uuid := auth.uid();
  n integer;
begin
  err := private.guest_begin(p_session);
  if err is not null then
    return err;
  end if;
  select s.org_id into org from public.sessions s where s.id = p_session;
  if rid is null or p_on is null then
    return jsonb_build_object('ok', false, 'msg', 'Neispravan zahtev.');
  end if;
  if not exists (select 1 from public.requests r where r.id = rid and r.session_id = p_session and r.status = 'queued') then
    return jsonb_build_object('ok', false, 'msg', 'Ova pesma više nije na listi.', 'me', private.me(p_session, uid));
  end if;
  if p_on then
    insert into public.votes (request_id, guest_id, tbl) values (rid, uid, private.tbl(p_table))
      on conflict do nothing;
  else
    delete from public.votes v where v.request_id = rid and v.guest_id = uid;
  end if;
  get diagnostics n = row_count;
  if n > 0 then
    perform private.log_event(org, p_session, uid, case when p_on then 'vote' else 'unvote' end, null,
                              jsonb_build_object('item', rid));
    perform private.touch(p_session);
  end if;
  return jsonb_build_object('ok', true, 'msg', case when p_on then 'Glas je zabeležen.' else 'Glas je povučen.' end,
                            'me', private.me(p_session, uid));
end $$;

-- ---------------------------------------------------------------------------
-- Prava
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function public.session_pub(uuid) to authenticated;
grant execute on function public.guest_hello(uuid, text, integer) to authenticated;
grant execute on function public.guest_propose(uuid, jsonb, integer) to authenticated;
grant execute on function public.guest_vote(uuid, text, boolean, integer) to authenticated;
