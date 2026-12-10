-- The switch to YayaMatch's own sign-in (Dec 10, 2026). Supabase Auth is no longer used at all.
--
-- 1. A sign-up through Supabase Auth no longer makes a YayaMatch account: the trigger on auth.users does
--    nothing now. Without a login account there is no profile (profiles.id references login.accounts), so a
--    Supabase Auth user can't use the app.
-- 2. Every Supabase Auth user is banned, so Supabase Auth hands out no new sessions. The people behind them
--    keep their accounts: the same ids live on in login.accounts and sign in through /api/auth.
--
-- To undo (only if going back to Supabase Auth): restore handle_new_user from 0008 and
--   update auth.users set banned_until = null where banned_until = '2999-12-30 00:00:00+00';
-- (this ban uses Dec 30, 2999; the 2 shared sample sign-ins were banned before with Dec 31 and stay banned).

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  return new; -- sign-ups happen on our own login server now (/api/auth), not in Supabase Auth
end $$;

update auth.users set banned_until = '2999-12-30 00:00:00+00'
where banned_until is null or banned_until < now();
