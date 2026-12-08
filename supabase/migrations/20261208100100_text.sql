-- Tekst: SQL port funkcija iz js/logic.js (toAsciiLower, normalizeSongText, songKeys,
-- containsProfanity, cleanText). Ponašanje mora biti IDENTIČNO JS verziji: proverava ga
-- tests/parity.mjs na svim primerima iz unit testova.
-- JS \b i \w su ASCII ([A-Za-z0-9_]); ovde se to piše eksplicitno (lookaround).

-- Mala slova, ćirilica u latinicu, bez kvačica (č/ć→c, š→s, ž→z, đ→dj).
create function private.ascii_lower(p text) returns text
language plpgsql immutable parallel safe set search_path = '' as $$
declare s text := lower(coalesce(p, ''));
begin
  -- Višeslovne zamene pre jednoslovnih.
  s := replace(s, 'љ', 'lj');
  s := replace(s, 'њ', 'nj');
  s := replace(s, 'џ', 'dž');
  s := replace(s, 'ѓ', 'gj');
  s := replace(s, 'ќ', 'kj');
  s := replace(s, 'ѕ', 'dz');
  s := replace(s, 'ю', 'ju');
  s := replace(s, 'я', 'ja');
  s := translate(s, 'абвгдђежзијклмнопрстћуфхцчшйёыэ', 'abvgdđežzijklmnoprstćufhcčšjeie');
  s := replace(s, 'đ', 'dj');
  s := normalize(s, NFD);
  return regexp_replace(s, '[̀-ͯ]', '', 'g');
end $$;

-- NOISE_RE iz logic.js.
create function private.song_noise(p text) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select p ~ '(?<![A-Za-z0-9_])(official|oficijaln[A-Za-z0-9_]*|video|audio|lyrics?|tekst|visuali[sz]er|spot|hd|hq|4k|feat|ft|featuring|explicit|clean|remaster(?:ed)?|prod)(?![A-Za-z0-9_])';
$$;

-- Normalizovan tekst pesme (bez „(Official Video)”, „ft. X”…; „remix” ostaje).
create function private.norm_song(p text) returns text
language plpgsql immutable parallel safe set search_path = '' as $$
declare
  s text;
  rest text;
  outp text := '';
  pos integer;
  m text;
  inner_txt text;
  segs text[];
  i integer;
  feat_re constant text := '(^|\s)(feat|ft|featuring)(?![A-Za-z0-9_])\.?';
  par_re constant text := '[(\[{][^)\]}]*[)\]}]';
begin
  s := regexp_replace(private.ascii_lower(p), '[''’‘`´]', '', 'g');
  -- Zagrade sa „šumom” se brišu, osim ako sadrže remix.
  rest := s;
  loop
    pos := regexp_instr(rest, par_re);
    if pos = 0 then
      outp := outp || rest;
      exit;
    end if;
    m := regexp_substr(rest, par_re);
    inner_txt := substr(m, 2, length(m) - 2);
    outp := outp || substr(rest, 1, pos - 1) ||
      case when strpos(inner_txt, 'remix') > 0 or not private.song_noise(inner_txt)
           then ' ' || inner_txt || ' ' else ' ' end;
    rest := substr(rest, pos + length(m));
  end loop;
  s := outp;
  -- „ - Official Video” i slični segmenti posle crte.
  segs := regexp_split_to_array(s, '\s[-–—|]\s');
  s := segs[1];
  for i in 2 .. coalesce(array_length(segs, 1), 1) loop
    if strpos(segs[i], 'remix') > 0 or not private.song_noise(segs[i]) then
      s := s || ' ' || segs[i];
    end if;
  end loop;
  -- „feat. X” / „ft. X” do kraja (remix posle toga ostaje).
  pos := regexp_instr(s, feat_re);
  if pos > 0 then
    m := regexp_substr(s, feat_re);
    rest := substr(s, pos + length(m));
    s := substr(s, 1, pos - 1) || case when strpos(rest, 'remix') > 0 then ' remix' else ' ' end;
  end if;
  s := btrim(regexp_replace(s, '[^a-z0-9]+', ' ', 'g'));
  return regexp_replace(s, '\s+', ' ', 'g');
end $$;

-- Ključevi pesme: Deezer ID (ako postoji) i normalizovan „izvođač|naziv”.
create function private.song_keys(p_dz bigint, p_artist text, p_title text) returns text[]
language sql immutable parallel safe set search_path = '' as $$
  select case when p_dz is not null and p_dz > 0
              then array['dz:' || p_dz::text, 't:' || private.norm_song(p_artist) || '|' || private.norm_song(p_title)]
              else array['t:' || private.norm_song(p_artist) || '|' || private.norm_song(p_title)] end;
$$;

create function private.token_profane(t text) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select t ~ '(jeb|pizd|kurc|kurv|govn|sranj|drka|peder|drolj|siptar|ustas|balij|debil|kreten|retard|lezbac|fuck|bitch|motherf|whore)'
      or t ~ '^pick(?:a|e|i|o|u|om|ama|ica|ice|ici|icu|ico|in|ina|ine|inu|etina|etine|aru|ar|ari)$'
      or t ~ '^kurac$'
      or t ~ '^supa?k(?:a|e|u|om|ovi|ove)?$'
      or t ~ '^supci?$'
      or t ~ '^cunts?$'
      or t ~ '^niga[sz]?$'
      or t ~ '^fag(?:s)?$'
      or t ~ '^(?:bul)?shit(?:s|ty|y|er|ter|head)?$';
$$;

-- true ako tekst sadrži psovku ili uvredu (latinica, ćirilica, bez kvačica, zamene karaktera).
create function private.profane(p text) returns boolean
language plpgsql immutable parallel safe set search_path = '' as $$
declare
  s text;
  raw text[];
  tokens text[] := '{}';
  run text := '';
  tok text;
  t text;
  v text;
begin
  s := translate(private.ascii_lower(p), '013457@$!€', 'oieastasie');
  s := btrim(regexp_replace(s, '[^a-z]+', ' ', 'g'));
  if s = '' then
    return false;
  end if;
  raw := string_to_array(s, ' ');
  -- Spoji nizove pojedinačnih slova: „p i c k a” → „picka”.
  foreach tok in array raw loop
    if tok = '' then
      continue;
    end if;
    if length(tok) = 1 then
      run := run || tok;
      continue;
    end if;
    if run <> '' then
      tokens := tokens || run;
      run := '';
    end if;
    tokens := tokens || tok;
  end loop;
  if run <> '' then
    tokens := tokens || run;
  end if;
  foreach tok in array tokens loop
    if tok ~ '^nigg(?:er|a|ah|az)s?$' or tok ~ '^faggots?$' then
      return true;
    end if;
    t := regexp_replace(tok, '(.)\1+', '\1', 'g');
    if private.token_profane(t) then
      return true;
    end if;
    v := replace(replace(replace(t, 'ch', 'c'), 'sh', 's'), 'zh', 'z');
    if v <> t and private.token_profane(v) then
      return true;
    end if;
  end loop;
  return false;
end $$;

-- cleanText iz logic.js: kontrolni i nevidljivi znakovi → razmak, sažmi razmake, najviše 100.
create function private.clean_text(p text) returns text
language plpgsql immutable parallel safe set search_path = '' as $$
declare s text;
begin
  if p is null or length(p) > 400 then
    return null;
  end if;
  s := regexp_replace(p, '[\u0001-\u001F\u007F-\u009F​-‏ -‮⁠-⁩﻿]', ' ', 'g');
  s := btrim(regexp_replace(s, '\s+', ' ', 'g'));
  if s = '' or length(s) > 100 then
    return null;
  end if;
  return s;
end $$;

-- Samo za test pariteta (tests/parity.mjs). Čista funkcija, bez pristupa podacima.
create function public.djz_text_probe(p_inputs text[]) returns jsonb
language sql immutable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'in', x,
    'ascii', private.ascii_lower(x),
    'norm', private.norm_song(x),
    'profane', private.profane(x),
    'clean', private.clean_text(x)
  ) order by ord), '[]'::jsonb)
  from unnest(p_inputs) with ordinality as u(x, ord)
  where cardinality(p_inputs) <= 500;
$$;
revoke execute on function public.djz_text_probe(text[]) from public, anon;
grant execute on function public.djz_text_probe(text[]) to authenticated;
