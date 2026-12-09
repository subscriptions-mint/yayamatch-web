// A small fetch-based client: our own login server (/api/auth) for sign-in, and Supabase for PostgREST, RPC,
// edge functions and Storage. No dependencies.
//
// Sessions: the login server keeps a 60-day session in an HttpOnly cookie that only /api/auth receives, and hands
// out 1-hour access tokens. Only the access token is kept here (and in localStorage); Supabase trusts it because
// it is signed by our login server (Third-Party Auth). When it runs out, refresh() asks /api/auth/refresh.
import { CONFIG } from '../config';

export interface AuthUser { id: string; email?: string | null }
export interface Session { access_token: string; expires_at: number; user: AuthUser }

const SESSION_KEY = 'yayamatch-live-session';

export class ApiError extends Error {
  status: number;
  code?: string;
  body?: unknown;
  constructor(status: number, message: string, code?: string, body?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

const base = () => CONFIG?.supabaseUrl ?? '';
const key = () => CONFIG?.supabaseKey ?? '';
const AUTH = '/api/auth';

// ---------- session ----------
let session: Session | null = readSession();
let refreshTimer: number | null = null;
let refreshing: Promise<boolean> | null = null;
const sessionListeners = new Set<(s: Session | null) => void>();

function readSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    return s && s.access_token && s.user?.id ? s : null;
  } catch { return null; }
}

function writeSession(s: Session | null) {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* storage unavailable: keep it in memory */ }
}

export function getSession(): Session | null { return session; }
export function onSession(cb: (s: Session | null) => void): () => void { sessionListeners.add(cb); return () => { sessionListeners.delete(cb); }; }

export function setSession(s: Session | null) {
  session = s;
  writeSession(s);
  scheduleRefresh();
  sessionListeners.forEach(l => l(s));
}

/** What the login server answers on sign-in, refresh and reset. */
export interface AuthResult { access_token: string; expires_at: number; user: AuthUser; created?: boolean }

export function sessionFrom(r: AuthResult): Session {
  return { access_token: r.access_token, expires_at: Number(r.expires_at), user: { id: r.user.id, email: r.user.email ?? null } };
}

function scheduleRefresh() {
  if (refreshTimer) window.clearTimeout(refreshTimer);
  refreshTimer = null;
  if (!session) return;
  // about 60 s before expiry
  const ms = Math.max(1000, (session.expires_at - 60) * 1000 - Date.now());
  refreshTimer = window.setTimeout(() => { void refresh(); }, Math.min(ms, 2_000_000_000));
}

/**
 * A fresh access token from the session cookie. Resolves false (and signs out locally) when the session is gone.
 * `force` also tries when nothing is signed in here yet (just back from Facebook, or storage was cleared).
 */
export function refresh(force = false): Promise<boolean> {
  if (!session && !force) return Promise.resolve(false);
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      setSession(sessionFrom(await authCall<AuthResult>('refresh')));
      return true;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) { if (session) setSession(null); }
      return false;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** A call to our login server. Same origin, so the session cookie goes along; errors carry the server's code. */
async function authCall<T>(route: string, body?: unknown, method: 'GET' | 'POST' = 'POST'): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${AUTH}/${route}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new ApiError(0, 'network', 'network', String(e));
  }
  const text = await res.text();
  let out: unknown = null;
  if (text) { try { out = JSON.parse(text); } catch { out = text; } }
  if (!res.ok) {
    const b = (out && typeof out === 'object' ? out : {}) as Record<string, unknown>;
    const code = String(b.error ?? res.status);
    throw new ApiError(res.status, code, code, out);
  }
  return out as T;
}

// ---------- low-level request ----------
async function raw<T>(path: string, init: RequestInit = {}, auth = true, retried = false): Promise<T> {
  if (auth && session && session.expires_at * 1000 < Date.now() + 5000 && !retried) await refresh();
  const headers: Record<string, string> = { apikey: key(), ...(init.headers as Record<string, string> | undefined) };
  if (!(init.body instanceof Blob) && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (auth && session) headers.Authorization = `Bearer ${session.access_token}`;
  let res: Response;
  try {
    res = await fetch(base() + path, { ...init, headers });
  } catch (e) {
    throw new ApiError(0, 'network', 'network', String(e));
  }
  if (res.status === 401 && auth && session && !retried) {
    if (await refresh()) return raw<T>(path, init, auth, true);
  }
  const text = await res.text();
  let body: unknown = null;
  if (text) { try { body = JSON.parse(text); } catch { body = text; } }
  if (!res.ok) {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const msg = String(b.msg ?? b.message ?? b.error_description ?? b.error ?? res.statusText ?? 'error');
    const code = String(b.code ?? b.error_code ?? b.error ?? res.status);
    throw new ApiError(res.status, msg, code, body);
  }
  return body as T;
}

// ---------- auth (our login server) ----------
export interface Providers { email?: boolean; google?: boolean; facebook?: boolean; reset?: boolean; ready?: boolean }

async function signedIn(p: Promise<AuthResult>): Promise<AuthResult> {
  const r = await p;
  setSession(sessionFrom(r));
  return r;
}

export const auth = {
  /** Email + password sign-up: no confirmation email, the account works at once. */
  signUp(email: string, password: string): Promise<AuthResult> { return signedIn(authCall<AuthResult>('signup', { email, password })); },
  signIn(email: string, password: string): Promise<AuthResult> { return signedIn(authCall<AuthResult>('login', { email, password })); },
  /** Google's ID token (from its button) and the raw nonce; the login server checks both with Google's keys. */
  google(credential: string, nonce: string): Promise<AuthResult> { return signedIn(authCall<AuthResult>('google', { credential, nonce })); },
  /** Leaves for Facebook's login dialog; Facebook sends people back to /api/auth/facebook/callback, then the app. */
  facebookUrl(): string { return `${AUTH}/facebook`; },
  forgot(email: string, lang: string): Promise<{ sent: boolean }> { return authCall('forgot', { email, lang }); },
  reset(token: string, password: string): Promise<AuthResult> { return signedIn(authCall<AuthResult>('reset', { token, password })); },
  /** Which sign-ins the login server has set up. */
  providers(): Promise<Providers> { return authCall<Providers>('providers', undefined, 'GET'); },
  async signOut(): Promise<void> {
    try { await authCall('logout'); } catch { /* sign out locally anyway */ }
    setSession(null);
  },
};

// ---------- PostgREST ----------
export const enc = (v: string | number | boolean) => encodeURIComponent(String(v));
/** `in.(…)` list. UUIDs and plain keys need no quoting; anything else is quoted. */
export const inList = (vals: (string | number)[]) => `in.(${vals.map(v => (/^[\w-]+$/.test(String(v)) ? String(v) : `"${String(v).replace(/"/g, '\\"')}"`)).map(encodeURIComponent).join(',')})`;

// Rows are loosely typed on purpose: map.ts turns them into the app types.
type Row = Record<string, any>;

export const db = {
  select<T = Row>(table: string, query: string): Promise<T[]> {
    return raw<T[]>(`/rest/v1/${table}?${query}`, { method: 'GET' });
  },
  insert<T = Row>(table: string, rows: Row | Row[], opts: { upsert?: boolean; onConflict?: string; returning?: boolean; ignoreDuplicates?: boolean } = {}): Promise<T[]> {
    const prefer = [opts.returning === false ? 'return=minimal' : 'return=representation'];
    if (opts.upsert) prefer.push(opts.ignoreDuplicates ? 'resolution=ignore-duplicates' : 'resolution=merge-duplicates');
    const q = opts.onConflict ? `?on_conflict=${opts.onConflict}` : '';
    return raw<T[]>(`/rest/v1/${table}${q}`, { method: 'POST', body: JSON.stringify(rows), headers: { Prefer: prefer.join(',') } }).then(r => r ?? []);
  },
  update<T = Row>(table: string, filter: string, patch: Row, returning = true): Promise<T[]> {
    return raw<T[]>(`/rest/v1/${table}?${filter}`, { method: 'PATCH', body: JSON.stringify(patch), headers: { Prefer: returning ? 'return=representation' : 'return=minimal' } }).then(r => r ?? []);
  },
  remove(table: string, filter: string): Promise<unknown> {
    return raw(`/rest/v1/${table}?${filter}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
  },
  rpc<T = unknown>(name: string, args: Row = {}): Promise<T> {
    return raw<T>(`/rest/v1/rpc/${name}`, { method: 'POST', body: JSON.stringify(args) });
  },
};

/** True when PostgREST says the function or table does not exist (e.g. a migration that is not applied yet). */
export function isMissing(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 404 || e.code === 'PGRST202' || e.code === '42883' || e.code === 'PGRST205');
}

// ---------- edge functions ----------
export function fn<T = unknown>(name: string, body: Row = {}): Promise<T> {
  return raw<T>(`/functions/v1/${name}`, { method: 'POST', body: JSON.stringify(body) });
}

// ---------- storage ----------
export const storage = {
  async upload(bucket: 'photos' | 'voice', path: string, blob: Blob): Promise<string> {
    await raw(`/storage/v1/object/${bucket}/${path}`, { method: 'POST', body: blob, headers: { 'Content-Type': blob.type || 'application/octet-stream', 'x-upsert': 'true', 'cache-control': '3600' } });
    return path;
  },
  publicUrl(bucket: 'photos' | 'voice', path: string): string {
    return `${base()}/storage/v1/object/public/${bucket}/${path}`;
  },
  /** The bucket path inside a public URL from publicUrl(), or null. */
  pathOf(bucket: 'photos' | 'voice', url: string): string | null {
    const pre = `${base()}/storage/v1/object/public/${bucket}/`;
    return url.startsWith(pre) ? url.slice(pre.length) : null;
  },
};

export const realtimeUrl = () => `${base().replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${enc(key())}&vsn=1.0.0`;

export function uuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16); });
}
