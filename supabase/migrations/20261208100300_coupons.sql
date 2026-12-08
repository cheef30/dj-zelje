-- Kuponi za Super Boost (fizički, bez online plaćanja).
-- Kod se NIGDE ne čuva u čitljivom obliku: u bazi je samo HMAC-SHA256(kod, tajna iz Vault-a).
-- Provera i iskorišćavanje idu samo kroz RPC (guest_redeem), atomski.

do $$ begin
  if not exists (select 1 from vault.secrets where name = 'djz_coupon_pepper') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'djz_coupon_pepper',
                                'HMAC tajna za kodove kupona (DJ Želje)');
  end if;
end $$;

create function private.coupon_hash(p_code text) returns bytea
language sql stable security definer set search_path = '' as $$
  select extensions.hmac(p_code, (select s.decrypted_secret from vault.decrypted_secrets s
                                  where s.name = 'djz_coupon_pepper'), 'sha256');
$$;

-- Velika slova, bez razmaka, crtica, tačaka i donjih crta.
create function private.norm_coupon(p text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select upper(regexp_replace(coalesce(p, ''), '[\s\-–—_.]', '', 'g'));
$$;

create function private.coupon_format_ok(p text) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select p ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$';
$$;

-- Nasumičan kod: 8 znakova iz 31 (bez 0/O i 1/I/L), bez pristrasnosti (odbacivanje bajtova ≥ 248).
create function private.random_code(p_len integer default 8) returns text
language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  out_code text := '';
  b bytea;
  i integer;
  v integer;
begin
  while length(out_code) < p_len loop
    b := extensions.gen_random_bytes(16);
    for i in 0 .. 15 loop
      v := get_byte(b, i);
      if v < 248 and length(out_code) < p_len then
        out_code := out_code || substr(alphabet, (v % 31) + 1, 1);
      end if;
    end loop;
  end loop;
  return out_code;
end $$;

-- ---------------------------------------------------------------------------
-- Gost: Super Boost kuponom (boost iz logic.js, ali kod proverava server).
-- p_item = postojeća pesma na listi ('q123') ILI p_song = nova pesma (tačno jedno od dva).
-- ---------------------------------------------------------------------------
create function public.guest_redeem(p_session uuid, p_code text, p_ded text, p_item text default null,
                                    p_song jsonb default null, p_table integer default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  err jsonb;
  s public.sessions;
  o public.organizations;
  uid uuid := auth.uid();
  t smallint := private.tbl(p_table);
  code text := private.norm_coupon(p_code);
  c public.coupons;
  batch public.coupon_batches;
  coupon_org public.organizations;
  block bigint;
  fails integer;
  org_fails integer;
  song jsonb;
  rid bigint;
  res jsonb;
  claimed uuid;
  dtext text;
begin
  err := private.guest_begin(p_session);
  if err is not null then
    return err;
  end if;
  select * into s from public.sessions where id = p_session;
  select * into o from public.organizations where id = s.org_id;
  if p_ded is null or not private.ded_allowed(p_ded, t) then
    return jsonb_build_object('ok', false, 'msg', 'Izaberi posvetu sa liste.', 'me', private.me(p_session, uid));
  end if;
  if (p_item is null) = (p_song is null) then
    return jsonb_build_object('ok', false, 'msg', 'Neispravan zahtev.');
  end if;

  -- Zaštita od pogađanja: 5 pogrešnih po gostu i 60 po organizaciji u 10 minuta.
  block := private.boost_block_wait(uid);
  if block > 0 then
    return jsonb_build_object('ok', false, 'waitMs', block, 'me', private.me(p_session, uid),
      'msg', 'Previše pogrešnih pokušaja. Super Boost je blokiran još ' || private.fmt_wait(block) || '.');
  end if;
  select count(*) into org_fails from public.coupon_attempts a
    where a.org_id = s.org_id and not a.ok and a.at > now() - interval '10 minutes';
  if org_fails >= 60 then
    return jsonb_build_object('ok', false, 'msg', 'Previše pogrešnih pokušaja u lokalu. Pokušaj ponovo za par minuta.');
  end if;

  if private.coupon_format_ok(code) then
    select * into c from public.coupons where code_hash = private.coupon_hash(code);
  end if;
  if c.id is null or c.org_id <> s.org_id then
    insert into public.coupon_attempts (guest_id, org_id, session_id, ok) values (uid, s.org_id, p_session, false);
    perform private.log_event(s.org_id, p_session, uid, 'coupon_fail',
                              case when c.id is null then 'invalid' else 'other_org' end, null);
    if c.id is not null then
      select * into coupon_org from public.organizations where id = c.org_id;
      return jsonb_build_object('ok', false, 'msg', 'Ovaj kupon važi samo za ' || coupon_org.name || '.',
                                'me', private.me(p_session, uid));
    end if;
    select count(*) into fails from public.coupon_attempts a
      where a.guest_id = uid and not a.ok and a.at > now() - interval '10 minutes';
    if fails >= 5 then
      block := private.boost_block_wait(uid);
      return jsonb_build_object('ok', false, 'me', private.me(p_session, uid),
        'msg', 'Pogrešan kod. Previše pogrešnih pokušaja, Super Boost je blokiran još ' || private.fmt_wait(block) || '.');
    end if;
    return jsonb_build_object('ok', false, 'me', private.me(p_session, uid),
      'msg', 'Pogrešan kod. Preostalo pokušaja: ' || (5 - fails) || '.');
  end if;

  select * into batch from public.coupon_batches where id = c.batch_id;
  if c.status = 'redeemed' then
    return jsonb_build_object('ok', false, 'msg', 'Kupon je već iskorišćen.', 'me', private.me(p_session, uid));
  end if;
  if c.status = 'void' or batch.status = 'void' then
    return jsonb_build_object('ok', false, 'msg', 'Kupon je poništen.', 'me', private.me(p_session, uid));
  end if;
  if batch.expires_at is not null and batch.expires_at < now() then
    return jsonb_build_object('ok', false, 'msg', 'Kupon je istekao.', 'me', private.me(p_session, uid));
  end if;

  -- Sve ispod je jedna celina: ako bilo šta ne prođe, ništa se ne menja (ni kupon ni lista).
  begin
    update public.coupons set status = 'redeemed', redeemed_at = now(), redeemed_session_id = p_session,
                              redeemed_guest_id = uid
      where id = c.id and status in ('unused', 'sold')
      returning id into claimed;
    if claimed is null then
      raise exception using errcode = 'P0402', message = jsonb_build_object('ok', false, 'msg', 'Kupon je već iskorišćen.')::text;
    end if;

    if p_item is not null then
      rid := private.item_id(p_item);
      if rid is null or not exists (select 1 from public.requests r
                                    where r.id = rid and r.session_id = p_session and r.status = 'queued') then
        raise exception using errcode = 'P0402', message = jsonb_build_object('ok', false, 'msg', 'Ova pesma više nije na listi.')::text;
      end if;
    else
      song := private.valid_song(p_song);
      if song is null then
        raise exception using errcode = 'P0402', message = jsonb_build_object('ok', false, 'msg', 'Neispravan zahtev.')::text;
      end if;
      res := private.propose(s, uid, t, song, true);
      if not (res ->> 'ok')::boolean then
        raise exception using errcode = 'P0402', message = res::text;
      end if;
      rid := (res ->> 'item')::bigint;
    end if;

    if exists (select 1 from public.requests r where r.id = rid and r.boost_at is not null) then
      raise exception using errcode = 'P0402',
        message = jsonb_build_object('ok', false, 'msg', 'Ova pesma je već boostovana i na vrhu je.')::text;
    end if;

    dtext := private.ded_text(p_ded, t);
    update public.requests set boost_at = clock_timestamp(), boost_tbl = t,
           ded_id = case when dtext <> '' then p_ded end,
           ded_text = nullif(dtext, ''),
           ded_status = case when dtext <> '' then 'pending' end
      where id = rid;
    insert into public.votes (request_id, guest_id, tbl) values (rid, uid, t) on conflict do nothing;
    update public.coupons set redeemed_request_id = rid where id = c.id;
  exception when sqlstate 'P0402' then
    return (sqlerrm::jsonb) || jsonb_build_object('me', private.me(p_session, uid));
  end;

  insert into public.coupon_attempts (guest_id, org_id, session_id, ok) values (uid, s.org_id, p_session, true);
  perform private.log_event(s.org_id, p_session, uid, 'boost', null,
    jsonb_build_object('item', rid, 'serial', c.serial, 'ded', p_ded, 'tbl', t));
  perform private.touch(p_session);
  return jsonb_build_object('ok', true, 'msg', 'Boost je uključen. Pesma je na vrhu liste.',
                            'me', private.me(p_session, uid));
end $$;

-- Provera kupona bez iskorišćavanja (stranica /k/<kod>): da li je važeći i za koju organizaciju.
-- Računa se kao pokušaj (isti limit), da ne bi služila za pogađanje.
create function public.coupon_peek(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  code text := private.norm_coupon(p_code);
  c public.coupons;
  batch public.coupon_batches;
  o public.organizations;
  block bigint;
begin
  if uid is null then
    return jsonb_build_object('ok', false, 'msg', 'Neispravan zahtev.');
  end if;
  block := private.boost_block_wait(uid);
  if block > 0 then
    return jsonb_build_object('ok', false, 'msg', 'Previše pogrešnih pokušaja. Pokušaj ponovo za ' || private.fmt_wait(block) || '.');
  end if;
  if private.coupon_format_ok(code) then
    select * into c from public.coupons where code_hash = private.coupon_hash(code);
  end if;
  if c.id is null then
    insert into public.coupon_attempts (guest_id, ok) values (uid, false);
    return jsonb_build_object('ok', false, 'msg', 'Pogrešan kod.');
  end if;
  select * into batch from public.coupon_batches where id = c.batch_id;
  select * into o from public.organizations where id = c.org_id;
  return jsonb_build_object(
    'ok', c.status in ('unused', 'sold') and batch.status = 'active'
          and (batch.expires_at is null or batch.expires_at >= now()),
    'state', case when c.status = 'redeemed' then 'redeemed'
                  when c.status = 'void' or batch.status = 'void' then 'void'
                  when batch.expires_at is not null and batch.expires_at < now() then 'expired'
                  else 'valid' end,
    'org', jsonb_build_object('slug', o.slug, 'name', o.name),
    'expires', batch.expires_at);
end $$;

revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function public.guest_redeem(uuid, text, text, text, jsonb, integer) to authenticated;
grant execute on function public.coupon_peek(text) to authenticated;
