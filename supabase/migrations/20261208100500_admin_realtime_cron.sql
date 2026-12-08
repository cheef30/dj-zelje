-- Stalni QR (stranica organizacije/lokacije), Realtime dozvole, super admin RPC-ovi i cron poslovi.

-- ---------------------------------------------------------------------------
-- 1. Stalni QR: /a/<org> i /a/<org>/<lokacija>
-- ---------------------------------------------------------------------------
create function public.org_landing(p_org text, p_loc text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  o public.organizations;
  l public.locations;
  redirect text;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false);
  end if;
  select * into o from public.organizations where slug = lower(coalesce(p_org, ''));
  if not found then
    select org.* into o from public.org_slug_redirects r join public.organizations org on org.id = r.org_id
      where r.old_slug = lower(coalesce(p_org, ''));
    if not found then
      return jsonb_build_object('ok', false, 'msg', 'Ova adresa ne postoji.');
    end if;
    redirect := o.slug;
  end if;
  if p_loc is not null and p_loc <> '' then
    select * into l from public.locations where org_id = o.id and slug = lower(p_loc);
  end if;
  return jsonb_build_object(
    'ok', true,
    'redirect', redirect,
    'org', jsonb_build_object('id', o.id, 'slug', o.slug, 'name', o.name,
                              'status', case when o.status = 'active' then 'active' else 'unavailable' end,
                              'theme', (select t.theme from public.org_themes t where t.org_id = o.id)),
    'location', case when l.id is not null then jsonb_build_object('id', l.id, 'slug', l.slug, 'name', l.name) end,
    'locationMissing', p_loc is not null and p_loc <> '' and l.id is null,
    'live', case when o.status <> 'active' then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', s.id, 'title', s.title, 'startedAt', private.ms(s.started_at),
               'location', (select jsonb_build_object('slug', x.slug, 'name', x.name) from public.locations x where x.id = s.location_id),
               'dj', (select d.display_name from public.dj_profiles d where d.user_id = s.dj_user_id))
             order by s.started_at)
      from public.sessions s
      where s.org_id = o.id and s.status = 'live' and (l.id is null or s.location_id = l.id)), '[]'::jsonb) end,
    'next', (select jsonb_build_object('title', s.title, 'at', private.ms(s.scheduled_at),
                                       'location', (select x.name from public.locations x where x.id = s.location_id))
             from public.sessions s
             where s.org_id = o.id and s.status = 'scheduled' and s.scheduled_at > now()
               and (l.id is null or s.location_id = l.id)
             order by s.scheduled_at limit 1));
end $$;

-- ---------------------------------------------------------------------------
-- 2. Realtime: samo privatni kanali, samo prijem (šalje isključivo baza).
--    s:<nastup>  — stanje nastupa: gost dok je nastup uživo, član organizacije, super admin
--    o:<org>     — promene liste nastupa organizacije (stranica stalnog QR-a)
-- ---------------------------------------------------------------------------
create function public.djz_can_listen(p_topic text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  uuid_re constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  v_id uuid;
begin
  if auth.uid() is null or p_topic is null then
    return false;
  end if;
  if p_topic ~ ('^s:' || uuid_re || '$') then
    v_id := substr(p_topic, 3)::uuid;
    return exists (select 1 from public.sessions s where s.id = v_id
                   and (s.status = 'live' or public.is_super_admin() or public.is_org_member(s.org_id)));
  elsif p_topic ~ ('^o:' || uuid_re || '$') then
    v_id := substr(p_topic, 3)::uuid;
    return exists (select 1 from public.organizations o where o.id = v_id and o.status <> 'archived');
  end if;
  return false;
end $$;

create policy "djz: slušanje stanja" on realtime.messages for select to authenticated
  using (realtime.messages.extension = 'broadcast' and public.djz_can_listen(realtime.topic()));

-- ---------------------------------------------------------------------------
-- 3. Super admin
-- ---------------------------------------------------------------------------
create function private.require_admin() returns void
language plpgsql stable set search_path = '' as $$
begin
  if not public.is_super_admin() then
    raise exception 'Samo za administratora.' using errcode = '42501';
  end if;
end $$;

create function private.audit(p_action text, p_type text, p_id text, p_before jsonb, p_after jsonb) returns void
language sql set search_path = '' as $$
  insert into public.admin_audit_log (actor, action, target_type, target_id, before, after)
  values (auth.uid(), p_action, p_type, p_id, p_before, p_after);
$$;

-- „Veče” kome nastup pripada: nastup od 23 do 03 h pripada danu kada je počeo (beogradsko vreme, pomeraj 6 h).
create function private.evening(t timestamptz) returns date
language sql immutable parallel safe set search_path = '' as $$
  select ((t at time zone 'Europe/Belgrade') - interval '6 hours')::date;
$$;

create function private.session_row(s public.sessions) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', s.id, 'title', s.title, 'status', s.status, 'paused', s.paused,
    'org', (select jsonb_build_object('id', o.id, 'slug', o.slug, 'name', o.name) from public.organizations o where o.id = s.org_id),
    'location', (select jsonb_build_object('id', l.id, 'slug', l.slug, 'name', l.name) from public.locations l where l.id = s.location_id),
    'dj', (select jsonb_build_object('id', d.user_id, 'name', d.display_name) from public.dj_profiles d where d.user_id = s.dj_user_id),
    'startedAt', private.ms(s.started_at), 'endedAt', private.ms(s.ended_at), 'endReason', s.end_reason,
    'evening', private.evening(s.started_at),
    'lastActivity', private.ms(s.last_activity_at),
    'guests', (select count(*) from public.guest_presence p where p.session_id = s.id and p.role = 'guest'),
    'guestsNow', (select count(*) from public.guest_presence p where p.session_id = s.id and p.role = 'guest'
                  and p.last_seen > now() - interval '5 minutes'),
    'tvNow', (select count(*) from public.guest_presence p where p.session_id = s.id and p.role = 'tv'
              and p.last_seen > now() - interval '5 minutes'),
    'proposals', (select count(*) from public.requests r where r.session_id = s.id and not r.via_boost),
    'queued', (select count(*) from public.requests r where r.session_id = s.id and r.status = 'queued'),
    'played', (select count(*) from public.requests r where r.session_id = s.id and r.status = 'played'),
    'boosts', (select count(*) from public.requests r where r.session_id = s.id and r.boost_at is not null),
    'np', (select jsonb_build_object('a', r.artist, 't', r.title) from public.requests r where r.id = s.now_playing_id),
    'next', (select jsonb_build_object('a', x.artist, 't', x.title) from private.queue_sorted(s.id) x limit 1));
$$;

-- Uživo: svi aktivni nastupi (panel osvežava na 10 s).
create function public.admin_live() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return jsonb_build_object(
    'now', private.ms(now()),
    'sessions', coalesce((select jsonb_agg(private.session_row(s) order by s.started_at)
                          from public.sessions s where s.status = 'live'), '[]'::jsonb));
end $$;

-- Istorija nastupa sa filterima i paginacijom.
-- p_filter: { org, location, dj, status, from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' } (datumi su „veče”).
create function public.admin_sessions(p_filter jsonb default '{}'::jsonb, p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  f jsonb := coalesce(p_filter, '{}'::jsonb);
  total bigint;
  v_rows jsonb;
begin
  perform private.require_admin();
  with m as (
    select s.* from public.sessions s
    where (f ->> 'org' is null or s.org_id = (f ->> 'org')::uuid)
      and (f ->> 'location' is null or s.location_id = (f ->> 'location')::uuid)
      and (f ->> 'dj' is null or s.dj_user_id = (f ->> 'dj')::uuid)
      and (f ->> 'status' is null or s.status = f ->> 'status')
      and (f ->> 'from' is null or private.evening(coalesce(s.started_at, s.scheduled_at, s.created_at)) >= (f ->> 'from')::date)
      and (f ->> 'to' is null or private.evening(coalesce(s.started_at, s.scheduled_at, s.created_at)) <= (f ->> 'to')::date)
  )
  select (select count(*) from m),
         coalesce((select jsonb_agg(private.session_row(x) order by coalesce(x.started_at, x.created_at) desc)
                   from (select * from m order by coalesce(m.started_at, m.created_at) desc
                         limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) x), '[]'::jsonb)
    into total, v_rows;
  return jsonb_build_object('total', total, 'rows', v_rows);
end $$;

-- Detalj nastupa: stanje kao kod DJ-a (samo za čitanje), sve pesme, vremenska linija, kuponi.
create function public.admin_session(p_session uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.sessions;
begin
  perform private.require_admin();
  select * into s from public.sessions where id = p_session;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'session', private.session_row(s),
    'state', private.dj_state(p_session),
    'requests', coalesce((select jsonb_agg(jsonb_build_object(
        'id', 'q' || r.id, 'artist', r.artist, 'title', r.title, 'status', r.status, 'tbl', r.tbl,
        'votes', (select count(*) from public.votes v where v.request_id = r.id),
        'boost', r.boost_at is not null, 'ded', r.ded_text, 'dedStatus', r.ded_status,
        'at', private.ms(r.created_at), 'playedAt', private.ms(r.played_at), 'rejectedAt', private.ms(r.rejected_at))
        order by r.created_at)
      from public.requests r where r.session_id = p_session), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(jsonb_build_object('at', private.ms(e.at), 'kind', e.kind, 'reason', e.reason,
                                                           'data', e.data) order by e.at, e.id)
      from (select * from public.events e where e.session_id = p_session order by e.at desc, e.id desc limit 2000) e), '[]'::jsonb),
    'coupons', coalesce((select jsonb_agg(jsonb_build_object('serial', c.serial, 'at', private.ms(c.redeemed_at),
        'song', (select r.artist || ' — ' || r.title from public.requests r where r.id = c.redeemed_request_id))
        order by c.redeemed_at)
      from public.coupons c where c.redeemed_session_id = p_session), '[]'::jsonb));
end $$;

create function public.admin_orgs() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', o.id, 'slug', o.slug, 'name', o.name, 'status', o.status, 'prefix', o.code_prefix,
      'createdAt', private.ms(o.created_at),
      'locations', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'slug', l.slug, 'name', l.name,
                                                                 'address', l.address, 'active', l.active) order by l.name)
                             from public.locations l where l.org_id = o.id), '[]'::jsonb),
      'members', coalesce((select jsonb_agg(jsonb_build_object('id', m.user_id, 'role', m.role,
                                                               'name', d.display_name, 'status', d.status, 'email', u.email)
                                            order by d.display_name)
                           from public.org_members m
                           left join public.dj_profiles d on d.user_id = m.user_id
                           left join auth.users u on u.id = m.user_id
                           where m.org_id = o.id), '[]'::jsonb),
      'live', (select count(*) from public.sessions s where s.org_id = o.id and s.status = 'live'),
      'sessions', (select count(*) from public.sessions s where s.org_id = o.id))
    order by o.name) from public.organizations o), '[]'::jsonb);
end $$;

-- Nova organizacija (p_id null) ili izmena imena. Slug se posle kreiranja ne menja.
create function public.admin_org_save(p_id uuid, p_name text, p_slug text default null, p_prefix text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  o public.organizations;
  n text := private.clean_text(p_name);
  v_org uuid;
begin
  perform private.require_admin();
  if n is null or length(n) > 80 then
    return jsonb_build_object('ok', false, 'msg', 'Upiši naziv (do 80 znakova).');
  end if;
  if p_id is null then
    if p_slug is null or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(p_slug) not between 2 and 40 then
      return jsonb_build_object('ok', false, 'msg', 'Adresa (slug) sme da ima samo mala slova, brojeve i crtice.');
    end if;
    if exists (select 1 from public.organizations where slug = p_slug)
       or exists (select 1 from public.org_slug_redirects where old_slug = p_slug) then
      return jsonb_build_object('ok', false, 'msg', 'Ta adresa je zauzeta.');
    end if;
    if p_prefix is null or upper(p_prefix) !~ '^[A-Z]{2,4}$' then
      return jsonb_build_object('ok', false, 'msg', 'Oznaka za kupone: 2 do 4 slova (npr. PZ).');
    end if;
    insert into public.organizations (slug, name, code_prefix) values (p_slug, n, upper(p_prefix)) returning id into v_org;
    perform private.audit('org_create', 'organization', v_org::text, null,
                          jsonb_build_object('slug', p_slug, 'name', n, 'prefix', upper(p_prefix)));
    return jsonb_build_object('ok', true, 'id', v_org);
  end if;
  select * into o from public.organizations where id = p_id;
  if not found then
    return jsonb_build_object('ok', false, 'msg', 'Organizacija ne postoji.');
  end if;
  if p_slug is not null and p_slug <> o.slug then
    return jsonb_build_object('ok', false, 'msg', 'Adresa (slug) se ne menja posle kreiranja.');
  end if;
  update public.organizations set name = n where id = p_id;
  perform private.audit('org_rename', 'organization', p_id::text, jsonb_build_object('name', o.name), jsonb_build_object('name', n));
  perform private.notify_org(p_id);
  return jsonb_build_object('ok', true, 'id', p_id);
end $$;

create function public.admin_org_status(p_id uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.organizations;
begin
  perform private.require_admin();
  if p_status not in ('active', 'paused', 'archived') then
    return jsonb_build_object('ok', false, 'msg', 'Neispravan status.');
  end if;
  select * into o from public.organizations where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'msg', 'Organizacija ne postoji.');
  end if;
  update public.organizations set status = p_status where id = p_id;
  perform private.audit('org_status', 'organization', p_id::text, jsonb_build_object('status', o.status),
                        jsonb_build_object('status', p_status));
  perform private.notify_org(p_id);
  -- Gosti aktivnih nastupa odmah vide novo stanje.
  perform private.publish(s.id, true) from public.sessions s where s.org_id = p_id and s.status = 'live';
  return jsonb_build_object('ok', true);
end $$;

create function public.admin_location_save(p_org uuid, p_id uuid, p_name text, p_slug text default null,
                                           p_address text default null, p_active boolean default true)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  l public.locations;
  n text := private.clean_text(p_name);
  addr text := private.clean_text(p_address);
  lid uuid;
begin
  perform private.require_admin();
  if n is null then
    return jsonb_build_object('ok', false, 'msg', 'Upiši naziv lokacije.');
  end if;
  if p_id is null then
    if p_slug is null or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(p_slug) not between 2 and 40 then
      return jsonb_build_object('ok', false, 'msg', 'Adresa (slug) sme da ima samo mala slova, brojeve i crtice.');
    end if;
    if not exists (select 1 from public.organizations where id = p_org) then
      return jsonb_build_object('ok', false, 'msg', 'Organizacija ne postoji.');
    end if;
    if exists (select 1 from public.locations where org_id = p_org and slug = p_slug) then
      return jsonb_build_object('ok', false, 'msg', 'Ta adresa lokacije je zauzeta.');
    end if;
    insert into public.locations (org_id, slug, name, address, active)
      values (p_org, p_slug, n, addr, coalesce(p_active, true)) returning id into lid;
    perform private.audit('location_create', 'location', lid::text, null,
                          jsonb_build_object('org', p_org, 'slug', p_slug, 'name', n));
    return jsonb_build_object('ok', true, 'id', lid);
  end if;
  select * into l from public.locations where id = p_id and org_id = p_org;
  if not found then
    return jsonb_build_object('ok', false, 'msg', 'Lokacija ne postoji.');
  end if;
  if p_slug is not null and p_slug <> l.slug then
    return jsonb_build_object('ok', false, 'msg', 'Adresa (slug) lokacije se ne menja posle kreiranja.');
  end if;
  update public.locations set name = n, address = addr, active = coalesce(p_active, l.active) where id = p_id;
  perform private.audit('location_update', 'location', p_id::text, to_jsonb(l) - 'created_at',
                        jsonb_build_object('name', n, 'address', addr, 'active', coalesce(p_active, l.active)));
  return jsonb_build_object('ok', true, 'id', p_id);
end $$;

-- Član organizacije: p_role 'dj' / 'org_admin', ili null = ukloni.
create function public.admin_member_set(p_org uuid, p_user uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare old_role text;
begin
  perform private.require_admin();
  if not exists (select 1 from public.organizations where id = p_org) then
    return jsonb_build_object('ok', false, 'msg', 'Organizacija ne postoji.');
  end if;
  if not exists (select 1 from public.dj_profiles where user_id = p_user) then
    return jsonb_build_object('ok', false, 'msg', 'DJ ne postoji.');
  end if;
  select role into old_role from public.org_members where org_id = p_org and user_id = p_user;
  if p_role is null then
    delete from public.org_members where org_id = p_org and user_id = p_user;
  elsif p_role in ('dj', 'org_admin') then
    insert into public.org_members (org_id, user_id, role) values (p_org, p_user, p_role)
      on conflict (org_id, user_id) do update set role = excluded.role;
  else
    return jsonb_build_object('ok', false, 'msg', 'Neispravna uloga.');
  end if;
  perform private.audit('member_set', 'org_member', p_org::text || '/' || p_user::text,
                        jsonb_build_object('role', old_role), jsonb_build_object('role', p_role));
  return jsonb_build_object('ok', true);
end $$;

create function public.admin_djs() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', d.user_id, 'name', d.display_name, 'status', d.status, 'email', u.email,
      'lastSignIn', private.ms(u.last_sign_in_at),
      'orgs', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'role', m.role) order by o.name)
                        from public.org_members m join public.organizations o on o.id = m.org_id
                        where m.user_id = d.user_id), '[]'::jsonb),
      'sessions', (select count(*) from public.sessions s where s.dj_user_id = d.user_id and s.status <> 'scheduled'),
      'avgGuests', (select round(avg(g.n), 1) from (
                      select count(*) as n from public.sessions s join public.guest_presence p on p.session_id = s.id
                      where s.dj_user_id = d.user_id and p.role = 'guest' group by s.id) g),
      'lastSession', (select private.ms(max(s.started_at)) from public.sessions s where s.dj_user_id = d.user_id))
    order by d.display_name) from public.dj_profiles d left join auth.users u on u.id = d.user_id), '[]'::jsonb);
end $$;

-- Ime ili status DJ-a. Blokiran DJ ne može da se prijavi u panel; njegov aktivni nastup se završava.
create function public.admin_dj_update(p_user uuid, p_name text default null, p_status text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d public.dj_profiles;
  n text := private.clean_text(p_name);
  sid uuid;
begin
  perform private.require_admin();
  select * into d from public.dj_profiles where user_id = p_user for update;
  if not found then
    return jsonb_build_object('ok', false, 'msg', 'DJ ne postoji.');
  end if;
  if p_status is not null and p_status not in ('active', 'blocked') then
    return jsonb_build_object('ok', false, 'msg', 'Neispravan status.');
  end if;
  update public.dj_profiles set display_name = coalesce(left(n, 60), display_name), status = coalesce(p_status, status)
    where user_id = p_user;
  if p_status = 'blocked' then
    for sid in select s.id from public.sessions s where s.dj_user_id = p_user and s.status = 'live' loop
      perform public.dj_action(sid, 'end', '{}'::jsonb);
    end loop;
  end if;
  perform private.audit('dj_update', 'dj', p_user::text,
                        jsonb_build_object('name', d.display_name, 'status', d.status),
                        jsonb_build_object('name', coalesce(left(n, 60), d.display_name), 'status', coalesce(p_status, d.status)));
  return jsonb_build_object('ok', true);
end $$;

-- Akcije nad nastupom iz admina (ručni kraj, pauza predloga).
create function public.admin_session_action(p_session uuid, p_action text, p_paused boolean default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  before_row jsonb;
  res jsonb;
begin
  perform private.require_admin();
  select jsonb_build_object('status', s.status, 'paused', s.paused) into before_row from public.sessions s where s.id = p_session;
  if before_row is null then
    return jsonb_build_object('ok', false, 'msg', 'Nastup ne postoji.');
  end if;
  if p_action = 'end' then
    res := public.dj_action(p_session, 'end', '{}'::jsonb);
  elsif p_action = 'pause' then
    res := public.dj_action(p_session, 'pause', jsonb_build_object('paused', coalesce(p_paused, true)));
  else
    return jsonb_build_object('ok', false, 'msg', 'Nepoznata akcija.');
  end if;
  perform private.audit('session_' || p_action, 'session', p_session::text, before_row,
                        (select jsonb_build_object('status', s.status, 'paused', s.paused) from public.sessions s where s.id = p_session));
  return jsonb_build_object('ok', (res ->> 'ok')::boolean);
end $$;

create function public.admin_audit(p_limit integer default 100, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return jsonb_build_object(
    'total', (select count(*) from public.admin_audit_log),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('at', private.ms(a.at), 'actor', u.email, 'action', a.action,
                                                          'type', a.target_type, 'target', a.target_id,
                                                          'before', a.before, 'after', a.after) order by a.at desc, a.id desc)
                      from (select * from public.admin_audit_log x order by x.at desc, x.id desc
                            limit least(greatest(p_limit, 1), 500) offset greatest(p_offset, 0)) a
                      left join auth.users u on u.id = a.actor), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- 4. Kuponi u adminu
-- ---------------------------------------------------------------------------

-- Nova serija. Kodovi se vraćaju SAMO OVDE, jednom (u bazi ostaje samo HMAC).
create function public.admin_coupon_batch_create(p_org uuid, p_name text, p_size integer, p_expires timestamptz default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  o public.organizations;
  n text := private.clean_text(p_name);
  bid uuid;
  code text;
  v_serial text;
  out_list jsonb := '[]'::jsonb;
  i integer;
begin
  perform private.require_admin();
  if p_size is null or p_size < 1 or p_size > 500 then
    return jsonb_build_object('ok', false, 'msg', 'Broj kupona: od 1 do 500.');
  end if;
  if n is null then
    return jsonb_build_object('ok', false, 'msg', 'Upiši naziv serije.');
  end if;
  if p_expires is not null and p_expires < now() then
    return jsonb_build_object('ok', false, 'msg', 'Rok važenja je u prošlosti.');
  end if;
  select * into o from public.organizations where id = p_org for update;
  if not found then
    return jsonb_build_object('ok', false, 'msg', 'Organizacija ne postoji.');
  end if;
  insert into public.coupon_batches (org_id, name, size, expires_at, created_by)
    values (p_org, n, p_size, p_expires, auth.uid()) returning id into bid;
  for i in 1 .. p_size loop
    v_serial := o.code_prefix || '-' || lpad((o.coupon_seq + i)::text, 6, '0');
    loop
      code := private.random_code(8);
      begin
        insert into public.coupons (batch_id, org_id, serial, code_hash)
          values (bid, p_org, v_serial, private.coupon_hash(code));
        exit;
      exception when unique_violation then
        -- Izuzetno redak sudar koda: pokušaj sa novim.
      end;
    end loop;
    out_list := out_list || jsonb_build_object('serial', v_serial, 'code', code);
  end loop;
  update public.organizations set coupon_seq = coupon_seq + p_size where id = p_org;
  perform private.audit('coupon_batch_create', 'coupon_batch', bid::text, null,
                        jsonb_build_object('org', p_org, 'name', n, 'size', p_size, 'expires', p_expires,
                                           'from', o.code_prefix || '-' || lpad((o.coupon_seq + 1)::text, 6, '0'),
                                           'to', v_serial));
  return jsonb_build_object('ok', true, 'batch', bid, 'org', jsonb_build_object('name', o.name, 'slug', o.slug),
                            'name', n, 'expires', p_expires, 'coupons', out_list);
end $$;

create function public.admin_coupon_batches(p_org uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', b.id, 'org', jsonb_build_object('id', o.id, 'name', o.name), 'name', b.name, 'size', b.size,
      'status', b.status, 'expires', b.expires_at, 'createdAt', private.ms(b.created_at),
      'from', (select min(c.serial) from public.coupons c where c.batch_id = b.id),
      'to', (select max(c.serial) from public.coupons c where c.batch_id = b.id),
      'counts', (select jsonb_build_object(
                   'unused', count(*) filter (where c.status = 'unused'),
                   'sold', count(*) filter (where c.status = 'sold'),
                   'redeemed', count(*) filter (where c.status = 'redeemed'),
                   'void', count(*) filter (where c.status = 'void'))
                 from public.coupons c where c.batch_id = b.id))
    order by b.created_at desc)
  from public.coupon_batches b join public.organizations o on o.id = b.org_id
  where p_org is null or b.org_id = p_org), '[]'::jsonb);
end $$;

create function public.admin_coupons(p_batch uuid, p_limit integer default 100, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return jsonb_build_object(
    'total', (select count(*) from public.coupons c where c.batch_id = p_batch),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
        'id', c.id, 'serial', c.serial,
        'status', case when c.status in ('unused', 'sold') and b.expires_at is not null and b.expires_at < now()
                       then 'expired' when b.status = 'void' and c.status <> 'redeemed' then 'void' else c.status end,
        'soldAt', private.ms(c.sold_at), 'redeemedAt', private.ms(c.redeemed_at),
        'session', (select jsonb_build_object('id', s.id, 'title', s.title) from public.sessions s where s.id = c.redeemed_session_id),
        'song', (select r.artist || ' — ' || r.title from public.requests r where r.id = c.redeemed_request_id))
        order by c.serial)
      from (select * from public.coupons x where x.batch_id = p_batch order by x.serial
            limit least(greatest(p_limit, 1), 500) offset greatest(p_offset, 0)) c
      join public.coupon_batches b on b.id = c.batch_id), '[]'::jsonb));
end $$;

-- Označi prodate: jedan serijski broj ili opseg (npr. PZ-000010 do PZ-000025) u organizaciji.
create function public.admin_coupon_mark_sold(p_org uuid, p_from text, p_to text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a text := upper(btrim(coalesce(p_from, '')));
  b text := upper(btrim(coalesce(nullif(p_to, ''), p_from, '')));
  n integer;
begin
  perform private.require_admin();
  if a !~ '^[A-Z]{2,4}-[0-9]{6}$' or b !~ '^[A-Z]{2,4}-[0-9]{6}$' then
    return jsonb_build_object('ok', false, 'msg', 'Serijski broj u obliku PZ-000123.');
  end if;
  update public.coupons c set status = 'sold', sold_at = now()
    where c.org_id = p_org and c.status = 'unused' and c.serial between least(a, b) and greatest(a, b);
  get diagnostics n = row_count;
  perform private.audit('coupon_mark_sold', 'coupon_range', p_org::text || ':' || least(a, b) || '..' || greatest(a, b),
                        null, jsonb_build_object('count', n));
  return jsonb_build_object('ok', true, 'n', n);
end $$;

-- Poništi jedan kupon ili celu seriju (iskorišćeni ostaju iskorišćeni).
create function public.admin_coupon_void(p_coupon uuid default null, p_batch uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n integer := 0;
begin
  perform private.require_admin();
  if p_coupon is not null then
    update public.coupons set status = 'void' where id = p_coupon and status in ('unused', 'sold');
    get diagnostics n = row_count;
    perform private.audit('coupon_void', 'coupon', p_coupon::text, null, jsonb_build_object('count', n));
  elsif p_batch is not null then
    update public.coupon_batches set status = 'void' where id = p_batch;
    update public.coupons set status = 'void' where batch_id = p_batch and status in ('unused', 'sold');
    get diagnostics n = row_count;
    perform private.audit('coupon_batch_void', 'coupon_batch', p_batch::text, null, jsonb_build_object('count', n));
  else
    return jsonb_build_object('ok', false, 'msg', 'Izaberi kupon ili seriju.');
  end if;
  return jsonb_build_object('ok', true, 'n', n);
end $$;

-- ---------------------------------------------------------------------------
-- 5. Cron poslovi
-- ---------------------------------------------------------------------------

-- Automatski kraj nastupa posle X sati bez aktivnosti (predlozi, glasovi, akcije DJ-a).
create function private.auto_end() returns void
language plpgsql set search_path = '' as $$
declare s public.sessions;
begin
  for s in select * from public.sessions x
           where x.status = 'live' and x.last_activity_at < now() - make_interval(secs => (x.auto_end_hours * 3600)::double precision)
           for update skip locked loop
    update public.sessions set status = 'ended', ended_at = now(), end_reason = 'auto' where id = s.id;
    perform private.log_event(s.org_id, s.id, null, 'auto_end', null, null);
    perform private.publish(s.id, true);
    perform private.notify_org(s.org_id);
  end loop;
end $$;

create function private.cleanup() returns void
language plpgsql set search_path = '' as $$
begin
  delete from private.guest_rate where window_start < now() - interval '1 day';
  delete from public.coupon_attempts where at < now() - interval '180 days';
  -- Anonimni gosti stariji od 30 dana (istorija nastupa ostaje: guest_id nema spoljni ključ).
  delete from auth.users u where u.is_anonymous and u.created_at < now() - interval '30 days'
    and (u.last_sign_in_at is null or u.last_sign_in_at < now() - interval '30 days');
  delete from cron.job_run_details where end_time < now() - interval '1 day';
end $$;

select cron.schedule('djz-flush', '1 seconds', $$select private.flush_dirty()$$);
select cron.schedule('djz-auto-end', '*/5 * * * *', $$select private.auto_end()$$);
select cron.schedule('djz-cleanup', '15 4 * * *', $$select private.cleanup()$$);
-- Dnevnik pokretanja cron-a raste brzo (posao svake sekunde): čisti se na sat.
select cron.schedule('djz-cron-log', '7 * * * *', $$delete from cron.job_run_details where end_time < now() - interval '2 hours'$$);

-- ---------------------------------------------------------------------------
-- 6. Prava
-- ---------------------------------------------------------------------------
-- Sve funkcije u public i private: prvo bez prava, pa izričito samo ono što treba.
revoke execute on all functions in schema private from public, anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;
-- Pomoćne funkcije iz RLS politika (vraćaju samo true/false za pozivaoca).
grant execute on function public.is_super_admin() to authenticated;
grant execute on function public.is_org_member(uuid) to authenticated;
grant execute on function public.is_org_admin(uuid) to authenticated;
grant execute on function public.djz_text_probe(text[]) to authenticated;
-- Gost i TV.
grant execute on function public.session_pub(uuid) to authenticated;
grant execute on function public.guest_hello(uuid, text, integer) to authenticated;
grant execute on function public.guest_propose(uuid, jsonb, integer) to authenticated;
grant execute on function public.guest_vote(uuid, text, boolean, integer) to authenticated;
grant execute on function public.guest_redeem(uuid, text, text, text, jsonb, integer) to authenticated;
grant execute on function public.coupon_peek(text) to authenticated;
-- DJ.
grant execute on function public.dj_home() to authenticated;
grant execute on function public.dj_start(uuid, uuid, text) to authenticated;
grant execute on function public.dj_state(uuid) to authenticated;
grant execute on function public.dj_action(uuid, text, jsonb) to authenticated;
-- Stalni QR, Realtime, super admin.
grant execute on function public.org_landing(text, text) to authenticated;
grant execute on function public.djz_can_listen(text) to authenticated;
grant execute on function public.admin_live() to authenticated;
grant execute on function public.admin_sessions(jsonb, integer, integer) to authenticated;
grant execute on function public.admin_session(uuid) to authenticated;
grant execute on function public.admin_orgs() to authenticated;
grant execute on function public.admin_org_save(uuid, text, text, text) to authenticated;
grant execute on function public.admin_org_status(uuid, text) to authenticated;
grant execute on function public.admin_location_save(uuid, uuid, text, text, text, boolean) to authenticated;
grant execute on function public.admin_member_set(uuid, uuid, text) to authenticated;
grant execute on function public.admin_djs() to authenticated;
grant execute on function public.admin_dj_update(uuid, text, text) to authenticated;
grant execute on function public.admin_session_action(uuid, text, boolean) to authenticated;
grant execute on function public.admin_audit(integer, integer) to authenticated;
grant execute on function public.admin_coupon_batch_create(uuid, text, integer, timestamptz) to authenticated;
grant execute on function public.admin_coupon_batches(uuid) to authenticated;
grant execute on function public.admin_coupons(uuid, integer, integer) to authenticated;
grant execute on function public.admin_coupon_mark_sold(uuid, text, text) to authenticated;
grant execute on function public.admin_coupon_void(uuid, uuid) to authenticated;
-- Edge Function admin-users (secret ključ, samo na serveru). Novi Supabase projekti ne daju
-- service_role-u pristup novim tabelama automatski, pa tačno ono što funkcija koristi.
grant select on public.super_admins, public.organizations, public.dj_profiles to service_role;
grant insert on public.dj_profiles, public.org_members, public.admin_audit_log to service_role;
-- ping() iz ranije migracije ostaje dostupan i bez prijave (keepalive).
grant execute on function public.ping() to anon, authenticated;
