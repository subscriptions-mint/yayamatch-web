import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useT, monthLabel, pesoRange } from '../../lib/i18n';
import { useStore, getState, toast, getUi, setUi } from '../../lib/store';
import { nav } from '../../lib/router';
import { Screen, Icon, LangToggle, Sheet, Button, TopBar, Note, Footer, Tag, Field, Avatar, Segmented, asset } from '../../components/ui';
import { HouseholdAvatar } from '../../components/domain';
import { helperName } from '../../lib/match';
import { HELPERS } from '../../data/helpers';
import { HOUSEHOLDS } from '../../data/households';
import { enterSide, verifyPhone, chooseSide, emailSignIn, forgotPassword, resetPassword, signInSample, signInTestAccount, signInWith, socialProviders, signInWithGoogle, logout, settle } from '../../lib/actions';
import { BOOT } from '../../lib/live/boot';
import { googleClientId, loadGis, renderGoogleButton } from '../../lib/live/google';
import { DEMO_OTP } from '../../data/constants';
import { LIVE, SEEDS_ON } from '../../lib/config';
import type { Side } from '../../lib/types';
import { useIsDesktop } from '../../lib/useIsDesktop';
import { SlimHeader, BrandPanel } from '../../components/desktop';

export function Welcome() {
  if (LIVE) return <LiveWelcome />;
  return <DemoWelcome />;
}

function DemoWelcome() {
  const t = useT();
  const [login, setLogin] = useState(false);
  const goFamily = () => {
    enterSide('family');
    const f = getState().family;
    nav(f.verified ? (f.onboarded ? 'f-discover' : 'f-needs') : 'f-account');
  };
  const goYaya = () => {
    enterSide('yaya');
    const y = getState().yaya;
    nav(y.verified ? (y.onboarded ? 'y-families' : 'y-biodata') : 'y-welcome');
  };
  const desk = useIsDesktop();
  const loginSheet = login && (
    <Sheet title={t('welcome.loginTitle')} onClose={() => setLogin(false)}>
      <button type="button" className="menu-item" onClick={() => { setLogin(false); goFamily(); }}><Icon name="home" size={20} />{t('welcome.loginFamily')}</button>
      <button type="button" className="menu-item" onClick={() => { setLogin(false); goYaya(); }}><Icon name="briefcase" size={20} />{t('welcome.loginYaya')}</button>
    </Sheet>
  );
  if (desk) return <Landing goFamily={goFamily} goYaya={goYaya} onLogin={() => setLogin(true)} overlay={loginSheet} />;
  return (
    <Screen tone="cream" label="YayaMatch"
      overlay={login && (
        <Sheet title={t('welcome.loginTitle')} onClose={() => setLogin(false)}>
          <button type="button" className="menu-item" onClick={() => { setLogin(false); goFamily(); }}><Icon name="home" size={20} />{t('welcome.loginFamily')}</button>
          <button type="button" className="menu-item" onClick={() => { setLogin(false); goYaya(); }}><Icon name="briefcase" size={20} />{t('welcome.loginYaya')}</button>
        </Sheet>
      )}>
      <div className="row" style={{ justifyContent: 'space-between', padding: 'calc(20px + var(--safe-t)) 20px 0' }}>
        <img src={asset('logo.png')} alt="YayaMatch" style={{ height: 34, width: 'auto' }} />
        <LangToggle />
      </div>
      <div className="hero"><img src={asset('welcome-hero.jpg')} alt={t('welcome.heroAlt')} /></div>
      <div className="pad mt-22">
        <h1 className="h1">{t('welcome.title')}</h1>
        <p className="lead"><strong style={{ color: 'var(--navy)', fontWeight: 600 }}>{t('welcome.leadStrong')}</strong> {t('welcome.lead')}</p>
      </div>
      <div className="stack gap-12 pad-s mt-22">
        <button type="button" className="path path--family" onClick={goFamily} data-testid="path-family">
          <span className="path__icon"><Icon name="home" size={24} /></span>
          <span className="flex1"><b>{t('welcome.familyTitle')}</b><small>{t('welcome.familySub')}</small></span>
          <Icon name="next" size={22} />
        </button>
        <button type="button" className="path path--yaya" onClick={goYaya} data-testid="path-yaya">
          <span className="path__icon"><Icon name="briefcase" size={24} /></span>
          <span className="flex1"><b>{t('welcome.yayaTitle')}</b><small>{t('welcome.yayaSub')}</small></span>
          <Icon name="next" size={22} />
        </button>
      </div>
      <div className="stack gap-12 mt-24" style={{ padding: '0 24px 28px', alignItems: 'center' }}>
        <div className="proofs">
          <span><Icon name="check" size={15} />{t('welcome.p1')}</span>
          <span><Icon name="check" size={15} />{t('welcome.p2')}</span>
          <span><Icon name="check" size={15} />{t('welcome.p3')}</span>
        </div>
        <div style={{ fontSize: 14 }} className="muted">{t('welcome.haveAccount')} <button type="button" className="btn--text" style={{ border: 0, background: 'none', fontWeight: 600, color: 'var(--coral-deep)', padding: 0 }} onClick={() => setLogin(true)}>{t('welcome.login')}</button></div>
        <div className="small muted">{t('common.demoBadge')}</div>
      </div>
    </Screen>
  );
}

// Desktop landing page (>= 1024px): nav, hero split, proof strip, how it works, footer.
function Landing({ goFamily, goYaya, onLogin, overlay, cta, loginLabel }: { goFamily: () => void; goYaya: () => void; onLogin: () => void; overlay?: ReactNode; cta?: ReactNode; loginLabel?: string }) {
  const t = useT();
  // illustrations: always the bundled sample profiles (tagged "Sample profile")
  const h = HELPERS.find(x => x.id === 'h-01');
  const k = HOUSEHOLDS.find(x => x.id === 'k-13');
  const how = () => document.getElementById('how')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const steps = (prefix: 'f' | 'y') => (['1', '2', '3'] as const).map(n => (
    <li key={n}><span className="how__n">{n}</span><div><b>{t(`desk.landing.${prefix}${n}t`)}</b><p>{t(`desk.landing.${prefix}${n}s`)}</p></div></li>
  ));
  return (
    <Screen tone="cream" label="YayaMatch" desk="landing" overlay={overlay}
      nav={
        <header className="dnav">
          <div className="dnav__in">
            <a className="dnav__logo" href="#welcome"><img src={asset('logo.png')} alt="YayaMatch" /></a>
            <nav className="dnav__links dnav__links--plain" aria-label={t('tabs.nav')}>
              <button type="button" onClick={how}>{t('desk.landing.how')}</button>
              <button type="button" onClick={goFamily}>{t('desk.landing.forFamilies')}</button>
              <button type="button" onClick={goYaya}>{t('desk.landing.forYayas')}</button>
            </nav>
            <div className="dnav__right">
              <LangToggle />
              <Button kind="ghost" size="sm" block={false} onClick={onLogin}>{loginLabel ?? t('welcome.login')}</Button>
            </div>
          </div>
        </header>
      }>
      <section className="lhero">
        <div className="lhero__copy">
          <h1 className="lhero__title">{t('welcome.title')}</h1>
          <p className="lhero__lead"><strong>{t('welcome.leadStrong')}</strong> {t('welcome.lead')}</p>
          {cta ?? <><div className="lhero__paths">
            <button type="button" className="path path--family" onClick={goFamily} data-testid="path-family">
              <span className="path__icon"><Icon name="home" size={24} /></span>
              <span className="flex1"><b>{t('welcome.familyTitle')}</b><small>{t('welcome.familySub')}</small></span>
              <Icon name="next" size={22} />
            </button>
            <button type="button" className="path path--yaya" onClick={goYaya} data-testid="path-yaya">
              <span className="path__icon"><Icon name="briefcase" size={24} /></span>
              <span className="flex1"><b>{t('welcome.yayaTitle')}</b><small>{t('welcome.yayaSub')}</small></span>
              <Icon name="next" size={22} />
            </button>
          </div>
          <div className="muted lhero__login">{t('welcome.haveAccount')} <button type="button" className="textlink" onClick={onLogin}>{t('welcome.login')}</button></div></>}
        </div>
        <div className="lhero__visual">
          <div className="lhero__photo"><img src={asset('welcome-hero.jpg')} alt={t('welcome.heroAlt')} /></div>
          {h && k && (
            <div className="lpeek" aria-label={t('common.sample')}>
              <div className="lpeek__card">
                <img className="lpeek__img" src={asset(h.photo)} alt="" />
                <div className="lpeek__body">
                  <b>{helperName(h)}, {h.age}</b>
                  <small>{h.roles.map(r => t(`roles.${r}`)).join(' · ')} · {t(`cities.${h.city}`)}</small>
                  {h.checks.id && <Tag tone="ok" icon="check">{t('fam.discover.idChecked', { month: monthLabel(t, h.checks.id.month) })}</Tag>}
                </div>
              </div>
              <span className="lpeek__heart" aria-hidden="true"><Icon name="heart" size={20} fill="#F4516C" /></span>
              <div className="lpeek__card">
                <HouseholdAvatar k={k} size={64} />
                <div className="lpeek__body">
                  <b>{k.name}</b>
                  <small>{t(`cities.${k.city}`)} · {pesoRange(k.rateMin, k.rateMax)}</small>
                  {k.checks.id && <Tag tone="ok" icon="check">{t('ya.family.hid')} · {monthLabel(t, k.checks.id)}</Tag>}
                </div>
              </div>
              <span className="lpeek__sample"><Tag tone="white">{t('common.sample')}</Tag></span>
            </div>
          )}
        </div>
      </section>
      <section className="lproof">
        {(['p1', 'p2', 'p3'] as const).map(k => <span key={k}><span className="lproof__icon"><Icon name="check" size={16} sw={2.6} /></span>{t(`welcome.${k}`)}</span>)}
      </section>
      <section className="how" id="how">
        <div className="how__head">
          <h2 className="how__title">{t('desk.landing.how')}</h2>
          <p className="muted">{t('desk.landing.howSub')}</p>
        </div>
        <div className="how__cols">
          <div className="how__col how__col--family">
            <div className="how__kicker"><Icon name="home" size={18} />{t('fam.account.kicker')}</div>
            <ol>{steps('f')}</ol>
            <Button kind="navy" block={false} iconRight="next" onClick={goFamily}>{t('welcome.familyTitle')}</Button>
          </div>
          <div className="how__col how__col--yaya">
            <div className="how__kicker"><Icon name="briefcase" size={18} />{t('ya.welcome.kicker')}</div>
            <ol>{steps('y')}</ol>
            <Button block={false} iconRight="next" onClick={goYaya}>{t('welcome.yayaTitle')}</Button>
          </div>
        </div>
      </section>
      <footer className="lfoot">
        <img src={asset('logo.png')} alt="YayaMatch" />
        <span className="flex1">{t('desk.landing.footer')}</span>
        {!LIVE && <span>{t('common.demoBadge')}</span>}
      </footer>
    </Screen>
  );
}

// Six code boxes with paste support. Used by the demo phone code and the live email code.
function OtpBoxes({ digits, setDigits, error, onComplete, label, onEdit }: {
  digits: string[]; setDigits: (d: string[]) => void; error: boolean; onComplete: (code: string) => void; label: string; onEdit?: () => void;
}) {
  const t = useT();
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  useEffect(() => { refs.current[0]?.focus(); }, []);
  const setAt = (i: number, v: string) => {
    const clean = v.replace(/\D/g, '');
    onEdit?.();
    if (clean.length > 1) { // paste
      const arr = clean.slice(0, 6).split('');
      const next = [...arr, ...Array(6 - arr.length).fill('')];
      setDigits(next);
      if (arr.length === 6) onComplete(arr.join(''));
      else refs.current[arr.length]?.focus();
      return;
    }
    const next = [...digits]; next[i] = clean; setDigits(next);
    if (clean && i < 5) refs.current[i + 1]?.focus();
    if (next.join('').length === 6) onComplete(next.join(''));
  };
  return (
    <div className={`otp mt-24${error ? ' is-error' : ''}`} role="group" aria-label={label}>
      {digits.map((d, i) => (
        <input key={i} ref={el => { refs.current[i] = el; }} value={d} inputMode="numeric" autoComplete={i === 0 ? 'one-time-code' : 'off'} maxLength={6}
          aria-label={t('auth.digit', { n: i + 1 })} data-testid={`otp-${i}`}
          onChange={e => setAt(i, (e.target as HTMLInputElement).value)}
          onKeyDown={e => { if (e.key === 'Backspace' && !digits[i] && i > 0) refs.current[i - 1]?.focus(); }} />
      ))}
    </div>
  );
}

function useCountdown(start: number) {
  const [left, setLeft] = useState(start);
  useEffect(() => {
    if (left <= 0) return;
    const id = window.setTimeout(() => setLeft(l => l - 1), 1000);
    return () => window.clearTimeout(id);
  }, [left]);
  return [left, setLeft] as const;
}

export function Otp({ side }: { side: 'family' | 'yaya' }) {
  const t = useT();
  const phone = useStore(s => s[side].phone);
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [err, setErr] = useState(false);
  const [left, setLeft] = useCountdown(30);
  const code = digits.join('');
  const submit = (c = code) => {
    if (c === DEMO_OTP) {
      verifyPhone(side);
      const st = getState()[side];
      if (side === 'family') nav(st.onboarded ? 'f-discover' : 'f-needs', undefined, { replace: true });
      else nav(st.onboarded ? 'y-families' : 'y-biodata', undefined, { replace: true });
    } else setErr(true);
  };
  const pretty = phone ? `${phone.slice(0, 3)} ${phone.slice(3, 6)} ${phone.slice(6)}` : '';
  return (
    <Screen tone={side === 'yaya' ? 'blush' : 'cream'} side={side}
      header={<TopBar back={side === 'family' ? 'f-account' : 'y-welcome'} />}
      nav={<SlimHeader back={side === 'family' ? 'f-account' : 'y-welcome'} />} brand={<BrandPanel side={side} kind="auth" />}
      footer={<Footer back={side === 'family' ? 'f-account' : 'y-welcome'}><Button onClick={() => submit()} disabled={code.length < 6} testId="otp-verify">{t('auth.verify')}</Button></Footer>}>
      <div className="pad mt-8">
        <h1 className="h1">{t('auth.otpTitle')}</h1>
        <p className="lead">{t('auth.otpBody', { phone: pretty })}</p>
        <OtpBoxes digits={digits} setDigits={setDigits} error={err} onComplete={submit} onEdit={() => setErr(false)} label={t('auth.otpTitle')} />
        {err && <div className="error" role="alert">{t('auth.otpWrong', { code: DEMO_OTP })}</div>}
        <Note className="mt-16" tone={side === 'yaya' ? 'white' : 'info'} icon="info">
          {t('auth.otpDemo', { code: DEMO_OTP })} · <button type="button" style={{ border: 0, background: 'none', padding: 0, color: 'var(--coral-deep)', fontWeight: 700 }}
            onClick={() => { setDigits(DEMO_OTP.split('')); submit(DEMO_OTP); }} data-testid="otp-demo">{t('auth.useDemo')}</button>
        </Note>
        <div className="row mt-18" style={{ justifyContent: 'space-between' }}>
          {left > 0 ? <span className="small muted">{t('auth.resendIn', { s: left })}</span>
            : <button type="button" className="topbar__link" style={{ padding: 0 }} onClick={() => { setLeft(30); toast(t('auth.resent')); }}>{t('auth.resend')}</button>}
          <button type="button" className="topbar__link" style={{ padding: 0 }} onClick={() => nav(side === 'family' ? 'f-account' : 'y-welcome')}>{t('auth.changeNumber')}</button>
        </div>
      </div>
    </Screen>
  );
}

export function NotFound() {
  const t = useT();
  return (
    <Screen tone="cream">
      <div className="empty" style={{ marginTop: 80 }}>
        <span className="empty__icon"><Icon name="search" size={28} /></span>
        <h1 className="h3">{t('notFound.title')}</h1>
        <p className="muted">{t('notFound.body')}</p>
        <Button block={false} to="welcome">{t('notFound.cta')}</Button>
      </div>
    </Screen>
  );
}

export function isValidPhone(p: string) { return /^9\d{9}$/.test(p); }

// =====================================================================
// Live sign-in (our own login server, /api/auth): Facebook, Google, or email + password. No SMS, no phone codes.
// =====================================================================

const FbMark = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#fff" /><path fill="#1877F2" d="M13.4 21.9v-7.1h2.4l.4-2.8h-2.8v-1.8c0-.8.2-1.4 1.4-1.4h1.5V6.3c-.3 0-1.1-.1-2.1-.1-2.1 0-3.6 1.3-3.6 3.7V12H8.2v2.8h2.4v7.1z" /></svg>
);

const SAMPLE_LOGINS = [
  { key: 'yaya', email: 'kristine.seed@example.com', photo: 'kristine.jpg' },
  { key: 'family', email: 'santos.seed@example.com', photo: null },
] as const;

/** Staging only (a seed password is configured): the two shared sample sign-ins. */
function SampleAccounts() {
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const go = (email: string) => { setBusy(email); void signInSample(email).then(ok => { if (!ok) setBusy(null); }); };
  return (
    <section className="samples" data-testid="samples" aria-label={t('live.samples.title')}>
      <div className="row gap-8"><b className="flex1 samples__title">{t('live.samples.title')}</b><Tag tone="warn">{t('live.samples.staging')}</Tag></div>
      <p className="samples__body">{t('live.samples.body')}</p>
      {SAMPLE_LOGINS.map(a => (
        <button key={a.key} type="button" className="list-row sample-row" disabled={!!busy} onClick={() => go(a.email)} data-testid={`sample-${a.key}`}>
          {a.photo ? <Avatar src={a.photo} size={44} /> : <Avatar initials="S" size={44} />}
          <div className="flex1"><b>{a.key === 'yaya' ? t('live.samples.yaya') : t('live.samples.family')}</b><small>{a.key === 'yaya' ? t('live.samples.yayaSub') : t('live.samples.familySub')}</small></div>
          {busy === a.email ? <span className="spinner" /> : <Tag tone="muted">{t('live.samples.tag')}</Tag>}
        </button>
      ))}
      <TestAccountSignIn disabled={!!busy} />
    </section>
  );
}

/** Staging only: sign in to a personal test account with a password (no reset, unlike the shared samples). */
function TestAccountSignIn({ disabled }: { disabled: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const go = () => {
    if (!email.trim() || !pw) return;
    setBusy(true);
    void signInTestAccount(email, pw).then(ok => { if (!ok) setBusy(false); });
  };
  if (!open) return <button type="button" className="textlink mt-12" onClick={() => setOpen(true)} data-testid="test-account-open">{t('live.samples.testOpen')}</button>;
  return (
    <div className="stack gap-12 mt-12" data-testid="test-account">
      <b className="samples__title">{t('live.samples.testTitle')}</b>
      <Field label={t('live.email.label')} value={email} type="email" inputMode="email" icon="mail" testId="test-email" onChange={v => setEmail(v.slice(0, 120))} onEnter={go} />
      <Field label={t('live.samples.testPassword')} value={pw} type="password" icon="lock" testId="test-password" onChange={v => setPw(v.slice(0, 128))} onEnter={go} />
      <Button onClick={go} disabled={disabled || busy || !email.trim() || !pw} testId="test-signin">{busy ? t('live.signin.working') : t('live.samples.testGo')}</Button>
    </div>
  );
}

/**
 * Google's official "Sign in with Google" button (Google Identity Services). Its ID token goes to our login server,
 * which checks it with Google's keys. If Google's script can't load (blocked, offline), a short note says so.
 */
function GoogleSignIn() {
  const t = useT();
  const lang = useStore(s => s.lang);
  const box = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'loading' | 'gis' | 'fallback'>('loading');
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0); // a new round draws the button again with a fresh nonce
  useEffect(() => {
    let alive = true;
    void (async () => {
      const loaded = await loadGis(lang);
      const el = box.current;
      if (!alive) return;
      if (!loaded || !el) { setMode('fallback'); return; }
      const shown = await renderGoogleButton(el, {
        lang,
        width: el.clientWidth || 320,
        onCredential: (idToken, rawNonce) => {
          setBusy(true);
          void signInWithGoogle(idToken, rawNonce).then(ok => {
            if (ok || !alive) return;
            setBusy(false);
            setRound(r => r + 1);
          });
        },
      });
      if (alive) setMode(shown ? 'gis' : 'fallback');
    })();
    return () => { alive = false; };
  }, [lang, round]);
  return (
    <div className="gsi" data-testid="signin-google-wrap" data-mode={mode}>
      {mode === 'fallback' && <p className="signin__fine" data-testid="signin-google-blocked">{t('live.signin.googleBlocked')}</p>}
      <div ref={box} className="gsi__btn" data-testid="signin-google-gis" aria-busy={busy} hidden={mode === 'fallback'} />
      {busy && <p className="signin__fine" role="status" data-testid="signin-google-busy">{t('live.signin.working')}</p>}
    </div>
  );
}

function SignInOptions() {
  const t = useT();
  // Facebook and Google show only once the login server has them set up (no redeploy needed then).
  // undefined = still checking (hidden); null = couldn't check (shown; the click checks again).
  const [on, setOn] = useState<Record<string, boolean> | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void socialProviders().then(p => { if (alive) setOn(p); });
    return () => { alive = false; };
  }, []);
  const show = (p: 'google' | 'facebook') => on === null || on?.[p] === true;
  return (
    <div className="signin" id="signin" data-testid="signin">
      <div className="signin__title">{t('live.signin.title')}</div>
      {show('facebook') && <button type="button" className="sbtn sbtn--fb" onClick={() => void signInWith('facebook')} data-testid="signin-facebook"><FbMark />{t('live.signin.facebook')}</button>}
      {show('google') && googleClientId() && <GoogleSignIn />}
      <button type="button" className="sbtn sbtn--email" onClick={() => nav('auth-email')} data-testid="signin-email"><Icon name="mail" size={20} />{t('live.signin.email')}</button>
      <p className="signin__fine">{t('live.signin.fine')}</p>
      {SEEDS_ON && <SampleAccounts />}
    </div>
  );
}

function SidePicker({ onPick, busy }: { onPick: (s: Side) => void; busy: Side | null }) {
  const t = useT();
  const L = useStore(s => s.live);
  return (
    <div className="signin sidepick" data-testid="side-picker">
      <div className="signin__title">{t('live.signin.pickSide')}</div>
      <p className="signin__fine" style={{ marginTop: -4 }}>{t('live.signin.pickSideSub')}</p>
      <button type="button" className="path path--family" onClick={() => onPick('family')} disabled={!!busy} data-testid="path-family">
        <span className="path__icon"><Icon name="home" size={24} /></span>
        <span className="flex1"><b>{t('welcome.familyTitle')}</b><small>{t('welcome.familySub')}</small></span>
        {busy === 'family' ? <span className="spinner" /> : <Icon name="next" size={22} />}
      </button>
      <button type="button" className="path path--yaya" onClick={() => onPick('yaya')} disabled={!!busy} data-testid="path-yaya">
        <span className="path__icon"><Icon name="briefcase" size={24} /></span>
        <span className="flex1"><b>{t('welcome.yayaTitle')}</b><small>{t('welcome.yayaSub')}</small></span>
        {busy === 'yaya' ? <span className="spinner" /> : <Icon name="next" size={22} />}
      </button>
      <div className="row gap-8 sidepick__who">
        <span className="flex1">{t('live.signin.signedInAs', { email: L?.email ?? '' })}</span>
        {L?.role === 'admin' && <button type="button" className="textlink" onClick={() => nav('admin')} data-testid="open-admin">{t('live.admin')}</button>}
        <button type="button" className="textlink" onClick={() => logout('family')} data-testid="signout">{t('live.signin.signOut')}</button>
      </div>
    </div>
  );
}

function LiveWelcome() {
  const t = useT();
  const L = useStore(s => s.live);
  const desk = useIsDesktop();
  const [busy, setBusy] = useState<Side | null>(null);
  const signedIn = L?.status === 'in';
  const pick = (side: Side) => {
    if (busy) return; // the landing's own buttons stay clickable while the first choice saves
    setBusy(side);
    enterSide(side);
    settle(chooseSide(side), saved => { setBusy(null); if (saved) nav(saved === 'family' ? 'f-needs' : 'y-biodata'); });
  };
  const toSignin = () => document.getElementById('signin')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const cta = signedIn ? <SidePicker onPick={pick} busy={busy} /> : <SignInOptions />;
  if (desk) {
    return <Landing goFamily={signedIn ? () => pick('family') : toSignin} goYaya={signedIn ? () => pick('yaya') : toSignin}
      onLogin={signedIn ? () => logout('family') : toSignin} loginLabel={signedIn ? t('live.signin.signOut') : undefined} cta={<div className="lhero__cta">{cta}</div>} />;
  }
  return (
    <Screen tone="cream" label="YayaMatch">
      <div className="row" style={{ justifyContent: 'space-between', padding: 'calc(20px + var(--safe-t)) 20px 0' }}>
        <img src={asset('logo.png')} alt="YayaMatch" style={{ height: 34, width: 'auto' }} />
        <LangToggle />
      </div>
      <div className="hero"><img src={asset('welcome-hero.jpg')} alt={t('welcome.heroAlt')} /></div>
      <div className="pad mt-22">
        <h1 className="h1">{t('welcome.title')}</h1>
        <p className="lead"><strong style={{ color: 'var(--navy)', fontWeight: 600 }}>{t('welcome.leadStrong')}</strong> {t('welcome.lead')}</p>
      </div>
      <div className="pad-s mt-22">{cta}</div>
      <div className="stack gap-12 mt-24" style={{ padding: '0 24px 28px', alignItems: 'center' }}>
        <div className="proofs">
          <span><Icon name="check" size={15} />{t('welcome.p1')}</span>
          <span><Icon name="check" size={15} />{t('welcome.p2')}</span>
          <span><Icon name="check" size={15} />{t('welcome.p3')}</span>
        </div>
      </div>
    </Screen>
  );
}

const EMAIL_KEY = 'ym-auth-email';
const savedEmail = () => { try { return getUi().authEmail || sessionStorage.getItem(EMAIL_KEY) || ''; } catch { return getUi().authEmail; } };
const keepEmail = (e: string) => { setUi({ authEmail: e }); try { sessionStorage.setItem(EMAIL_KEY, e); } catch { /* ignore */ } };
const validEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const providerName = (p?: string[]) => (p?.includes('google') ? 'Google' : p?.includes('facebook') ? 'Facebook' : null);

/** Email + password: create an account (signed in at once, no confirmation email) or sign in. */
export function AuthEmail() {
  const t = useT();
  const [mode, setMode] = useState<'up' | 'in'>(() => (getUi().authMode === 'in' ? 'in' : 'up'));
  const [email, setEmail] = useState(savedEmail);
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [emailErr, setEmailErr] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const switchMode = (m: 'up' | 'in') => { setMode(m); setUi({ authMode: m }); setPwErr(null); setNote(null); };
  const submit = () => {
    if (busy) return;
    const e = email.trim().toLowerCase();
    setNote(null);
    if (!validEmail(e)) { setEmailErr(t('live.email.invalid')); return; }
    if (mode === 'up' && [...pw].length < 8) { setPwErr(t('live.email.weak')); return; }
    if (!pw) { setPwErr(t('live.email.wrong')); return; }
    keepEmail(e);
    setBusy(true);
    void emailSignIn(mode, e, pw).then(r => {
      if (r.ok) return; // signed in: the router moves on
      setBusy(false);
      const prov = providerName(r.providers);
      switch (r.error) {
        case 'bad_email': setEmailErr(t('live.email.invalid')); break;
        case 'weak_password': setPwErr(t('live.email.weak')); break;
        case 'wrong': setPwErr(t('live.email.wrong')); break;
        case 'email_taken':
          if (r.hasPassword === false && prov) setNote(t('live.email.takenSocial', { provider: prov }));
          else { setMode('in'); setUi({ authMode: 'in' }); setNote(t('live.email.taken')); }
          break;
        case 'no_password': setNote(t('live.email.noPassword', { provider: prov ?? 'Google' })); break;
        case 'locked': setNote(t('live.email.locked')); break;
        case 'disabled': setNote(t('live.email.disabled')); break;
        case 'too_many': setNote(t('live.err.tooMany')); break;
        case 'network': setNote(t('live.err.network')); break;
        case 'not_configured': setNote(t('live.email.notSet')); break;
        default: setNote(t('live.err.generic'));
      }
    });
  };
  return (
    <Screen tone="cream" side="family" header={<TopBar back="welcome" />} nav={<SlimHeader back="welcome" />} brand={<BrandPanel side="family" kind="auth" />}
      footer={<Footer back="welcome"><Button onClick={submit} disabled={busy} testId="email-go">{busy ? t('live.signin.working') : mode === 'up' ? t('live.email.goUp') : t('live.email.goIn')}</Button><div className="footer__fine">{t('auth.terms')}</div></Footer>}>
      <div className="pad">
        <Segmented label={t('live.signin.title')} value={mode} onChange={switchMode} testId="email-mode"
          options={[{ v: 'up', label: t('live.email.tabUp') }, { v: 'in', label: t('live.email.tabIn') }]} />
        <h1 className="h1 h1--xl mt-18" data-testid="email-title">{mode === 'up' ? t('live.email.titleUp') : t('live.email.titleIn')}</h1>
        <p className="lead">{mode === 'up' ? t('live.email.bodyUp') : t('live.email.bodyIn')}</p>
        {/* A real form with autocomplete hints, so browsers and password managers can fill and save the sign-in.
            Enter and the footer button both call submit(); the form itself never posts. */}
        <form className="stack gap-12 mt-18" onSubmit={e => e.preventDefault()} noValidate data-testid="email-form">
          <Field label={t('live.email.label')} value={email} type="email" inputMode="email" icon="mail" placeholder={t('live.email.ph')} testId="email"
            name="email" autoComplete="username"
            onChange={v => { setEmail(v.slice(0, 120)); setEmailErr(null); setNote(null); }} onEnter={submit} error={emailErr} />
          <Field label={t('live.email.pw')} value={pw} type={show ? 'text' : 'password'} icon="lock" testId="password"
            name="password" autoComplete={mode === 'up' ? 'new-password' : 'current-password'}
            hint={mode === 'up' ? t('live.email.pwHint') : undefined} error={pwErr}
            onChange={v => { setPw(v.slice(0, 72)); setPwErr(null); setNote(null); }} onEnter={submit} />
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <button type="button" className="topbar__link" style={{ padding: 0 }} onClick={() => setShow(x => !x)} data-testid="password-show">{show ? t('live.email.hide') : t('live.email.show')}</button>
            {mode === 'in' && <button type="button" className="topbar__link" style={{ padding: 0 }} onClick={() => { keepEmail(email.trim().toLowerCase()); nav('auth-forgot'); }} data-testid="forgot-open">{t('live.email.forgot')}</button>}
          </div>
          {note && <Note tone="warn" icon="info" className="mt-8"><span data-testid="email-note">{note}</span></Note>}
        </form>
        <div className="spacer" />
      </div>
    </Screen>
  );
}

/** "Forgot password?": a reset link by email. */
export function AuthForgot() {
  const t = useT();
  const [email, setEmail] = useState(savedEmail);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const submit = () => {
    if (busy) return;
    const e = email.trim().toLowerCase();
    if (!validEmail(e)) { setErr(t('live.email.invalid')); return; }
    keepEmail(e);
    setBusy(true);
    void forgotPassword(e).then(r => {
      setBusy(false);
      if (r === 'sent') setSent(e);
      else setErr(r === 'off' ? t('live.forgot.off') : r === 'limit' ? t('live.err.tooMany') : t('live.err.generic'));
    });
  };
  return (
    <Screen tone="cream" side="family" header={<TopBar back="auth-email" />} nav={<SlimHeader back="auth-email" />} brand={<BrandPanel side="family" kind="auth" />}
      footer={<Footer back="auth-email">{sent
        ? <Button onClick={() => { setUi({ authMode: 'in' }); nav('auth-email'); }} testId="forgot-back">{t('live.forgot.back')}</Button>
        : <Button onClick={submit} disabled={busy} testId="forgot-send">{busy ? t('live.signin.working') : t('live.forgot.send')}</Button>}</Footer>}>
      <div className="pad">
        <Tag tone="white" icon="lock">{t('live.email.forgot')}</Tag>
        {sent ? <>
          <h1 className="h1 h1--xl mt-12">{t('live.forgot.sentT')}</h1>
          <p className="lead" data-testid="forgot-sent">{t('live.forgot.sentB', { email: sent })}</p>
        </> : <>
          <h1 className="h1 h1--xl mt-12">{t('live.forgot.title')}</h1>
          <p className="lead">{t('live.forgot.body')}</p>
          <div className="mt-24">
            <Field label={t('live.email.label')} value={email} type="email" inputMode="email" icon="mail" placeholder={t('live.email.ph')} testId="forgot-email"
              name="email" autoComplete="username"
              onChange={v => { setEmail(v.slice(0, 120)); setErr(null); }} onEnter={submit} error={err} />
          </div>
        </>}
        <div className="spacer" />
      </div>
    </Screen>
  );
}

/** From the emailed link (?reset=…#auth-reset): choose a new password, then signed in. */
export function AuthReset() {
  const t = useT();
  const token = BOOT.reset ?? '';
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dead, setDead] = useState(!token);
  const [busy, setBusy] = useState(false);
  const submit = () => {
    if (busy || dead) return;
    if ([...pw].length < 8) { setErr(t('live.email.weak')); return; }
    setBusy(true);
    void resetPassword(token, pw).then(r => {
      if (r === 'ok') { BOOT.reset = undefined; toast(t('live.reset.done')); nav('welcome', undefined, { replace: true }); return; }
      setBusy(false);
      if (r === 'invalid') setDead(true);
      else setErr(r === 'weak' ? t('live.email.weak') : r === 'limit' ? t('live.err.tooMany') : t('live.err.generic'));
    });
  };
  return (
    <Screen tone="cream" side="family" header={<TopBar back="welcome" />} nav={<SlimHeader back="welcome" />} brand={<BrandPanel side="family" kind="auth" />}
      footer={<Footer back="welcome">{dead
        ? <Button onClick={() => nav('auth-forgot')} testId="reset-again">{t('live.reset.again')}</Button>
        : <Button onClick={submit} disabled={busy} testId="reset-go">{busy ? t('live.signin.working') : t('live.reset.go')}</Button>}</Footer>}>
      <div className="pad">
        <Tag tone="white" icon="lock">{t('live.email.forgot')}</Tag>
        <h1 className="h1 h1--xl mt-12">{t('live.reset.title')}</h1>
        {dead ? <Note tone="warn" icon="info" className="mt-16"><span data-testid="reset-dead">{token ? t('live.reset.invalid') : t('live.reset.missing')}</span></Note> : <>
          <p className="lead">{t('live.reset.body')}</p>
          <form className="stack gap-12 mt-24" onSubmit={e => e.preventDefault()} noValidate>
            <Field label={t('live.reset.label')} value={pw} type={show ? 'text' : 'password'} icon="lock" testId="reset-password"
              name="new-password" autoComplete="new-password"
              onChange={v => { setPw(v.slice(0, 72)); setErr(null); }} onEnter={submit} error={err} />
            <button type="button" className="topbar__link" style={{ padding: 0, alignSelf: 'flex-start' }} onClick={() => setShow(x => !x)}>{show ? t('live.email.hide') : t('live.email.show')}</button>
          </form>
        </>}
        <div className="spacer" />
      </div>
    </Screen>
  );
}

/** While the session is restored and the first data loads. */
export function Booting() {
  const t = useT();
  return (
    <div className="booting" role="status" aria-live="polite" data-testid="booting">
      <img src={asset('logo.png')} alt="YayaMatch" />
      <span className="spinner" style={{ width: 32, height: 32, borderWidth: 4 }} />
      <span className="small muted">{t('live.loading')}</span>
    </div>
  );
}
