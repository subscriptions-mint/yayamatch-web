// YayaMatch's own login server (Vercel function /api/auth). No dependencies: Node's crypto and fetch.
//
//   POST signup            { email, password, name? }   email + password; no confirmation email, signed in at once
//   POST login             { email, password }
//   POST google            { credential, nonce }        ID token from Google's button; checked here against Google's keys
//   GET  facebook                                       goes to Facebook's login dialog (our own Meta app)
//   GET  facebook/callback                              Facebook sends people back here; signs in, then back to the app
//   POST facebook/deletion                              Meta's data-deletion callback (signed_request)
//   GET  facebook/deletion-status?code=
//   POST refresh                                        session cookie -> a fresh access token
//   POST logout
//   POST forgot            { email, lang? }             emails a reset link (Resend)
//   POST reset             { token, password }          sets the new password and signs in
//   GET  providers                                      which sign-ins are set up
//   GET  .well-known/openid-configuration, jwks         what Supabase reads to trust our access tokens
//
// Sessions: a random 60-day cookie (HttpOnly, Secure, SameSite=Lax, Path=/api/auth); only its SHA-256 is stored.
// Access tokens: ES256 JWTs, 1 hour, sub = account id, role = authenticated. Supabase checks them with our JWKS.
// Accounts, sessions and the signing key live in the database's `login` schema, reached through login_* RPCs
// with the Supabase secret key (service role).
import {
  createHash, createHmac, randomBytes, timingSafeEqual, generateKeyPairSync, createPrivateKey, createPublicKey,
  sign as cryptoSign, verify as cryptoVerify,
} from 'node:crypto';

const DEFAULTS = {
  SUPABASE_URL: 'https://qvczthltbdefwefpsncd.supabase.co',
  AUTH_ISSUER: 'https://yayamatch-web-opal.vercel.app/api/auth',
  APP_URL: 'https://yayamatch-web-opal.vercel.app/',
  FACEBOOK_GRAPH_VERSION: 'v25.0',
  AUTH_EMAIL_FROM: 'YayaMatch <noreply@yayamatch.com>',
  GOOGLE_CERTS_URL: 'https://www.googleapis.com/oauth2/v3/certs',
};
const ACCESS_TTL = 3600;                 // seconds
const SESSION_DAYS = 60;
const COOKIE = 'ym_session';
const FB_COOKIE = 'ym_fb';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class HttpError extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra; }
}

const sha256hex = s => createHash('sha256').update(s).digest('hex');
const b64u = x => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
const normEmail = e => (typeof e === 'string' ? e.trim().toLowerCase() : '');
function safeEq(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}
function parseCookies(h) {
  const out = {};
  for (const part of (h ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function createAuth({ env = process.env, fetch: doFetch = globalThis.fetch, now = () => Date.now() } = {}) {
  const cfg = k => String(env[k] ?? '').trim() || DEFAULTS[k] || '';
  const serviceKey = () => cfg('SUPABASE_SECRET_KEY') || cfg('SUPABASE_SERVICE_ROLE_KEY');
  const googleClientId = () => cfg('GOOGLE_CLIENT_ID') || cfg('YM_GOOGLE_CLIENT_ID');
  const fbOn = () => !!(cfg('FACEBOOK_APP_ID') && cfg('FACEBOOK_APP_SECRET'));
  const issuer = () => cfg('AUTH_ISSUER').replace(/\/+$/, '');
  const graph = () => `https://graph.facebook.com/${cfg('FACEBOOK_GRAPH_VERSION')}`;

  // ---------- database (service role) ----------
  async function rpc(name, args = {}) {
    const key = serviceKey();
    if (!key) throw new HttpError(503, 'not_configured');
    const headers = { apikey: key, 'Content-Type': 'application/json' };
    if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`; // legacy service_role JWT; new sb_secret_ keys go in apikey only
    const r = await doFetch(`${cfg('SUPABASE_URL')}/rest/v1/rpc/${name}`, { method: 'POST', headers, body: JSON.stringify(args) });
    const text = await r.text();
    if (!r.ok) throw new Error(`rpc ${name}: ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }

  async function limit(bucket, max, windowSeconds) {
    const ok = await rpc('login_rate_hit', { p_bucket: bucket, p_limit: max, p_window_seconds: windowSeconds });
    if (ok === false) throw new HttpError(429, 'too_many');
  }

  // ---------- signing key + access tokens ----------
  let keyCache = null;
  async function signingKey() {
    if (keyCache && now() - keyCache.at < 10 * 60_000) return keyCache;
    let cur = await rpc('login_key_current');
    if (!cur) {
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const kid = `ym-${new Date(now()).toISOString().slice(0, 10)}-${randomBytes(4).toString('hex')}`;
      const priv = privateKey.export({ format: 'jwk' });
      const pub = publicKey.export({ format: 'jwk' });
      cur = await rpc('login_key_add', {
        p_kid: kid,
        p_private: { kty: priv.kty, crv: priv.crv, x: priv.x, y: priv.y, d: priv.d },
        p_public: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y, kid, alg: 'ES256', use: 'sig' },
      });
    }
    const j = cur.private_jwk;
    keyCache = { kid: cur.kid, key: createPrivateKey({ key: { kty: j.kty, crv: j.crv, x: j.x, y: j.y, d: j.d }, format: 'jwk' }), at: now() };
    return keyCache;
  }

  async function accessToken(user, sessionId) {
    const k = await signingKey();
    const iat = Math.floor(now() / 1000);
    const payload = { iss: issuer(), sub: user.id, aud: 'authenticated', role: 'authenticated', iat, exp: iat + ACCESS_TTL, session_id: sessionId };
    if (user.email) payload.email = user.email;
    const input = `${b64u({ alg: 'ES256', typ: 'JWT', kid: k.kid })}.${b64u(payload)}`;
    const sig = cryptoSign('sha256', Buffer.from(input), { key: k.key, dsaEncoding: 'ieee-p1363' });
    return { token: `${input}.${sig.toString('base64url')}`, exp: payload.exp };
  }

  // ---------- Google ID tokens ----------
  let gCerts = null;
  async function googleKeys(force = false) {
    if (!force && gCerts && gCerts.until > now()) return gCerts.keys;
    const r = await doFetch(cfg('GOOGLE_CERTS_URL'));
    if (!r.ok) throw new Error(`google certs: ${r.status}`);
    const j = await r.json();
    const m = /max-age=(\d+)/.exec(r.headers.get('cache-control') ?? '');
    gCerts = { keys: j.keys ?? [], until: now() + Math.min(Number(m?.[1] ?? 3600), 86400) * 1000 };
    return gCerts.keys;
  }

  async function verifyGoogle(idToken, rawNonce) {
    const parts = String(idToken ?? '').split('.');
    if (parts.length !== 3) throw new HttpError(400, 'google_token');
    let header, claims;
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
      claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    } catch { throw new HttpError(400, 'google_token'); }
    if (header.alg !== 'RS256' || !header.kid) throw new HttpError(400, 'google_token');
    let jwk = (await googleKeys()).find(k => k.kid === header.kid);
    if (!jwk) jwk = (await googleKeys(true)).find(k => k.kid === header.kid); // Google rotated its keys
    if (!jwk) throw new HttpError(400, 'google_token');
    const pub = createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' });
    if (!cryptoVerify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), pub, Buffer.from(parts[2], 'base64url'))) throw new HttpError(400, 'google_token');
    const t = now() / 1000;
    if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') throw new HttpError(400, 'google_token');
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!googleClientId() || !aud.includes(googleClientId())) throw new HttpError(400, 'google_audience');
    if (typeof claims.exp !== 'number' || claims.exp < t - 60) throw new HttpError(400, 'google_expired');
    if (!rawNonce || claims.nonce !== sha256hex(String(rawNonce))) throw new HttpError(400, 'google_nonce');
    if (!claims.sub) throw new HttpError(400, 'google_token');
    return claims;
  }

  // ---------- request helpers ----------
  const host = req => req.headers.get('host') || new URL(req.url).host;
  function origin(req) {
    const h = host(req);
    const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h);
    return `${local ? new URL(req.url).protocol : 'https:'}//${h}`;
  }
  /** Where links and redirects may send people: this deployment if it is one of ours, else the app's address. */
  function appBase(req) {
    const h = host(req).toLowerCase();
    if (/\.vercel\.app$|(^|\.)yayamatch\.(com|ph)$|\.test$|^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h)) return `${origin(req)}/`;
    return cfg('APP_URL');
  }
  const ipOf = req => (req.headers.get('x-real-ip') || (req.headers.get('x-forwarded-for') ?? '').split(',')[0] || 'unknown').trim();
  const secureFlag = req => (/^http:/.test(origin(req)) ? '' : '; Secure');
  const sessionCookie = (req, token) => `${COOKIE}=${token}; Path=/api/auth; HttpOnly${secureFlag(req)}; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
  const clearCookie = (req, name) => `${name}=; Path=/api/auth; HttpOnly${secureFlag(req)}; SameSite=Lax; Max-Age=0`;

  function json(body, status = 200, cookies = [], cache = 'no-store') {
    const h = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': cache });
    for (const c of cookies) h.append('Set-Cookie', c);
    return new Response(JSON.stringify(body), { status, headers: h });
  }
  function redirect(to, cookies = []) {
    const h = new Headers({ Location: to, 'Cache-Control': 'no-store' });
    for (const c of cookies) h.append('Set-Cookie', c);
    return new Response(null, { status: 302, headers: h });
  }
  const toApp = (req, params, cookies) => redirect(`${appBase(req)}?${new URLSearchParams(params)}#welcome`, cookies);

  async function body(req) {
    try { const b = await req.json(); return b && typeof b === 'object' ? b : {}; } catch { return {}; }
  }
  function sameOrigin(req) {
    const o = req.headers.get('origin');
    return !!o && o === origin(req);
  }

  async function startSession(req, user, method) {
    const token = randomBytes(32).toString('base64url');
    const sid = await rpc('login_session_start', {
      p_account: user.id, p_token_hash: sha256hex(token), p_method: method,
      p_user_agent: req.headers.get('user-agent'), p_days: SESSION_DAYS,
    });
    const at = await accessToken(user, sid);
    return {
      cookie: sessionCookie(req, token),
      body: { access_token: at.token, expires_at: at.exp, user: { id: user.id, email: user.email ?? null }, created: !!user.created, method },
    };
  }

  const STATUS = { bad_email: 400, weak_password: 400, bad_request: 400, email_taken: 409, wrong: 401, no_password: 401, locked: 429, disabled: 403, no_account: 404, invalid: 400, too_many: 429 };
  function failed(r) {
    const { error, ...rest } = r;
    return json({ error, ...rest }, STATUS[error] ?? 400);
  }

  async function signedIn(req, user, method) {
    const s = await startSession(req, user, method);
    return json(s.body, 200, [s.cookie]);
  }

  // ---------- routes ----------
  const routes = {
    'GET providers': async () => json({ email: true, google: !!googleClientId(), facebook: fbOn(), reset: !!cfg('RESEND_API_KEY'), ready: !!serviceKey() }),

    'GET .well-known/openid-configuration': async () => json({
      issuer: issuer(),
      jwks_uri: `${issuer()}/jwks`,
      authorization_endpoint: `${issuer()}/authorize`,
      response_types_supported: ['id_token'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['ES256'],
      claims_supported: ['iss', 'sub', 'aud', 'exp', 'iat', 'email', 'role', 'session_id'],
    }, 200, [], 'public, max-age=300'),

    'GET jwks': async () => {
      let keys = await rpc('login_keys_public');
      if (!keys?.length) { await signingKey(); keys = await rpc('login_keys_public'); }
      return json({ keys }, 200, [], 'public, max-age=300');
    },

    'POST signup': async req => {
      const b = await body(req);
      const email = normEmail(b.email);
      if (!EMAIL_RE.test(email)) return json({ error: 'bad_email' }, 400);
      if (typeof b.password !== 'string' || [...b.password].length < 8 || Buffer.byteLength(b.password) > 72) return json({ error: 'weak_password' }, 400);
      await limit(`signup:ip:${ipOf(req)}`, 10, 3600);
      const r = await rpc('login_signup', { p_email: email, p_password: b.password, p_name: typeof b.name === 'string' ? b.name.slice(0, 120) : null });
      if (r?.error) return failed(r);
      return signedIn(req, r, 'password');
    },

    'POST login': async req => {
      const b = await body(req);
      const email = normEmail(b.email);
      if (!email || typeof b.password !== 'string') return json({ error: 'wrong' }, 401);
      await limit(`login:ip:${ipOf(req)}`, 30, 900);
      const r = await rpc('login_password', { p_email: email, p_password: b.password.slice(0, 200) });
      if (r?.error) return failed(r);
      return signedIn(req, r, 'password');
    },

    'POST google': async req => {
      const b = await body(req);
      if (!googleClientId()) return json({ error: 'google_off' }, 503);
      await limit(`google:ip:${ipOf(req)}`, 30, 900);
      const c = await verifyGoogle(b.credential, b.nonce);
      const r = await rpc('login_social', {
        p_provider: 'google', p_subject: String(c.sub), p_email: c.email ?? null,
        p_email_verified: c.email_verified === true || c.email_verified === 'true', p_name: c.name ?? null,
      });
      if (r?.error) return failed(r);
      return signedIn(req, r, 'google');
    },

    'GET facebook': async req => {
      if (!fbOn()) return toApp(req, { auth_error: 'facebook_off' });
      const state = randomBytes(24).toString('base64url');
      const q = new URLSearchParams({
        client_id: cfg('FACEBOOK_APP_ID'), redirect_uri: `${issuer()}/facebook/callback`, state,
        scope: 'public_profile,email', response_type: 'code',
      });
      return redirect(`https://www.facebook.com/${cfg('FACEBOOK_GRAPH_VERSION')}/dialog/oauth?${q}`,
        [`${FB_COOKIE}=${state}; Path=/api/auth; HttpOnly${secureFlag(req)}; SameSite=Lax; Max-Age=600`]);
    },

    'GET facebook/callback': async req => {
      const q = new URL(req.url).searchParams;
      const clear = clearCookie(req, FB_COOKIE);
      if (!fbOn()) return toApp(req, { auth_error: 'facebook_off' }, [clear]);
      if (q.get('error')) return toApp(req, { auth_error: 'facebook_cancelled' }, [clear]);
      const want = parseCookies(req.headers.get('cookie'))[FB_COOKIE];
      if (!want || !safeEq(want, q.get('state') ?? '') || !q.get('code')) return toApp(req, { auth_error: 'facebook_state' }, [clear]);
      const tq = new URLSearchParams({
        client_id: cfg('FACEBOOK_APP_ID'), client_secret: cfg('FACEBOOK_APP_SECRET'),
        redirect_uri: `${issuer()}/facebook/callback`, code: q.get('code'),
      });
      const tr = await doFetch(`${graph()}/oauth/access_token?${tq}`);
      const tok = await tr.json().catch(() => null);
      if (!tr.ok || !tok?.access_token) { console.error('facebook token', tr.status, JSON.stringify(tok)?.slice(0, 300)); return toApp(req, { auth_error: 'facebook_failed' }, [clear]); }
      const proof = createHmac('sha256', cfg('FACEBOOK_APP_SECRET')).update(tok.access_token).digest('hex');
      const mq = new URLSearchParams({ fields: 'id,name,email', access_token: tok.access_token, appsecret_proof: proof });
      const mr = await doFetch(`${graph()}/me?${mq}`);
      const me = await mr.json().catch(() => null);
      if (!mr.ok || !me?.id) { console.error('facebook me', mr.status); return toApp(req, { auth_error: 'facebook_failed' }, [clear]); }
      const r = await rpc('login_social', { p_provider: 'facebook', p_subject: String(me.id), p_email: me.email ?? null, p_email_verified: !!me.email, p_name: me.name ?? null });
      if (r?.error) return toApp(req, { auth_error: r.error }, [clear]);
      const s = await startSession(req, r, 'facebook');
      return toApp(req, { signin: 'facebook' }, [clear, s.cookie]);
    },

    // Meta calls this when someone removes the app in their Facebook settings and asks for their data to be deleted.
    'POST facebook/deletion': async req => {
      if (!fbOn()) return json({ error: 'facebook_off' }, 503);
      const form = new URLSearchParams(await req.text());
      const [sig, payload] = String(form.get('signed_request') ?? '').split('.');
      if (!sig || !payload) return json({ error: 'bad_request' }, 400);
      const expected = createHmac('sha256', cfg('FACEBOOK_APP_SECRET')).update(payload).digest('base64url');
      if (!safeEq(sig, expected)) return json({ error: 'bad_signature' }, 400);
      let data;
      try { data = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { return json({ error: 'bad_request' }, 400); }
      if (!data?.user_id) return json({ error: 'bad_request' }, 400);
      const code = randomBytes(9).toString('base64url');
      await rpc('login_fb_delete', { p_subject: String(data.user_id), p_code: code });
      return json({ url: `${issuer()}/facebook/deletion-status?code=${code}`, confirmation_code: code });
    },

    'GET facebook/deletion-status': async req => {
      const code = new URL(req.url).searchParams.get('code') ?? '';
      const r = /^[\w-]{6,40}$/.test(code) ? await rpc('login_fb_deletion_status', { p_code: code }) : null;
      const msg = r ? `Done: the Facebook login data YayaMatch had for this request (${code}) was deleted on ${String(r.at).slice(0, 10)}.`
        : 'We could not find this deletion request.';
      return new Response(msg, { status: r ? 200 : 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
    },

    'POST refresh': async req => {
      const token = parseCookies(req.headers.get('cookie'))[COOKIE];
      if (!token) return json({ error: 'no_session' }, 401);
      const r = await rpc('login_session_check', { p_token_hash: sha256hex(token) });
      if (r?.error) return json({ error: 'no_session' }, 401, [clearCookie(req, COOKIE)]);
      const at = await accessToken(r, r.session_id);
      return json({ access_token: at.token, expires_at: at.exp, user: { id: r.id, email: r.email ?? null } });
    },

    'POST logout': async req => {
      const token = parseCookies(req.headers.get('cookie'))[COOKIE];
      if (token) await rpc('login_session_end', { p_token_hash: sha256hex(token) });
      return json({ ok: true }, 200, [clearCookie(req, COOKIE)]);
    },

    'POST forgot': async req => {
      const b = await body(req);
      const email = normEmail(b.email);
      if (!EMAIL_RE.test(email)) return json({ error: 'bad_email' }, 400);
      if (!cfg('RESEND_API_KEY')) return json({ error: 'reset_off' }, 503);
      await limit(`forgot:ip:${ipOf(req)}`, 10, 3600);
      await limit(`forgot:em:${email}`, 5, 3600);
      const token = randomBytes(32).toString('base64url');
      const r = await rpc('login_reset_start', { p_email: email, p_token_hash: sha256hex(token) });
      if (r?.id && r.email) await sendResetEmail(r.email, `${appBase(req)}?reset=${token}#auth-reset`, b.lang === 'tl' ? 'tl' : 'en');
      return json({ sent: true }); // the same answer whether or not the email has an account
    },

    'POST reset': async req => {
      const b = await body(req);
      if (typeof b.token !== 'string' || !b.token) return json({ error: 'invalid' }, 400);
      if (typeof b.password !== 'string' || [...b.password].length < 8 || Buffer.byteLength(b.password) > 72) return json({ error: 'weak_password' }, 400);
      await limit(`reset:ip:${ipOf(req)}`, 20, 3600);
      const r = await rpc('login_reset_finish', { p_token_hash: sha256hex(b.token), p_password: b.password });
      if (r?.error) return failed(r);
      return signedIn(req, r, 'reset');
    },
  };

  async function sendResetEmail(to, link, lang) {
    const t = lang === 'tl'
      ? { subject: 'I-reset ang password mo sa YayaMatch', hi: 'May humiling na palitan ang password ng email na ito sa YayaMatch.', go: 'Pumili ng bagong password', within: 'Gumagana ang link na ito nang 1 oras at isang beses lang.', notYou: 'Kung hindi ikaw, huwag pansinin ang email na ito. Hindi magbabago ang password mo.' }
      : { subject: 'Reset your YayaMatch password', hi: 'Someone asked to change the password for this email on YayaMatch.', go: 'Choose a new password', within: 'This link works for 1 hour, once.', notYou: "If this wasn't you, ignore this email. Your password stays the same." };
    const html = `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#1d2b4f;max-width:480px">
<p>${t.hi}</p><p><a href="${link}" style="display:inline-block;background:#e8665a;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:bold">${t.go}</a></p>
<p style="font-size:14px;color:#555">${t.within}<br>${t.notYou}</p><p style="font-size:13px;color:#888">YayaMatch</p></div>`;
    const r = await doFetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: cfg('AUTH_EMAIL_FROM'), to: [to], subject: t.subject, html, text: `${t.hi}\n\n${t.go}: ${link}\n\n${t.within}\n${t.notYou}` }),
    });
    if (!r.ok) console.error('reset email', r.status, (await r.text()).slice(0, 300));
  }

  async function handle(req) {
    const url = new URL(req.url);
    let route = url.searchParams.get('route');
    if (route == null) route = (/\/api\/auth\/?(.*)$/.exec(url.pathname)?.[1] ?? '');
    route = decodeURIComponent(route).replace(/^\/+|\/+$/g, '');
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const fn = routes[`${method} ${route}`];
    if (!fn) return json({ error: 'not_found' }, 404);
    // Browser POSTs must come from our own page (Facebook's server-to-server deletion call is the exception).
    if (method === 'POST' && route !== 'facebook/deletion' && !sameOrigin(req)) return json({ error: 'bad_origin' }, 403);
    try {
      return await fn(req);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.code, ...(e.extra ?? {}) }, e.status);
      console.error('auth', route, e);
      return json({ error: 'server' }, 500);
    }
  }

  return { handle, _test: { accessToken, signingKey, sha256hex } };
}
