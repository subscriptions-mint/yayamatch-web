// Test doubles for the login server (server/auth.mjs): the Supabase mock behind the secret key, Google's signing
// keys (a local RSA key, so ID tokens are really signed and really checked), Facebook's Graph API, and Resend.
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';

export const SUPA = 'https://qvczthltbdefwefpsncd.supabase.co';
export const GOOGLE_CLIENT = 'test-client.apps.googleusercontent.com';

export function authFakes(mock) {
  const env = {
    SUPABASE_URL: SUPA,
    SUPABASE_SECRET_KEY: mock.flags.serviceKey,
    AUTH_ISSUER: mock.flags.issuer,
    GOOGLE_CLIENT_ID: GOOGLE_CLIENT,
    GOOGLE_CERTS_URL: 'https://google.test/oauth2/v3/certs',
    FACEBOOK_APP_ID: '',
    FACEBOOK_APP_SECRET: '',
    RESEND_API_KEY: 're_test_key',
  };

  // Google: a local RSA key stands in for Google's
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const gJwk = { ...publicKey.export({ format: 'jwk' }), kid: 'google-test-1', alg: 'RS256', use: 'sig' };
  const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const google = {
    sign(claims) {
      const input = `${b64u({ alg: 'RS256', typ: 'JWT', kid: gJwk.kid })}.${b64u(claims)}`;
      return `${input}.${cryptoSign('sha256', Buffer.from(input), privateKey).toString('base64url')}`;
    },
  };

  // Facebook: codes handed out by the fake dialog, and the profile behind them
  const fb = { users: new Map(), codes: new Map(), tokens: new Map(), calls: [] };
  const emails = [];

  async function fetch(url, init = {}) {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    if (url.startsWith(SUPA)) {
      const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
      let body = null;
      if (typeof init.body === 'string') { try { body = JSON.parse(init.body); } catch { body = null; } }
      const r = await mock.handle({ url, method, headers, body, raw: null });
      return new Response(r.body == null ? '' : JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
    }
    if (url.startsWith(env.GOOGLE_CERTS_URL)) {
      return new Response(JSON.stringify({ keys: [gJwk] }), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' } });
    }
    if (u.hostname === 'graph.facebook.com') {
      fb.calls.push(u.pathname);
      if (u.pathname.endsWith('/oauth/access_token')) {
        const who = fb.codes.get(u.searchParams.get('code'));
        if (!who || u.searchParams.get('client_secret') !== env.FACEBOOK_APP_SECRET || u.searchParams.get('client_id') !== env.FACEBOOK_APP_ID)
          return new Response(JSON.stringify({ error: { message: 'Invalid verification code format.' } }), { status: 400 });
        fb.codes.delete(u.searchParams.get('code'));
        const token = 'fbtok-' + Math.random().toString(36).slice(2);
        fb.tokens.set(token, who);
        return new Response(JSON.stringify({ access_token: token, token_type: 'bearer', expires_in: 5000 }), { status: 200 });
      }
      if (u.pathname.endsWith('/me')) {
        const who = fb.tokens.get(u.searchParams.get('access_token'));
        if (!who || !u.searchParams.get('appsecret_proof')) return new Response(JSON.stringify({ error: { message: 'Invalid OAuth access token' } }), { status: 400 });
        const p = fb.users.get(who);
        return new Response(JSON.stringify({ id: who, name: p.name, ...(p.email ? { email: p.email } : {}) }), { status: 200 });
      }
    }
    if (url === 'https://api.resend.com/emails') {
      if ((init.headers?.Authorization ?? '') !== `Bearer ${env.RESEND_API_KEY}`) return new Response('{"message":"bad key"}', { status: 401 });
      emails.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: 'email-' + emails.length }), { status: 200 });
    }
    throw new Error('fake fetch: not mocked ' + method + ' ' + url);
  }

  /** What Facebook's dialog does after the person agrees: back to our callback with a code and the same state. */
  function facebookDialog(dialogUrl, who = 'fb-1001', profile = { name: 'Fe Bautista', email: 'fe.fb@example.com' }) {
    const u = new URL(dialogUrl);
    fb.users.set(who, profile);
    const code = 'code-' + Math.random().toString(36).slice(2);
    fb.codes.set(code, who);
    const back = new URL(u.searchParams.get('redirect_uri'));
    back.searchParams.set('code', code);
    back.searchParams.set('state', u.searchParams.get('state'));
    return back.toString();
  }

  return { env, fetch, google, fb, emails, facebookDialog, gJwk };
}
