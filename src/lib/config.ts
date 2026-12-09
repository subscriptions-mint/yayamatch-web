// Build-time config. `node scripts/build.mjs --live` writes window.__YM_CONFIG__ into the page; the demo build leaves it out.
export interface YmConfig {
  supabaseUrl: string;
  supabaseKey: string;
  mode: 'live';
  seedPassword?: string;
  appUrl?: string;
  /** Public Google OAuth Client ID for "Sign in with Google" (not a secret). */
  googleClientId?: string;
  /** 'paused' until real ID checks (Didit) are connected: no ID gate before chats, no test passes. */
  idChecks?: 'paused';
  /** 'free_launch' while PayMongo isn't connected: paid plans are turned on at no charge and say so. */
  payments?: 'free_launch';
}

declare global { interface Window { __YM_CONFIG__?: YmConfig } }

const raw: YmConfig | undefined = typeof window !== 'undefined' ? window.__YM_CONFIG__ : undefined;

export const CONFIG: YmConfig | null = raw && raw.mode === 'live' && raw.supabaseUrl && raw.supabaseKey
  ? { ...raw, supabaseUrl: raw.supabaseUrl.replace(/\/+$/, '') }
  : null;

/** True in the live build (Supabase backend). False in the offline demo. */
export const LIVE = !!CONFIG;

/** Staging only: sample accounts are listed on Welcome when a seed password is configured. */
export const SEEDS_ON = !!CONFIG?.seedPassword;

/** Live build with ID checks paused (Didit not connected yet): chats open without an ID check, and the ID check screens say it's coming. */
export const ID_CHECKS_PAUSED = CONFIG?.idChecks === 'paused';

/** Live build during the free launch (PayMongo not connected): plans say "Free during launch" and checkout turns them on at no charge. */
export const FREE_LAUNCH = CONFIG?.payments === 'free_launch';

/** Where Supabase, Didit and PayMongo send people back to. */
export function appUrl(): string {
  if (CONFIG?.appUrl) return CONFIG.appUrl;
  return location.origin + location.pathname;
}
