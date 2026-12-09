-- YayaMatch's own sign-in (Dec 9, 2026). Supabase Auth no longer signs anyone in.
--
-- The login server (/api/auth in the yayamatch-web Vercel project) checks email + password, Google and Facebook,
-- keeps sessions, and signs a short access token (ES256) for each signed-in request. Supabase is set to trust
-- that token (Authentication > Third-Party Auth > Custom OIDC, issuer https://yayamatch-web-opal.vercel.app/api/auth).
-- The token's `sub` is the account id and its `role` is `authenticated`, so auth.uid() and every existing
-- RLS policy, RPC, Storage and Realtime rule keep working unchanged.
--
-- Accounts, Google/Facebook links, sessions, reset links and the signing key live in the `login` schema, which
-- the public API does not expose. The login server reaches it only through the login_* functions below, and
-- only the service role may call them.
--
-- Existing accounts move over with the same ids (so all their data stays theirs) and the same password hashes
-- (Supabase Auth used bcrypt, which pgcrypto checks). Until the switch, sign-ups through the old Supabase Auth
-- flow still get a login account (trigger below), so the live app keeps working while the new login is tested.

create schema if not exists login;
revoke all on schema login from public, anon, authenticated;

-- ---------- tables ----------
create table if not exists login.accounts (
  id uuid primary key default gen_random_uuid(),
  email text unique check (email is null or email = lower(btrim(email))),
  -- proved by Google, Facebook, a reset link, or Supabase's old email codes. An email + password sign-up does not
  -- prove it (no confirmation email, by design); a later Google/Facebook sign-in with that email does.
  email_verified boolean not null default false,
  password_hash text,                        -- bcrypt (pgcrypto); null = no password, signs in with Google/Facebook
  disabled boolean not null default false,
  failed_logins int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  last_sign_in_at timestamptz
);

create table if not exists login.identities (
  provider text not null check (provider in ('google', 'facebook')),
  subject text not null,                     -- Google's `sub` / Facebook's app-scoped user id
  account_id uuid not null references login.accounts(id) on delete cascade,
  email text,
  created_at timestamptz not null default now(),
  primary key (provider, subject)
);
create index if not exists identities_account_idx on login.identities (account_id);

create table if not exists login.sessions (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references login.accounts(id) on delete cascade,
  token_hash text not null unique,           -- SHA-256 (hex) of the session cookie; the cookie itself is never stored
  method text not null check (method in ('password', 'google', 'facebook', 'reset')),
  user_agent text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index if not exists sessions_account_idx on login.sessions (account_id);

create table if not exists login.resets (
  token_hash text primary key,               -- SHA-256 (hex) of the link's token
  account_id uuid not null references login.accounts(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists resets_account_idx on login.resets (account_id);

-- The ES256 key the login server signs access tokens with. The server makes it on first use (nobody sees or
-- handles the private half); /api/auth/jwks publishes the public half for Supabase.
create table if not exists login.keys (
  kid text primary key,
  private_jwk jsonb not null,
  public_jwk jsonb not null,
  created_at timestamptz not null default now(),
  retired_at timestamptz
);
create unique index if not exists keys_one_current on login.keys ((retired_at is null)) where retired_at is null;

create table if not exists login.rate (
  bucket text primary key,
  hits int not null,
  window_start timestamptz not null
);

-- Facebook's data-deletion requests (Meta calls us when someone removes the app from their Facebook settings).
create table if not exists login.fb_deletions (
  code text primary key,
  subject text not null,
  account_id uuid,
  created_at timestamptz not null default now()
);

alter table login.accounts enable row level security;
alter table login.identities enable row level security;
alter table login.sessions enable row level security;
alter table login.resets enable row level security;
alter table login.keys enable row level security;
alter table login.rate enable row level security;
alter table login.fb_deletions enable row level security;
revoke all on all tables in schema login from public, anon, authenticated;

create or replace function login.norm_email(p text) returns text
language sql immutable set search_path = '' as $$ select nullif(lower(btrim(p)), '') $$;

create or replace function login.providers_of(p_account uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(distinct provider), '[]'::jsonb) from login.identities where account_id = p_account
$$;

-- ---------- move the existing accounts over (same ids, same bcrypt hashes) ----------
insert into login.accounts (id, email, email_verified, password_hash, disabled, created_at, last_sign_in_at)
select u.id, login.norm_email(u.email), u.email_confirmed_at is not null, nullif(u.encrypted_password, ''),
       coalesce(u.banned_until > now(), false), u.created_at, u.last_sign_in_at
from auth.users u
on conflict do nothing;

insert into login.identities (provider, subject, account_id, email, created_at)
select i.provider, i.provider_id, i.user_id, login.norm_email(i.identity_data->>'email'), i.created_at
from auth.identities i
join login.accounts a on a.id = i.user_id
where i.provider in ('google', 'facebook')
on conflict do nothing;

-- Profiles now belong to login accounts.
alter table public.profiles drop constraint if exists profiles_id_fkey;
alter table public.profiles add constraint profiles_id_fkey foreign key (id) references login.accounts(id) on delete cascade;

-- Until the switch: an account made through the old Supabase Auth flow also gets a login account.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into login.accounts (id, email, email_verified, password_hash)
  values (new.id, login.norm_email(new.email), true, nullif(new.encrypted_password, ''))
  on conflict do nothing;
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name'))
  on conflict (id) do nothing;
  return new;
end $$;

-- ---------- who is calling (edge functions ask PostgREST with the caller's token) ----------
create or replace function public.whoami() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when auth.uid() is null then null
    else jsonb_build_object('id', auth.uid(), 'email', (select p.email from public.profiles p where p.id = auth.uid())) end
$$;
revoke all on function public.whoami() from public, anon;
grant execute on function public.whoami() to authenticated, service_role;

-- ---------- login server functions (service role only) ----------
create or replace function login.new_profile(p_id uuid, p_email text, p_name text) returns void
language sql security definer set search_path = '' as $$
  insert into public.profiles (id, email, display_name) values (p_id, p_email, nullif(btrim(p_name), ''))
  on conflict (id) do nothing
$$;

-- Email + password sign-up. No confirmation email: the account works straight away.
create or replace function public.login_signup(p_email text, p_password text, p_name text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e text := login.norm_email(p_email);
  a login.accounts;
begin
  if e is null or e !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(e) > 254 then
    return jsonb_build_object('error', 'bad_email');
  end if;
  if p_password is null or char_length(p_password) < 8 or octet_length(p_password) > 72 then
    return jsonb_build_object('error', 'weak_password');
  end if;
  select * into a from login.accounts where email = e;
  if found then
    return jsonb_build_object('error', 'email_taken', 'providers', login.providers_of(a.id), 'has_password', a.password_hash is not null);
  end if;
  insert into login.accounts (email, password_hash, last_sign_in_at)
  values (e, extensions.crypt(p_password, extensions.gen_salt('bf', 10)), now())
  returning * into a;
  perform login.new_profile(a.id, e, p_name);
  return jsonb_build_object('id', a.id, 'email', a.email, 'created', true);
exception when unique_violation then
  return jsonb_build_object('error', 'email_taken');
end $$;

-- Email + password sign-in. 10 wrong passwords in a row lock the account for 15 minutes.
create or replace function public.login_password(p_email text, p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e text := login.norm_email(p_email);
  a login.accounts;
begin
  select * into a from login.accounts where email = e for update;
  if not found then
    perform extensions.crypt(coalesce(p_password, ''), extensions.gen_salt('bf', 10)); -- same time as a real check
    return jsonb_build_object('error', 'wrong');
  end if;
  if a.disabled then return jsonb_build_object('error', 'disabled'); end if;
  if a.locked_until is not null and a.locked_until > now() then
    return jsonb_build_object('error', 'locked', 'until', a.locked_until);
  end if;
  if a.password_hash is null then
    return jsonb_build_object('error', 'no_password', 'providers', login.providers_of(a.id));
  end if;
  if extensions.crypt(coalesce(p_password, ''), a.password_hash) is distinct from a.password_hash then
    update login.accounts set
      failed_logins = case when failed_logins + 1 >= 10 then 0 else failed_logins + 1 end,
      locked_until = case when failed_logins + 1 >= 10 then now() + interval '15 minutes' else locked_until end
    where id = a.id;
    return jsonb_build_object('error', 'wrong');
  end if;
  update login.accounts set failed_logins = 0, locked_until = null, last_sign_in_at = now() where id = a.id;
  return jsonb_build_object('id', a.id, 'email', a.email);
end $$;

-- Google / Facebook. The login server has already checked the token with Google or Facebook.
-- Links by provider id first, then by a verified email. If the matching account was made with email + password
-- and its email was never proved, the person who just proved it owns it: the old password and sessions end.
create or replace function public.login_social(p_provider text, p_subject text, p_email text, p_email_verified boolean, p_name text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e text := login.norm_email(p_email);
  acc uuid;
  a login.accounts;
  made boolean := false;
begin
  if p_provider not in ('google', 'facebook') or coalesce(p_subject, '') = '' then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select account_id into acc from login.identities where provider = p_provider and subject = p_subject;
  if acc is null and e is not null and coalesce(p_email_verified, false) then
    select * into a from login.accounts where email = e for update;
    if found then
      acc := a.id;
      if not a.email_verified then
        update login.accounts set password_hash = null, email_verified = true, failed_logins = 0, locked_until = null where id = acc;
        update login.sessions set revoked_at = now() where account_id = acc and revoked_at is null;
      end if;
      insert into login.identities (provider, subject, account_id, email) values (p_provider, p_subject, acc, e)
      on conflict do nothing;
    end if;
  end if;
  if acc is null then
    insert into login.accounts (email, email_verified)
    values (case when coalesce(p_email_verified, false) and not exists (select 1 from login.accounts x where x.email = e) then e end,
            coalesce(p_email_verified, false) and e is not null)
    returning id into acc;
    insert into login.identities (provider, subject, account_id, email) values (p_provider, p_subject, acc, e);
    perform login.new_profile(acc, (select email from login.accounts where id = acc), p_name);
    made := true;
  end if;
  select * into a from login.accounts where id = acc;
  if a.disabled then return jsonb_build_object('error', 'disabled'); end if;
  update login.accounts set last_sign_in_at = now() where id = acc;
  return jsonb_build_object('id', a.id, 'email', a.email, 'created', made);
end $$;

create or replace function public.login_session_start(p_account uuid, p_token_hash text, p_method text, p_user_agent text default null, p_days int default 60)
returns uuid language sql security definer set search_path = '' as $$
  insert into login.sessions (account_id, token_hash, method, user_agent, expires_at)
  values (p_account, p_token_hash, p_method, left(p_user_agent, 300), now() + make_interval(days => least(greatest(p_days, 1), 90)))
  returning id
$$;

-- A session cookie is good for 60 days from its last use.
create or replace function public.login_session_check(p_token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s login.sessions;
  a login.accounts;
begin
  select * into s from login.sessions where token_hash = p_token_hash;
  if not found or s.revoked_at is not null or s.expires_at < now() then return jsonb_build_object('error', 'no_session'); end if;
  select * into a from login.accounts where id = s.account_id;
  if not found or a.disabled then return jsonb_build_object('error', 'no_session'); end if;
  if s.last_used_at < now() - interval '1 hour' then
    update login.sessions set last_used_at = now(), expires_at = greatest(expires_at, now() + interval '60 days') where id = s.id;
  end if;
  return jsonb_build_object('id', a.id, 'email', a.email, 'session_id', s.id);
end $$;

create or replace function public.login_session_end(p_token_hash text) returns void
language sql security definer set search_path = '' as $$
  update login.sessions set revoked_at = now() where token_hash = p_token_hash and revoked_at is null
$$;

-- "Forgot password": at most 3 links an hour per account. Says nothing about whether the email exists;
-- the login server answers the same either way.
create or replace function public.login_reset_start(p_email text, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a login.accounts;
begin
  select * into a from login.accounts where email = login.norm_email(p_email);
  if not found or a.disabled then return jsonb_build_object('error', 'no_account'); end if;
  if (select count(*) from login.resets where account_id = a.id and created_at > now() - interval '1 hour') >= 3 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into login.resets (token_hash, account_id, expires_at) values (p_token_hash, a.id, now() + interval '1 hour');
  return jsonb_build_object('id', a.id, 'email', a.email);
end $$;

-- Sets the new password, proves the email, and ends every other session.
create or replace function public.login_reset_finish(p_token_hash text, p_password text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r login.resets;
  a login.accounts;
begin
  if p_password is null or char_length(p_password) < 8 or octet_length(p_password) > 72 then
    return jsonb_build_object('error', 'weak_password');
  end if;
  select * into r from login.resets where token_hash = p_token_hash for update;
  if not found or r.used_at is not null or r.expires_at < now() then return jsonb_build_object('error', 'invalid'); end if;
  select * into a from login.accounts where id = r.account_id;
  if not found or a.disabled then return jsonb_build_object('error', 'invalid'); end if;
  update login.resets set used_at = now() where account_id = a.id and used_at is null;
  update login.accounts set password_hash = extensions.crypt(p_password, extensions.gen_salt('bf', 10)),
    email_verified = true, failed_logins = 0, locked_until = null, last_sign_in_at = now()
  where id = a.id;
  update login.sessions set revoked_at = now() where account_id = a.id and revoked_at is null;
  return jsonb_build_object('id', a.id, 'email', a.email);
end $$;

create or replace function public.login_key_current() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('kid', kid, 'private_jwk', private_jwk) from login.keys where retired_at is null
$$;

-- Saves a new key only if there is none yet (two cold starts at once keep the first), then returns the current one.
create or replace function public.login_key_add(p_kid text, p_private jsonb, p_public jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  insert into login.keys (kid, private_jwk, public_jwk) values (p_kid, p_private, p_public) on conflict do nothing;
  return (select jsonb_build_object('kid', kid, 'private_jwk', private_jwk) from login.keys where retired_at is null);
end $$;

-- Public halves, including keys retired in the last 2 days (tokens they signed may still be in use).
create or replace function public.login_keys_public() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(public_jwk order by created_at desc), '[]'::jsonb)
  from login.keys where retired_at is null or retired_at > now() - interval '2 days'
$$;

-- Counts a hit in a fixed window; true while the bucket is within its limit.
create or replace function public.login_rate_hit(p_bucket text, p_limit int, p_window_seconds int)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  n int;
begin
  insert into login.rate as r (bucket, hits, window_start) values (left(p_bucket, 200), 1, now())
  on conflict (bucket) do update set
    hits = case when r.window_start < now() - make_interval(secs => p_window_seconds) then 1 else r.hits + 1 end,
    window_start = case when r.window_start < now() - make_interval(secs => p_window_seconds) then now() else r.window_start end
  returning hits into n;
  if random() < 0.01 then delete from login.rate where window_start < now() - interval '1 day'; end if;
  return n <= p_limit;
end $$;

-- Facebook asked us to delete the data we got from Facebook: drop the link (id, email) and keep a receipt.
create or replace function public.login_fb_delete(p_subject text, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  acc uuid;
begin
  delete from login.identities where provider = 'facebook' and subject = p_subject returning account_id into acc;
  insert into login.fb_deletions (code, subject, account_id) values (p_code, p_subject, acc);
  return jsonb_build_object('code', p_code, 'found', acc is not null);
end $$;

create or replace function public.login_fb_deletion_status(p_code text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('code', code, 'at', created_at) from login.fb_deletions where code = p_code
$$;

-- "Delete my account" (edge function delete-account): the login account goes, and with it the profile and
-- everything that cascades from it. Any old Supabase Auth row for the same id goes too.
create or replace function public.login_delete_account(p_account uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  n int;
begin
  delete from login.accounts where id = p_account;
  get diagnostics n = row_count;
  begin
    delete from auth.users where id = p_account;
  exception when others then
    null; -- the old auth row is unused; leaving it is harmless
  end;
  return n > 0;
end $$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'login\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'login' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
