// The login server (server/auth.mjs) against the Supabase mock, with no browser:
//   node scripts/auth-test.mjs
// Sign-up, sign-in, lockout, sessions, Google (really signed ID tokens), Facebook (code flow), reset links,
// Facebook's deletion callback, the OIDC documents Supabase reads, and that the mock (standing in for Supabase's
// third-party auth) accepts the access tokens and nothing forged.
import { createHash, createHmac, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { build } from 'esbuild';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMock } from './mock-supabase.mjs';
import { authFakes, SUPA, GOOGLE_CLIENT } from './auth-fakes.mjs';
import { createAuth } from '../server/auth.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = async f => {
  const r = await build({ entryPoints: [f], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'silent' });
  return import('data:text/javascript;base64,' + Buffer.from(r.outputFiles[0].text).toString('base64'));
};
const { HELPERS } = await load(join(root, 'src/data/helpers.ts'));
const { HOUSEHOLDS } = await load(join(root, 'src/data/households.ts'));

const APP = 'https://yayamatch.test';
const mock = createMock({ helpers: HELPERS, households: HOUSEHOLDS, seedPassword: 'sample-pass-123', appUrl: APP + '/' });
mock.flags.issuer = `${APP}/api/auth`;
const fakes = authFakes(mock);
const auth = createAuth({ env: fakes.env, fetch: fakes.fetch });

let pass = 0, fail = 0;
const check = (c, msg) => { if (c) pass++; else { fail++; console.log('FAIL:', msg); } };

let jar = {};
async function call(route, { method = 'POST', body, origin = APP, cookies = jar, raw, headers = {} } = {}) {
  const h = new Headers({ host: 'yayamatch.test', ...headers });
  if (origin) h.set('origin', origin);
  const c = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  if (c) h.set('cookie', c);
  let b;
  if (raw !== undefined) { b = raw; h.set('content-type', 'application/x-www-form-urlencoded'); }
  else if (body !== undefined) { b = JSON.stringify(body); h.set('content-type', 'application/json'); }
  const res = await auth.handle(new Request(`${APP}/api/auth?route=${encodeURIComponent(route)}`, { method, headers: h, body: b }));
  for (const sc of res.headers.getSetCookie()) {
    const [kv, ...attrs] = sc.split(';');
    const [k, v] = [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)];
    if (attrs.some(a => /max-age=0/i.test(a))) delete cookies[k]; else cookies[k] = v;
  }
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}
const claims = t => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
/** Like a request to Supabase: does the mock accept this access token, and as whom? */
async function asUser(token) {
  const r = await mock.handle({ url: `${SUPA}/rest/v1/profiles?select=id,email`, method: 'GET', headers: { apikey: 'sb_publishable_test_key', authorization: `Bearer ${token}` }, body: null });
  return r.status;
}

// ---------- discovery, keys ----------
{
  const d = await call('.well-known/openid-configuration', { method: 'GET' });
  check(d.status === 200 && d.json.issuer === `${APP}/api/auth` && d.json.jwks_uri === `${APP}/api/auth/jwks`, 'OIDC discovery: issuer and jwks_uri');
  check(d.json.id_token_signing_alg_values_supported?.includes('ES256'), 'discovery says ES256');
  const k = await call('jwks', { method: 'GET' });
  check(k.status === 200 && k.json.keys.length === 1 && k.json.keys[0].kty === 'EC' && k.json.keys[0].kid && !('d' in k.json.keys[0]), 'JWKS: one public EC key, no private part');
  check(/max-age=300/.test(k.headers.get('cache-control')), 'JWKS cacheable');
  const p = await call('providers', { method: 'GET' });
  check(p.json.email && p.json.google && !p.json.facebook && p.json.reset && p.json.ready, 'providers: email, Google, reset on; Facebook off until its app is set');
}

// ---------- sign-up ----------
{
  check((await call('signup', { body: { email: 'nina@example.com', password: 'longenough1' }, origin: 'https://evil.example' })).status === 403, 'POST from another site is refused');
  check((await call('signup', { body: { email: 'nina@example.com', password: 'longenough1' }, origin: null })).status === 403, 'POST without Origin is refused');
  check((await call('signup', { body: { email: 'not-an-email', password: 'longenough1' } })).json?.error === 'bad_email', 'sign-up: bad email');
  check((await call('signup', { body: { email: 'nina@example.com', password: 'short' } })).json?.error === 'weak_password', 'sign-up: short password');
  jar = {};
  const r = await call('signup', { body: { email: ' Nina@Example.com ', password: 'longenough1', name: 'Nina' } });
  check(r.status === 200 && r.json.access_token && r.json.created === true && r.json.user.email === 'nina@example.com', 'sign-up: signed in at once, email normalised');
  const c = claims(r.json.access_token);
  check(c.iss === `${APP}/api/auth` && c.role === 'authenticated' && c.aud === 'authenticated' && c.sub === r.json.user.id && c.exp - c.iat === 3600, 'access token claims');
  check(JSON.parse(Buffer.from(r.json.access_token.split('.')[0], 'base64url')).kid, 'access token names its key (kid)');
  check(!!jar.ym_session, 'session cookie set');
  const sc = r.headers.getSetCookie().join(' ');
  check(/HttpOnly/.test(sc) && /Secure/.test(sc) && /SameSite=Lax/.test(sc) && /Path=\/api\/auth/.test(sc), 'session cookie: HttpOnly, Secure, SameSite=Lax, only sent to /api/auth');
  check(mock.prof(r.json.user.id)?.email === 'nina@example.com' && mock.prof(r.json.user.id)?.display_name === 'Nina', 'profile made with the account');
  check(await asUser(r.json.access_token) === 200, 'Supabase (mock) accepts the access token');
  const forged = r.json.access_token.slice(0, -4) + (r.json.access_token.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  check(await asUser(forged) === 401, 'a tampered token is refused');
  {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const [h, p] = r.json.access_token.split('.');
    const sig = cryptoSign('sha256', Buffer.from(`${h}.${p}`), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    check(await asUser(`${h}.${p}.${sig}`) === 401, 'a token signed with another key is refused');
  }
  const dup = await call('signup', { body: { email: 'nina@example.com', password: 'longenough2' }, cookies: {} });
  check(dup.status === 409 && dup.json.error === 'email_taken' && dup.json.has_password === true, 'sign-up: email already has an account');
}

// ---------- sign-in, refresh, sign-out ----------
{
  jar = {};
  const bad = await call('login', { body: { email: 'nina@example.com', password: 'nope-nope' } });
  check(bad.status === 401 && bad.json.error === 'wrong' && !jar.ym_session, 'sign-in: wrong password');
  check((await call('login', { body: { email: 'nobody@example.com', password: 'whatever1' } })).json.error === 'wrong', 'sign-in: unknown email answers the same');
  const ok = await call('login', { body: { email: 'NINA@example.com', password: 'longenough1' } });
  check(ok.status === 200 && ok.json.user.email === 'nina@example.com' && jar.ym_session, 'sign-in: right password');
  const rf = await call('refresh');
  check(rf.status === 200 && rf.json.access_token && rf.json.user.id === ok.json.user.id, 'refresh: new access token from the cookie');
  check(await asUser(rf.json.access_token) === 200, 'refreshed token accepted');
  check((await call('refresh', { cookies: {} })).status === 401, 'refresh without a cookie: 401');
  const cookieBefore = jar.ym_session;
  await call('logout');
  check(!jar.ym_session, 'logout clears the cookie');
  check((await call('refresh', { cookies: { ym_session: cookieBefore } })).status === 401, 'logout ends the session on the server too');
  // sample accounts (bcrypt-migrated passwords in real life) sign in the same way
  check((await call('login', { body: { email: 'santos.seed@example.com', password: 'sample-pass-123' }, cookies: {} })).status === 200, 'existing account with a password signs in');
}

// ---------- lockout ----------
{
  await call('signup', { body: { email: 'lock@example.com', password: 'rightpass1' }, cookies: {} });
  for (let i = 0; i < 10; i++) await call('login', { body: { email: 'lock@example.com', password: 'wrongpass' + i }, cookies: {} });
  const l = await call('login', { body: { email: 'lock@example.com', password: 'rightpass1' }, cookies: {} });
  check(l.status === 429 && l.json.error === 'locked', '10 wrong passwords lock the account for a while');
}

// ---------- rate limit ----------
{
  let last;
  for (let i = 0; i < 11; i++) last = await call('signup', { body: { email: `bulk${i}@example.com`, password: 'longenough1' }, cookies: {}, headers: { 'x-real-ip': '203.0.113.9' } });
  check(last.status === 429 && last.json.error === 'too_many', 'sign-up: 10 an hour from one address');
}

// ---------- Google ----------
{
  const nonce = 'raw-nonce-123';
  const hashed = createHash('sha256').update(nonce).digest('hex');
  const now = Math.floor(Date.now() / 1000);
  const base = { iss: 'https://accounts.google.com', aud: GOOGLE_CLIENT, sub: 'g-777', email: 'gina@example.com', email_verified: true, name: 'Gina', nonce: hashed, iat: now, exp: now + 600 };
  check((await call('google', { body: { credential: fakes.google.sign(base), nonce: 'other' }, cookies: {} })).json.error === 'google_nonce', 'Google: nonce must match');
  check((await call('google', { body: { credential: fakes.google.sign({ ...base, aud: 'someone-else' }), nonce }, cookies: {} })).json.error === 'google_audience', 'Google: audience must be our Client ID');
  check((await call('google', { body: { credential: fakes.google.sign({ ...base, exp: now - 3600 }), nonce }, cookies: {} })).json.error === 'google_expired', 'Google: expired token');
  check((await call('google', { body: { credential: fakes.google.sign({ ...base, iss: 'https://evil.example' }), nonce }, cookies: {} })).json.error === 'google_token', 'Google: wrong issuer');
  const unsigned = fakes.google.sign(base).split('.').slice(0, 2).join('.') + '.c2ln';
  check((await call('google', { body: { credential: unsigned, nonce }, cookies: {} })).json.error === 'google_token', 'Google: bad signature');
  jar = {};
  const g = await call('google', { body: { credential: fakes.google.sign(base), nonce } });
  check(g.status === 200 && g.json.created && g.json.user.email === 'gina@example.com' && jar.ym_session, 'Google: new account, signed in');
  const again = await call('google', { body: { credential: fakes.google.sign(base), nonce }, cookies: {} });
  check(again.json.user.id === g.json.user.id && !again.json.created, 'Google: same person, same account');
  const nopw = await call('login', { body: { email: 'gina@example.com', password: 'anything1' }, cookies: {} });
  check(nopw.json.error === 'no_password' && nopw.json.providers.includes('google'), 'email sign-in on a Google-only account says to use Google');

  // someone made an account with Ivy's email and a password (no confirmation email); Ivy then signs in with Google
  const squat = await call('signup', { body: { email: 'ivy@example.com', password: 'squatter1' }, cookies: {} });
  const squatJar = {};
  await call('login', { body: { email: 'ivy@example.com', password: 'squatter1' }, cookies: squatJar });
  const ivy = await call('google', { body: { credential: fakes.google.sign({ ...base, sub: 'g-ivy', email: 'ivy@example.com' }), nonce }, cookies: {} });
  check(ivy.json.user.id === squat.json.user.id, 'Google with a proved email takes over the unproved account');
  check((await call('login', { body: { email: 'ivy@example.com', password: 'squatter1' }, cookies: {} })).json.error === 'no_password', '…and the old password no longer works');
  check((await call('refresh', { cookies: squatJar })).status === 401, '…and the old sessions are ended');
  // an unverified Google email never links to an existing account
  const unv = await call('google', { body: { credential: fakes.google.sign({ ...base, sub: 'g-unv', email: 'nina@example.com', email_verified: false }), nonce }, cookies: {} });
  check(unv.json.created && unv.json.user.email === null, 'unverified Google email: a separate account, no email taken');
}

// ---------- Facebook ----------
{
  const off = await call('facebook', { method: 'GET', cookies: {} });
  check(off.status === 302 && off.headers.get('location').includes('auth_error=facebook_off'), 'Facebook not set up: back to the app with a message');
  fakes.env.FACEBOOK_APP_ID = '1234567890';
  fakes.env.FACEBOOK_APP_SECRET = 'fb-secret';
  jar = {};
  const start = await call('facebook', { method: 'GET' });
  const loc = new URL(start.headers.get('location'));
  check(start.status === 302 && loc.origin === 'https://www.facebook.com' && loc.pathname.endsWith('/dialog/oauth'), 'Facebook: goes to the login dialog');
  check(loc.searchParams.get('client_id') === '1234567890' && loc.searchParams.get('redirect_uri') === `${APP}/api/auth/facebook/callback` && /email/.test(loc.searchParams.get('scope')), 'Facebook: our app id, callback and email scope');
  check(jar.ym_fb && jar.ym_fb === loc.searchParams.get('state'), 'Facebook: state kept in a cookie');
  const backUrl = new URL(fakes.facebookDialog(loc.toString()));
  // wrong state (e.g. a link someone else started) is refused
  const forgedState = await call(`facebook/callback`, { method: 'GET', cookies: { ym_fb: 'other' }, raw: undefined, headers: {} , origin: null,
  }).catch(() => null);
  check(forgedState?.status === 302 && /auth_error=facebook_state/.test(forgedState.headers.get('location')), 'Facebook: callback without a matching state is refused');
  const cb = await auth.handle(new Request(`${APP}/api/auth?route=facebook%2Fcallback&${backUrl.searchParams}`, { headers: { host: 'yayamatch.test', cookie: `ym_fb=${jar.ym_fb}` } }));
  const to = new URL(cb.headers.get('location'));
  const set = cb.headers.getSetCookie();
  check(cb.status === 302 && to.origin === APP && to.searchParams.get('signin') === 'facebook' && to.hash === '#welcome', 'Facebook: back in the app, signed in');
  check(set.some(c => c.startsWith('ym_session=') && !/Max-Age=0/.test(c)) && set.some(c => c.startsWith('ym_fb=;')), 'Facebook: session cookie set, state cookie cleared');
  const sid = set.find(c => c.startsWith('ym_session=')).split(';')[0].split('=')[1];
  const rf = await call('refresh', { cookies: { ym_session: sid } });
  check(rf.status === 200 && rf.json.user.email === 'fe.fb@example.com', 'Facebook: the session works');
  check(fakes.fb.calls.some(p => p.endsWith('/me')), 'Facebook: profile read with appsecret_proof');
  const cancel = await auth.handle(new Request(`${APP}/api/auth?route=facebook%2Fcallback&error=access_denied`, { headers: { host: 'yayamatch.test' } }));
  check(/auth_error=facebook_cancelled/.test(cancel.headers.get('location')), 'Facebook: cancelled at Facebook');

  // Meta's data-deletion callback
  const payload = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', user_id: 'fb-1001', issued_at: Math.floor(Date.now() / 1000) })).toString('base64url');
  const sig = createHmac('sha256', 'fb-secret').update(payload).digest('base64url');
  check((await call('facebook/deletion', { raw: `signed_request=${'x' + sig.slice(1)}.${payload}`, origin: null })).status === 400, 'deletion: bad signature refused');
  const del = await call('facebook/deletion', { raw: `signed_request=${sig}.${payload}`, origin: null });
  check(del.status === 200 && del.json.confirmation_code && del.json.url.includes('deletion-status'), 'deletion: confirmation code and status URL');
  check(!mock.L.identities.has('facebook:fb-1001'), 'deletion: the Facebook link is gone');
  const st = await call(`facebook/deletion-status`, { method: 'GET', origin: null, cookies: {} });
  check(st.status === 404, 'deletion status without a code');
  const st2 = await auth.handle(new Request(`${APP}/api/auth?route=facebook%2Fdeletion-status&code=${del.json.confirmation_code}`, { headers: { host: 'yayamatch.test' } }));
  check(st2.status === 200 && (await st2.text()).includes('deleted'), 'deletion status page');
}

// ---------- forgot / reset ----------
{
  check((await call('forgot', { body: { email: 'nobody@example.com' }, cookies: {} })).json.sent === true && fakes.emails.length === 0, 'forgot: same answer for an unknown email, nothing sent');
  const f = await call('forgot', { body: { email: 'nina@example.com', lang: 'tl' }, cookies: {} });
  const mail = fakes.emails.at(-1);
  check(f.json.sent && mail?.to?.[0] === 'nina@example.com' && /I-reset/.test(mail.subject), 'forgot: email sent, in Tagalog');
  check(!/verified|safe|trusted|guaranteed/i.test(mail.html + mail.text), 'reset email copy rules');
  const link = /href="([^"]+)"/.exec(mail.html)[1];
  const lu = new URL(link);
  check(lu.origin === APP && lu.hash === '#auth-reset' && lu.searchParams.get('reset'), 'reset link goes to this app');
  const token = lu.searchParams.get('reset');
  const oldJar = {};
  await call('login', { body: { email: 'nina@example.com', password: 'longenough1' }, cookies: oldJar });
  check((await call('reset', { body: { token, password: 'short' }, cookies: {} })).json.error === 'weak_password', 'reset: short password');
  jar = {};
  const r = await call('reset', { body: { token, password: 'brandnew123' } });
  check(r.status === 200 && r.json.user.email === 'nina@example.com' && jar.ym_session, 'reset: new password set, signed in');
  check((await call('reset', { body: { token, password: 'another123' }, cookies: {} })).json.error === 'invalid', 'reset link works once');
  check((await call('login', { body: { email: 'nina@example.com', password: 'brandnew123' }, cookies: {} })).status === 200, 'new password works');
  check((await call('login', { body: { email: 'nina@example.com', password: 'longenough1' }, cookies: {} })).status === 401, 'old password does not');
  check((await call('refresh', { cookies: oldJar })).status === 401, 'reset ends the other sessions');
  fakes.env.RESEND_API_KEY = '';
  check((await call('forgot', { body: { email: 'nina@example.com' }, cookies: {} })).json.error === 'reset_off', 'forgot without Resend: says it is off');
}

// ---------- not configured ----------
{
  const bare = createAuth({ env: {}, fetch: fakes.fetch });
  const r = await bare.handle(new Request(`${APP}/api/auth?route=login`, { method: 'POST', headers: { host: 'yayamatch.test', origin: APP, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.co', password: 'x' }) }));
  check(r.status === 503 && (await r.json()).error === 'not_configured', 'no secret key: 503 not_configured');
  const nf = await auth.handle(new Request(`${APP}/api/auth/nothing-here`, { headers: { host: 'yayamatch.test' } }));
  check(nf.status === 404, 'unknown route: 404');
  const viaPath = await auth.handle(new Request(`${APP}/api/auth/providers`, { headers: { host: 'yayamatch.test' } }));
  check(viaPath.status === 200, 'routes also read from the path (no rewrite)');
}

console.log(`\n${pass} checks passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
