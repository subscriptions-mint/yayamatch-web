// Runs before the hash router reads location.hash (main.tsx imports it first).
// Live mode only: picks up returns from our login server (?signin=facebook, ?auth_error=…), password-reset links
// (?reset=…#auth-reset), older sign-in errors (?error=…), and returns from Didit (?didit=1…) and PayMongo
// (?paid=… / ?cancelled=…), then cleans the URL so nothing sensitive stays in the address bar or history.
import { LIVE } from '../config';

export interface BootInfo {
  /** Just back from Facebook through /api/auth: the session cookie is set, an access token is one refresh away. */
  signedIn?: string;
  authError?: string;
  /** The token from a password-reset link. */
  reset?: string;
  didit?: { sessionId: string | null; status: string | null };
  paid?: string;
  cancelled?: string;
}

export const BOOT: BootInfo = {};

/** Saved before leaving the app (OAuth, Didit, PayMongo) so we land back on the right screen. */
export const RETURN_KEY = 'ym-return';

function take(k: string): string | null {
  try { const v = sessionStorage.getItem(k); sessionStorage.removeItem(k); return v; } catch { return null; }
}

if (LIVE && typeof location !== 'undefined') {
  const hash = location.hash.replace(/^#/, '');
  const q = new URLSearchParams(location.search);
  let touched = false;
  let route: string | null = null;

  if (/(^|&)(error|error_description)=/.test(hash)) {
    const h = new URLSearchParams(hash);
    BOOT.authError = h.get('error_description') || h.get('error') || 'error';
    touched = true;
    route = '#welcome';
  }
  if (q.has('error') || q.has('error_description') || q.has('auth_error')) {
    BOOT.authError = q.get('auth_error') || q.get('error_description') || q.get('error') || 'error';
    touched = true;
    route = route ?? '#welcome';
  }
  if (q.get('signin')) { BOOT.signedIn = q.get('signin')!; touched = true; route = route ?? '#welcome'; }
  if (q.get('reset')) { BOOT.reset = q.get('reset')!; touched = true; route = '#auth-reset'; }
  if (q.get('didit')) {
    BOOT.didit = { sessionId: q.get('verificationSessionId') ?? q.get('session_id'), status: q.get('status') };
    touched = true;
  }
  if (q.get('paid')) { BOOT.paid = q.get('paid')!; touched = true; }
  if (q.get('cancelled')) { BOOT.cancelled = q.get('cancelled')!; touched = true; }

  if (touched) {
    const saved = take(RETURN_KEY);
    const target = (BOOT.didit || BOOT.paid || BOOT.cancelled) ? (saved || (hash && !/=/.test(hash) ? '#' + hash : null)) : (route ?? saved);
    try { history.replaceState(null, '', location.pathname + (target || '#welcome')); } catch { /* ignore */ }
  }
}
