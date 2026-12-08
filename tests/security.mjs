// tests/security.mjs — RLS i bezbednost, kao različiti korisnici, na TEST Supabase projektu.
// Pokretanje: node tests/security.mjs
//
// Pravi privremene organizacije A i B, DJ-eve, admina organizacije A, super admina i goste,
// pa dokazuje (prompt, 3.4):
//  * gost ne čita drugi nastup, drugu organizaciju, kupone, audit ni admin podatke;
//  * DJ organizacije A ne vidi ništa od organizacije B;
//  * anonimni korisnik ne može da postane super admin (metapodaci, direktan upis, čak ni red u super_admins);
//  * direktan insert/update/delete mimo RPC-a ne prolazi;
//  * kupon organizacije A ne radi na nastupu organizacije B; dva istovremena iskorišćavanja → tačno jedan uspeh;
//  * code_hash se ne može pročitati ni kao super admin.
// Na kraju briše sve što je napravio (samo na test projektu).
import { testEnv, sql, anonUser, passwordUser, noUser, rnd } from './sbtest.mjs';

const t = testEnv();
const RUN = rnd(6).toLowerCase();
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${!ok && detail ? `\n     ${detail}` : ''}`);
}
const brief = (r) => `${r.status} ${JSON.stringify(r.data).slice(0, 220)}`;
const denied = (r) => !r.ok || (Array.isArray(r.data) && r.data.length === 0);
const empty = (r) => r.ok && Array.isArray(r.data) && r.data.length === 0;

async function signupUser(label) {
  const email = `djz-${RUN}-${label}@example.com`;
  const password = rnd(24);
  const res = await fetch(`${t.url}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: t.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const d = await res.json().catch(() => null);
  if (!d || !(d.user || d.id)) throw new Error(`Registracija test naloga nije uspela (${res.status}). Na test projektu uključi email signup i isključi potvrdu mejla.`);
  return passwordUser(email, password);
}

const created = { orgs: [], users: [] };

async function cleanup() {
  const orgList = created.orgs.map((x) => `'${x}'`).join(',');
  const userList = created.users.map((x) => `'${x}'`).join(',');
  if (orgList) {
    await sql(`
      delete from public.votes where request_id in (select r.id from public.requests r join public.sessions s on s.id = r.session_id where s.org_id in (${orgList}));
      delete from public.coupon_attempts where org_id in (${orgList});
      update public.coupons set redeemed_request_id = null, redeemed_session_id = null where org_id in (${orgList});
      update public.sessions set now_playing_id = null where org_id in (${orgList});
      delete from public.requests where session_id in (select id from public.sessions where org_id in (${orgList}));
      delete from public.guest_presence where session_id in (select id from public.sessions where org_id in (${orgList}));
      delete from public.bans where org_id in (${orgList});
      delete from public.events where org_id in (${orgList});
      delete from public.coupons where org_id in (${orgList});
      delete from public.coupon_batches where org_id in (${orgList});
      delete from public.sessions where org_id in (${orgList});
      delete from public.org_members where org_id in (${orgList});
      delete from public.locations where org_id in (${orgList});
      delete from public.org_themes where org_id in (${orgList});
      delete from public.org_slug_redirects where org_id in (${orgList});
      delete from public.organizations where id in (${orgList});`);
  }
  if (userList) {
    await sql(`delete from public.admin_audit_log where actor in (${userList});
               delete from public.super_admins where user_id in (${userList});
               delete from auth.users where id in (${userList});`);
  }
}

async function main() {
  // ---- Priprema ------------------------------------------------------------
  const sa = await signupUser('admin');
  const djA = await signupUser('dja');
  const djB = await signupUser('djb');
  const oaA = await signupUser('orgadmina');
  created.users.push(sa.uid, djA.uid, djB.uid, oaA.uid);
  await sql(`insert into public.super_admins (user_id) values ('${sa.uid}')`);

  const mk = async (slug, name, prefix) => {
    const r = await sa.rpc('admin_org_save', { p_id: null, p_name: name, p_slug: slug, p_prefix: prefix });
    if (!r.ok || !r.data.ok) throw new Error(`admin_org_save: ${brief(r)}`);
    created.orgs.push(r.data.id);
    return r.data.id;
  };
  const orgA = await mk(`t-${RUN}-a`, `Test A ${RUN}`, 'TA');
  const orgB = await mk(`t-${RUN}-b`, `Test B ${RUN}`, 'TB');
  const locA = (await sa.rpc('admin_location_save', { p_org: orgA, p_id: null, p_name: 'Klub A', p_slug: 'klub-a', p_address: null, p_active: true })).data.id;
  const locB = (await sa.rpc('admin_location_save', { p_org: orgB, p_id: null, p_name: 'Klub B', p_slug: 'klub-b', p_address: null, p_active: true })).data.id;
  await sql(`insert into public.dj_profiles (user_id, display_name) values
               ('${djA.uid}', 'DJ A'), ('${djB.uid}', 'DJ B'), ('${oaA.uid}', 'Org admin A')`);
  for (const [org, u, role] of [[orgA, djA.uid, 'dj'], [orgB, djB.uid, 'dj'], [orgA, oaA.uid, 'org_admin']]) {
    const r = await sa.rpc('admin_member_set', { p_org: org, p_user: u, p_role: role });
    if (!r.ok || !r.data.ok) throw new Error(`admin_member_set: ${brief(r)}`);
  }

  const startA = await djA.rpc('dj_start', { p_org: orgA, p_location: locA, p_title: 'Nastup A' });
  const startB = await djB.rpc('dj_start', { p_org: orgB, p_location: locB, p_title: 'Nastup B' });
  check('DJ A pokreće nastup u svojoj organizaciji', startA.ok && startA.data.ok, brief(startA));
  check('DJ B pokreće nastup u svojoj organizaciji', startB.ok && startB.data.ok, brief(startB));
  const sA = startA.data.session;
  const sB = startB.data.session;

  const g1 = await anonUser();
  const g2 = await anonUser();
  const g3 = await anonUser();
  created.users.push(g1.uid, g2.uid, g3.uid);
  const prop = await g1.rpc('guest_propose', { p_session: sA, p_song: { artist: 'Bajaga', title: 'Moji drugovi' }, p_table: 3 });
  check('gost predlaže pesmu kroz RPC', prop.ok && prop.data.ok, brief(prop));
  await g2.rpc('guest_propose', { p_session: sB, p_song: { artist: 'Ceca', title: 'Kukavica' }, p_table: 1 });

  // ---- Gost ----------------------------------------------------------------
  const TABLES = ['organizations', 'org_slug_redirects', 'org_themes', 'locations', 'dj_profiles', 'org_members', 'super_admins',
    'sessions', 'requests', 'votes', 'bans', 'guest_presence', 'coupon_batches', 'coupons', 'coupon_attempts', 'events', 'admin_audit_log'];
  for (const tbl of TABLES) {
    const r = await g1.select(tbl, 'select=*&limit=5');
    check(`gost ne čita tabelu ${tbl}`, denied(r), brief(r));
  }
  for (const tbl of ['sessions', 'requests', 'coupons', 'admin_audit_log', 'super_admins']) {
    const r = await noUser().select(tbl, 'select=*&limit=5');
    check(`bez prijave nema čitanja: ${tbl}`, denied(r), brief(r));
  }
  for (const [fn, args] of [
    ['admin_live', {}], ['admin_sessions', {}], ['admin_session', { p_session: sA }], ['admin_orgs', {}], ['admin_djs', {}],
    ['admin_audit', {}], ['admin_coupon_batches', {}], ['dj_state', { p_session: sA }], ['dj_action', { p_session: sA, p_action: 'end', p_args: {} }],
  ]) {
    const r = await g1.rpc(fn, args);
    check(`gost ne može ${fn}`, !r.ok || (r.data && r.data.ok === false), brief(r));
  }
  const g1pub = await g1.rpc('session_pub', { p_session: sB });
  check('gost vidi samo javno stanje (session_pub) bez guest_id', g1pub.ok && !JSON.stringify(g1pub.data).includes(g2.uid), brief(g1pub));

  // Kanal završenog nastupa: posle kraja gost ne sme da sluša.
  const canLive = await g1.rpc('djz_can_listen', { p_topic: `s:${sA}` });
  check('gost sme da sluša aktivan nastup', canLive.ok && canLive.data === true, brief(canLive));
  const canBad = await g1.rpc('djz_can_listen', { p_topic: 'admin' });
  check('gost ne sluša proizvoljne kanale', canBad.ok && canBad.data === false, brief(canBad));

  // ---- Direktni upisi mimo RPC-a ---------------------------------------------
  const writers = [['gost', g1], ['DJ A', djA], ['super admin', sa]];
  for (const [label, u] of writers) {
    const tries = [
      ['insert requests', await u.insert('requests', { session_id: sA, keys: ['t:x|y'], artist: 'x', title: 'y', guest_id: u.uid })],
      ['insert votes', await u.insert('votes', { request_id: 1, guest_id: u.uid })],
      ['insert sessions', await u.insert('sessions', { org_id: orgA, dj_user_id: u.uid, title: 'x', status: 'live' })],
      ['insert organizations', await u.insert('organizations', { slug: `x-${RUN}`, name: 'x', code_prefix: 'XX' })],
      ['insert super_admins', await u.insert('super_admins', { user_id: u.uid })],
      ['insert coupons', await u.insert('coupons', { serial: 'TA-999999', org_id: orgA })],
      ['update sessions', await u.update('sessions', `id=eq.${sA}`, { status: 'ended' })],
      ['update requests', await u.update('requests', `session_id=eq.${sA}`, { status: 'played' })],
      ['delete requests', await u.del('requests', `session_id=eq.${sA}`)],
      ['update dj_profiles', await u.update('dj_profiles', `user_id=eq.${djA.uid}`, { status: 'blocked' })],
      ['insert admin_audit_log', await u.insert('admin_audit_log', { actor: u.uid, action: 'x', target_type: 'x' })],
    ];
    for (const [what, r] of tries) check(`${label}: ${what} ne prolazi`, denied(r), brief(r));
  }
  const still = await sql(`select status from public.sessions where id = '${sA}'`);
  check('nastup A je i dalje uživo posle pokušaja upisa', still[0] && still[0].status === 'live', JSON.stringify(still));

  // ---- Anonimni → super admin? ----------------------------------------------
  const meta = await fetch(`${t.url}/auth/v1/user`, {
    method: 'PUT',
    headers: { apikey: t.key, Authorization: `Bearer ${g3.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: { role: 'super_admin', is_super_admin: true, super_admin: true } }),
  });
  await meta.text();
  const afterMeta = await g3.rpc('admin_live', {});
  check('anonimni sa izmenjenim metapodacima nije admin', !afterMeta.ok, brief(afterMeta));
  const isSa = await g3.rpc('is_super_admin', {});
  check('is_super_admin() je false za anonimnog', isSa.ok && isSa.data === false, brief(isSa));
  // Čak i kad bi anonimni nekako dospeo u super_admins, is_anonymous ga blokira.
  await sql(`insert into public.super_admins (user_id) values ('${g3.uid}')`);
  const forced = await g3.rpc('admin_live', {});
  check('anonimni ni sa redom u super_admins nije admin', !forced.ok, brief(forced));
  const forced2 = await g3.rpc('is_super_admin', {});
  check('is_super_admin() i dalje false za anonimnog', forced2.ok && forced2.data === false, brief(forced2));
  await sql(`delete from public.super_admins where user_id = '${g3.uid}'`);
  const fnUsers = await fetch(`${t.url}/functions/v1/admin-users`, {
    method: 'POST',
    headers: { apikey: t.key, Authorization: `Bearer ${g3.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'create', email: `x-${RUN}@example.com`, name: 'Xx' }),
  });
  const fnBody = await fnUsers.text();
  check('anonimni ne može da pravi naloge (admin-users)', fnUsers.status === 401 || fnUsers.status === 403 || fnUsers.status === 404, `${fnUsers.status} ${fnBody.slice(0, 120)}`);
  const fnDj = await fetch(`${t.url}/functions/v1/admin-users`, {
    method: 'POST',
    headers: { apikey: t.key, Authorization: `Bearer ${djA.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'reset', userId: djB.uid }),
  });
  await fnDj.text();
  check('DJ ne može da menja tuđu lozinku (admin-users)', fnDj.status === 403 || fnDj.status === 401 || fnDj.status === 404, String(fnDj.status));

  // Super admin pravi DJ nalog kroz funkciju; DJ se prijavljuje; nova lozinka poništava staru.
  const fnCall = async (who, body) => {
    const res = await fetch(`${t.url}/functions/v1/admin-users`, {
      method: 'POST',
      headers: { apikey: t.key, Authorization: `Bearer ${who.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const newEmail = `djz-${RUN}-novi@example.com`;
  const mkDj = await fnCall(sa, { action: 'create', email: newEmail, name: 'Novi DJ', org: orgA });
  const mkOk = mkDj.status === 200 && mkDj.data && mkDj.data.ok && typeof mkDj.data.password === 'string' && mkDj.data.password.length >= 12;
  check('super admin pravi DJ nalog (admin-users)', mkOk, `${mkDj.status} ${JSON.stringify(mkDj.data && { ...mkDj.data, password: undefined })}`);
  if (mkOk) {
    created.users.push(mkDj.data.userId);
    const dup = await fnCall(sa, { action: 'create', email: newEmail, name: 'Duplikat' });
    check('isti mejl ne može dvaput (admin-users)', dup.status === 409, String(dup.status));
    const newDj = await passwordUser(newEmail, mkDj.data.password);
    const newSess = await newDj.select('organizations', 'select=id');
    check('novi DJ vidi svoju organizaciju', newSess.ok && newSess.data.some((x) => x.id === orgA) && newSess.data.every((x) => x.id !== orgB), brief(newSess));
    const rs = await fnCall(sa, { action: 'reset', userId: mkDj.data.userId });
    check('super admin daje novu lozinku (admin-users)', rs.status === 200 && rs.data && rs.data.ok && rs.data.password !== mkDj.data.password, String(rs.status));
    let oldWorks = true;
    try {
      await passwordUser(newEmail, mkDj.data.password);
    } catch (e) {
      oldWorks = false;
    }
    check('stara lozinka više ne radi', !oldWorks);
    const rsAdmin = await fnCall(sa, { action: 'reset', userId: sa.uid });
    check('lozinka super admina se ne menja kroz funkciju', rsAdmin.status === 403 || rsAdmin.status === 404, String(rsAdmin.status));
  }

  // ---- DJ A ne vidi organizaciju B ---------------------------------------------
  const djaSessions = await djA.select('sessions', 'select=id,org_id');
  check('DJ A vidi samo nastupe organizacije A', djaSessions.ok && djaSessions.data.length >= 1 && djaSessions.data.every((x) => x.org_id === orgA), brief(djaSessions));
  const djaReqB = await djA.select('requests', `select=id&session_id=eq.${sB}`);
  check('DJ A ne vidi predloge nastupa B', empty(djaReqB), brief(djaReqB));
  const djaOrgs = await djA.select('organizations', 'select=id');
  check('DJ A vidi samo organizaciju A', djaOrgs.ok && djaOrgs.data.every((x) => x.id === orgA), brief(djaOrgs));
  const djaLocs = await djA.select('locations', 'select=id,org_id');
  check('DJ A ne vidi lokacije B', djaLocs.ok && djaLocs.data.every((x) => x.org_id === orgA), brief(djaLocs));
  const djaMembers = await djA.select('org_members', 'select=org_id,user_id');
  check('DJ A ne vidi članove B', djaMembers.ok && djaMembers.data.every((x) => x.org_id === orgA), brief(djaMembers));
  const djaState = await djA.rpc('dj_state', { p_session: sB });
  check('DJ A ne može dj_state nastupa B', !djaState.ok, brief(djaState));
  const djaAct = await djA.rpc('dj_action', { p_session: sB, p_action: 'end', p_args: {} });
  check('DJ A ne može da završi nastup B', !djaAct.ok, brief(djaAct));
  const djaStartB = await djA.rpc('dj_start', { p_org: orgB, p_location: locB, p_title: 'Upad' });
  check('DJ A ne može da pokrene nastup u B', !djaStartB.ok || djaStartB.data.ok === false, brief(djaStartB));
  const djaCoupons = await djA.select('coupons', 'select=id');
  check('DJ (nije org admin) ne vidi kupone', empty(djaCoupons), brief(djaCoupons));
  const djaAdmin = await djA.rpc('admin_orgs', {});
  check('DJ ne može admin_orgs', !djaAdmin.ok, brief(djaAdmin));
  const second = await djA.rpc('dj_start', { p_org: orgA, p_location: locA, p_title: 'Drugi' });
  check('DJ ne može dva nastupa uživo istovremeno', second.ok && second.data.ok === false, brief(second));

  // ---- Org admin A ----------------------------------------------------------------
  const oaSessions = await oaA.select('sessions', 'select=id,org_id');
  check('admin organizacije A vidi samo A', oaSessions.ok && oaSessions.data.every((x) => x.org_id === orgA), brief(oaSessions));
  const oaEventsB = await oaA.select('events', `select=id&org_id=eq.${orgB}`);
  check('admin organizacije A ne vidi događaje B', empty(oaEventsB), brief(oaEventsB));

  // ---- Kuponi ---------------------------------------------------------------------
  const batchA = await sa.rpc('admin_coupon_batch_create', { p_org: orgA, p_name: 'Test', p_size: 3, p_expires: null });
  check('super admin pravi seriju kupona', batchA.ok && batchA.data.ok && batchA.data.coupons.length === 3, brief(batchA));
  const [c1, c2, c3] = batchA.data.coupons.map((c) => c.code);
  const hashRead = await sa.select('coupons', 'select=code_hash&limit=1');
  check('code_hash ne može da se pročita ni kao super admin', !hashRead.ok, brief(hashRead));
  const oaHash = await oaA.select('coupons', 'select=code_hash&limit=1');
  check('code_hash ne može da pročita admin organizacije', !oaHash.ok, brief(oaHash));
  const oaCoupons = await oaA.select('coupons', 'select=id,serial,org_id');
  check('admin organizacije A vidi kupone A (bez koda)', oaCoupons.ok && oaCoupons.data.length === 3 && oaCoupons.data.every((x) => x.org_id === orgA), brief(oaCoupons));

  const cross = await g2.rpc('guest_redeem', { p_session: sB, p_code: c1, p_ded: 'none', p_item: null, p_song: { artist: 'Zdravko Čolić', title: 'Ti si mi u krvi' }, p_table: 2 });
  check('kupon organizacije A ne radi na nastupu B', cross.ok && cross.data.ok === false && /važi samo/.test(cross.data.msg), brief(cross));
  const own = await g1.rpc('guest_redeem', { p_session: sA, p_code: c1, p_ded: 'none', p_item: null, p_song: { artist: 'Riblja Čorba', title: 'Lutka sa naslovne strane' }, p_table: 3 });
  check('kupon radi na nastupu svoje organizacije', own.ok && own.data.ok === true, brief(own));
  const again = await g2.rpc('guest_redeem', { p_session: sA, p_code: c1, p_ded: 'none', p_item: null, p_song: { artist: 'Ceca', title: 'Beograd' }, p_table: 2 });
  check('isti kupon ne radi dvaput', again.ok && again.data.ok === false && /iskorišćen/.test(again.data.msg), brief(again));

  // Dva istovremena iskorišćavanja istog koda: tačno jedan uspeh.
  const gx = await anonUser();
  const gy = await anonUser();
  created.users.push(gx.uid, gy.uid);
  const [rx, ry] = await Promise.all([
    gx.rpc('guest_redeem', { p_session: sA, p_code: c2, p_ded: 'none', p_item: null, p_song: { artist: 'EKV', title: 'Krug' }, p_table: 4 }),
    gy.rpc('guest_redeem', { p_session: sA, p_code: c2, p_ded: 'none', p_item: null, p_song: { artist: 'Partibrejkers', title: 'Hoću da znam' }, p_table: 5 }),
  ]);
  const wins = [rx, ry].filter((r) => r.ok && r.data && r.data.ok === true).length;
  check('dva istovremena iskorišćavanja → tačno jedan uspeh', wins === 1, `${brief(rx)} | ${brief(ry)}`);

  // Pogađanje: 5 pogrešnih u 10 min → blokada (i pravi kod tada ne prolazi).
  const gz = await anonUser();
  created.users.push(gz.uid);
  const wrong = [];
  for (let i = 0; i < 5; i++) {
    wrong.push(await gz.rpc('guest_redeem', { p_session: sA, p_code: 'AAAA2222', p_ded: 'none', p_item: null, p_song: { artist: 'X', title: `Y${i}` }, p_table: 6 }));
  }
  check('pogrešan kod daje „Pogrešan kod”', wrong.every((r) => r.ok && r.data.ok === false && /^Pogrešan kod/.test(r.data.msg)), wrong.map(brief).join(' | '));
  const blocked = await gz.rpc('guest_redeem', { p_session: sA, p_code: c3, p_ded: 'none', p_item: null, p_song: { artist: 'Disciplina Kičme', title: 'Ja imam šarene oči' }, p_table: 6 });
  check('posle 5 pogrešnih pokušaja gost je blokiran (i pravi kod ne prolazi)', blocked.ok && blocked.data.ok === false && /blokiran/.test(blocked.data.msg), brief(blocked));

  // Poništen kupon ne radi.
  await sa.rpc('admin_coupon_void', { p_coupon: null, p_batch: batchA.data.batch });
  const voided = await g3.rpc('guest_redeem', { p_session: sA, p_code: c3, p_ded: 'none', p_item: null, p_song: { artist: 'Električni Orgazam', title: 'Igra rokenrol cela Jugoslavija' }, p_table: 7 });
  check('poništen kupon ne radi', voided.ok && voided.data.ok === false && /poništen/.test(voided.data.msg), brief(voided));

  // ---- Posle kraja nastupa ------------------------------------------------------------
  await djA.rpc('dj_action', { p_session: sA, p_action: 'end', p_args: {} });
  const canEnded = await g1.rpc('djz_can_listen', { p_topic: `s:${sA}` });
  check('gost ne sluša kanal završenog nastupa', canEnded.ok && canEnded.data === false, brief(canEnded));
  const propEnded = await g1.rpc('guest_propose', { p_session: sA, p_song: { artist: 'Van Gogh', title: 'Neko te ima' }, p_table: 3 });
  check('predlog na završenom nastupu ne prolazi', propEnded.ok && propEnded.data.ok === false, brief(propEnded));
  const djaCan = await djA.rpc('djz_can_listen', { p_topic: `s:${sA}` });
  check('DJ i posle kraja sluša svoj nastup (istorija)', djaCan.ok && djaCan.data === true, brief(djaCan));
}

try {
  await main();
} catch (e) {
  check('test je završen bez izuzetka', false, e.message);
} finally {
  try {
    await cleanup();
  } catch (e) {
    console.log(`Čišćenje nije uspelo: ${e.message}`);
  }
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\nBezbednost: ${results.length - failed}/${results.length} prošlo.`);
process.exit(failed ? 1 : 0);
