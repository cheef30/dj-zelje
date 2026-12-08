-- RPC funkcije za DJ panel. DJ se prijavljuje mejlom (nalog pravi super admin).
-- DJ vidi i menja samo nastupe organizacija čiji je član; menja samo svoje nastupe
-- (ili sve nastupe organizacije ako je org_admin; super admin sve).

create function private.non_anon() returns boolean
language sql stable set search_path = '' as $$
  select auth.uid() is not null and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, true) = false;
$$;

create function private.dj_active() returns boolean
language sql stable set search_path = '' as $$
  select private.non_anon() and exists (
    select 1 from public.dj_profiles d where d.user_id = auth.uid() and d.status = 'active');
$$;

-- Zaključa nastup i proveri da pozivalac sme da ga menja. Baca grešku ako ne sme.
create function private.dj_lock(p_session uuid) returns public.sessions
language plpgsql set search_path = '' as $$
declare s public.sessions;
begin
  select * into s from public.sessions where id = p_session for update;
  if not found then
    raise exception 'Nastup ne postoji.' using errcode = 'P0001';
  end if;
  if not (public.is_super_admin()
          or (private.dj_active() and (s.dj_user_id = auth.uid() or public.is_org_admin(s.org_id)))) then
    raise exception 'Nemaš pristup ovom nastupu.' using errcode = '42501';
  end if;
  return s;
end $$;

-- Stanje za DJ panel, u istom obliku kao stanje u js/logic.js (ui-dj.js ga prikazuje bez izmena).
create function private.dj_state(p_session uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  s public.sessions;
  o public.organizations;
  l public.locations;
  q jsonb;
  np jsonb;
  hist jsonb;
  bans jsonb;
  tables jsonb;
  props integer;
  boosts integer;
  guests_total integer;
  ppl_guests integer;
  ppl_tv integer;
begin
  select * into s from public.sessions where id = p_session;
  select * into o from public.organizations where id = s.org_id;
  select * into l from public.locations where id = s.location_id;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', 'q' || r.id, 'keys', to_jsonb(r.keys), 'dz', coalesce(r.dz_id, 0),
      'artist', r.artist, 'title', r.title, 'cover', coalesce(r.cover, ''),
      'at', private.ms(r.created_at), 'byTable', coalesce(r.tbl, 0),
      'voters', (select coalesce(jsonb_object_agg(x.n::text, coalesce(x.tbl, 0)), '{}'::jsonb)
                 from (select row_number() over (order by v.created_at) as n, v.tbl
                       from public.votes v where v.request_id = r.id) x),
      'boostAt', coalesce(private.ms(r.boost_at), 0), 'boostTable', coalesce(r.boost_tbl, 0),
      'ded', case when r.ded_status is not null then jsonb_build_object(
               'id', 'd' || r.id, 'text', r.ded_text, 'table', coalesce(r.boost_tbl, 0),
               'status', r.ded_status, 'at', private.ms(r.boost_at)) end)
      order by r.id), '[]'::jsonb)
    into q from public.requests r where r.session_id = p_session and r.status = 'queued';

  select jsonb_build_object('id', 'q' || r.id, 'artist', r.artist, 'title', r.title, 'cover', coalesce(r.cover, ''),
                            'at', private.ms(r.played_at), 'boosted', r.boost_at is not null)
    into np from public.requests r where r.id = s.now_playing_id;

  select coalesce(jsonb_agg(h.j order by h.played_at desc), '[]'::jsonb) into hist from (
    select r.played_at, jsonb_build_object(
      'id', 'q' || r.id, 'artist', r.artist, 'title', r.title, 'cover', coalesce(r.cover, ''),
      'at', private.ms(r.played_at),
      'votes', (select count(*) from public.votes v where v.request_id = r.id),
      'tables', (select coalesce(jsonb_agg(distinct v.tbl), '[]'::jsonb) from public.votes v
                 where v.request_id = r.id and v.tbl is not null),
      'byTable', coalesce(r.tbl, 0), 'boosted', r.boost_at is not null) as j
    from public.requests r
    where r.session_id = p_session and r.status = 'played'
    order by r.played_at desc limit 300) h;

  select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'type', b.type, 'label', b.label, 'norm', b.norm,
                                               'keys', to_jsonb(b.keys), 'org', b.session_id is null)
                            order by b.id), '[]'::jsonb)
    into bans from public.bans b
    where b.session_id = p_session or (b.session_id is null and b.org_id = s.org_id);

  select coalesce(jsonb_object_agg(t.tbl::text, t.pts), '{}'::jsonb) into tables from private.table_points(p_session) t;

  select count(*) filter (where not r.via_boost), count(*) filter (where r.boost_at is not null)
    into props, boosts from public.requests r where r.session_id = p_session;
  select count(*) filter (where p.role = 'guest') into guests_total from public.guest_presence p where p.session_id = p_session;
  select count(*) filter (where p.role = 'guest'), count(*) filter (where p.role = 'tv')
    into ppl_guests, ppl_tv from public.guest_presence p
    where p.session_id = p_session and p.last_seen > now() - interval '5 minutes';

  return jsonb_build_object(
    'v', 1,
    'id', s.id,
    'org', jsonb_build_object('id', o.id, 'slug', o.slug, 'name', o.name),
    'location', case when l.id is not null then jsonb_build_object('id', l.id, 'slug', l.slug, 'name', l.name) end,
    'name', s.title,
    'status', s.status,
    'active', s.status = 'live',
    'startedAt', coalesce(private.ms(s.started_at), 0),
    'endedAt', private.ms(s.ended_at),
    'paused', s.paused,
    'settings', jsonb_build_object('maxPerHour', s.max_per_hour, 'cooldownMin', s.cooldown_min),
    'autoEndHours', s.auto_end_hours,
    'queue', q,
    'nowPlaying', np,
    'history', hist,
    'banned', bans,
    'tables', tables,
    'stats', jsonb_build_object('proposals', props, 'boosts', boosts),
    'guestsTotal', guests_total,
    'people', jsonb_build_object('guests', ppl_guests, 'tv', ppl_tv),
    'tvDed', '[]'::jsonb,
    'seq', s.seq);
end $$;

-- ---------------------------------------------------------------------------
-- RPC
-- ---------------------------------------------------------------------------

-- Početni ekran DJ-a: profil, organizacije i lokacije, aktivni nastup, poslednji nastupi.
create function public.dj_home() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if not private.non_anon() then
    return jsonb_build_object('ok', false, 'msg', 'Prijavi se.');
  end if;
  return jsonb_build_object(
    'ok', true,
    'superAdmin', public.is_super_admin(),
    'profile', (select jsonb_build_object('name', d.display_name, 'status', d.status)
                from public.dj_profiles d where d.user_id = uid),
    'orgs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'slug', o.slug, 'name', o.name, 'status', o.status, 'role', m.role,
        'locations', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'slug', l.slug, 'name', l.name)
                                                order by l.name)
                               from public.locations l where l.org_id = o.id and l.active), '[]'::jsonb))
        order by o.name)
      from public.org_members m join public.organizations o on o.id = m.org_id
      where m.user_id = uid and o.status <> 'archived'), '[]'::jsonb),
    'live', (select s.id from public.sessions s where s.dj_user_id = uid and s.status = 'live'),
    'recent', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.title, 'org', x.org_name,
                                          'startedAt', private.ms(x.started_at), 'endedAt', private.ms(x.ended_at),
                                          'played', x.played, 'proposals', x.proposals)
                       order by x.started_at desc)
      from (select s.id, s.title, s.started_at, s.ended_at, o.name as org_name,
                   (select count(*) from public.requests r where r.session_id = s.id and r.status = 'played') as played,
                   (select count(*) from public.requests r where r.session_id = s.id and not r.via_boost) as proposals
            from public.sessions s join public.organizations o on o.id = s.org_id
            where s.dj_user_id = uid and s.status = 'ended'
            order by s.started_at desc limit 10) x), '[]'::jsonb));
end $$;

create function public.dj_start(p_org uuid, p_location uuid, p_title text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  o public.organizations;
  live uuid;
  sid uuid;
  t text := private.clean_text(p_title);
begin
  if not private.dj_active() then
    return jsonb_build_object('ok', false, 'msg', 'Nalog nije aktivan. Javi se administratoru.');
  end if;
  select * into o from public.organizations where id = p_org;
  if not found or not public.is_org_member(p_org) then
    return jsonb_build_object('ok', false, 'msg', 'Nisi član ove organizacije.');
  end if;
  if o.status <> 'active' then
    return jsonb_build_object('ok', false, 'msg', 'Organizacija je trenutno pauzirana.');
  end if;
  if p_location is not null and not exists (select 1 from public.locations l
                                            where l.id = p_location and l.org_id = p_org and l.active) then
    return jsonb_build_object('ok', false, 'msg', 'Lokacija ne pripada organizaciji.');
  end if;
  if t is null then
    return jsonb_build_object('ok', false, 'msg', 'Upiši naziv nastupa.');
  end if;
  select s.id into live from public.sessions s where s.dj_user_id = uid and s.status = 'live';
  if live is not null then
    return jsonb_build_object('ok', false, 'code', 'already_live', 'session', live,
                              'msg', 'Već imaš nastup u toku. Završi ga pre novog.');
  end if;
  insert into public.sessions (org_id, location_id, dj_user_id, title, status, started_at, last_activity_at)
    values (p_org, p_location, uid, left(t, 80), 'live', now(), now())
    returning id into sid;
  perform private.log_event(p_org, sid, uid, 'start', null, jsonb_build_object('title', t));
  perform private.publish(sid, true);
  perform private.notify_org(p_org);
  return jsonb_build_object('ok', true, 'session', sid);
end $$;

create function public.dj_state(p_session uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.sessions;
begin
  select * into s from public.sessions where id = p_session;
  if not found or not (public.is_super_admin() or (private.dj_active() and public.is_org_member(s.org_id))) then
    raise exception 'Nemaš pristup ovom nastupu.' using errcode = '42501';
  end if;
  return private.dj_state(p_session);
end $$;

-- Jedna ulazna tačka za akcije DJ-a. Vraća { ok, msg?, n?, state }.
create function public.dj_action(p_session uuid, p_action text, p_args jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.sessions;
  uid uuid := auth.uid();
  rid bigint := private.item_id(p_args ->> 'id');
  r public.requests;
  ok boolean := true;
  n integer := 0;
  v_norm text;
  lbl text;
  last_played bigint;
begin
  s := private.dj_lock(p_session);
  if s.status <> 'live' and p_action <> 'end' then
    return jsonb_build_object('ok', false, 'msg', 'Nastup je završen.', 'state', private.dj_state(p_session));
  end if;
  if rid is not null then
    select * into r from public.requests where id = rid and session_id = p_session;
  end if;

  case p_action
  when 'play' then
    if r.id is null or r.status <> 'queued' then
      ok := false;
    else
      update public.requests set status = 'played', played_at = clock_timestamp(), prev_np_id = s.now_playing_id
        where id = rid;
      update public.sessions set now_playing_id = rid where id = p_session;
    end if;
  when 'undo_play' then
    -- Samo poslednja puštena, i samo ako ista pesma u međuvremenu nije ponovo na listi.
    select x.id into last_played from public.requests x
      where x.session_id = p_session and x.status = 'played' order by x.played_at desc, x.id desc limit 1;
    if r.id is null or r.status <> 'played' or last_played is distinct from rid
       or exists (select 1 from public.requests x where x.session_id = p_session and x.status = 'queued' and x.keys && r.keys) then
      ok := false;
    else
      update public.requests set status = 'queued', played_at = null where id = rid;
      update public.sessions set now_playing_id = r.prev_np_id where id = p_session;
    end if;
  when 'reject' then
    if r.id is null or r.status <> 'queued' then
      ok := false;
    else
      update public.requests set status = 'rejected', rejected_at = clock_timestamp() where id = rid;
    end if;
  when 'undo_reject' then
    if r.id is null or r.status <> 'rejected' then
      ok := false;
    elsif exists (select 1 from public.requests x where x.session_id = p_session and x.status = 'queued' and x.keys && r.keys) then
      -- Zabrana se skida, ali ista pesma je već ponovo na listi.
      update public.requests set status = 'removed' where id = rid;
      ok := false;
    else
      update public.requests set status = 'queued', rejected_at = null where id = rid;
    end if;
  when 'ban_song' then
    if r.id is null or r.status <> 'queued' then
      ok := false;
    else
      update public.requests set status = 'removed' where id = rid;
      insert into public.bans (org_id, session_id, type, label, keys, created_by)
        values (s.org_id, p_session, 'song', left(r.artist || ' — ' || r.title, 210), r.keys, uid);
    end if;
  when 'ban_artist' then
    lbl := private.clean_text(p_args ->> 'artist');
    v_norm := private.norm_song(lbl);
    if lbl is null or v_norm = '' then
      ok := false;
    else
      if not exists (select 1 from public.bans b where b.session_id = p_session and b.type = 'artist' and b.norm = v_norm) then
        insert into public.bans (org_id, session_id, type, label, norm, created_by)
          values (s.org_id, p_session, 'artist', lbl, v_norm, uid);
      end if;
      update public.requests x set status = 'removed'
        where x.session_id = p_session and x.status = 'queued' and private.norm_song(x.artist) = v_norm;
      get diagnostics n = row_count;
    end if;
  when 'unban' then
    delete from public.bans b where b.id = (p_args ->> 'ban')::bigint and b.session_id = p_session;
    get diagnostics n = row_count;
    ok := n > 0;
  when 'ded_approve', 'ded_reject' then
    if r.id is null or r.status <> 'queued' or r.ded_status is distinct from 'pending' then
      ok := false;
    else
      update public.requests
        set ded_status = case when p_action = 'ded_approve' then 'approved' else 'rejected' end,
            ded_at = case when p_action = 'ded_approve' then clock_timestamp() end
        where id = rid;
    end if;
  when 'pause' then
    update public.sessions set paused = coalesce((p_args ->> 'paused')::boolean, false) where id = p_session;
  when 'settings' then
    update public.sessions set
      max_per_hour = least(10, greatest(1, coalesce(round((p_args ->> 'maxPerHour')::numeric)::integer, s.max_per_hour))),
      cooldown_min = least(120, greatest(30, coalesce(round((p_args ->> 'cooldownMin')::numeric)::integer, s.cooldown_min)))
      where id = p_session;
  when 'end' then
    if s.status = 'live' then
      update public.sessions set status = 'ended', ended_at = now(),
             end_reason = case when public.is_super_admin() and s.dj_user_id <> uid then 'admin' else 'dj' end
        where id = p_session;
      perform private.notify_org(s.org_id);
    end if;
  else
    return jsonb_build_object('ok', false, 'msg', 'Nepoznata akcija.');
  end case;

  perform private.log_event(s.org_id, p_session, uid, 'dj_' || p_action, case when ok then null else 'noop' end,
                            jsonb_strip_nulls(jsonb_build_object('item', rid, 'n', n, 'args', p_args)));
  if ok or p_action = 'undo_reject' then
    update public.sessions set last_activity_at = now() where id = p_session;
    -- DJ-eve akcije se šalju odmah (gosti treba da vide „Sada svira” bez čekanja).
    perform private.publish(p_session, true);
  end if;
  return jsonb_build_object('ok', ok, 'n', n, 'state', private.dj_state(p_session));
end $$;

revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function public.dj_home() to authenticated;
grant execute on function public.dj_start(uuid, uuid, text) to authenticated;
grant execute on function public.dj_state(uuid) to authenticated;
grant execute on function public.dj_action(uuid, text, jsonb) to authenticated;
