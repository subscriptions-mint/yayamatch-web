-- A new account may change its side (family or yaya) until it has a card.
--
-- Before this, the first side a person tapped was kept for good: tapping "I'm a yaya", going back and
-- tapping "I'm a family" returned 204 but left the side as yaya, so finishing the family setup failed
-- with "new row violates row-level security policy for table families". Now the side stays open while
-- the account has no families/helpers row and has not finished onboarding; once either exists it is
-- fixed, as before. Finishing onboarding also can no longer be undone by the user.
--
-- Undo: re-run the guard_profile() body from 0002_samples.sql.

create or replace function public.guard_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() and auth.uid() is not null then
    new.role := old.role;
    new.is_seed := old.is_seed;
    new.seed_likes_new := old.seed_likes_new;
    new.demo_login := old.demo_login;
    if old.onboarded then new.onboarded := true; end if;
    if old.side is not null and new.side is distinct from old.side and (
         old.onboarded
         or exists (select 1 from public.families f where f.id = old.id)
         or exists (select 1 from public.helpers h where h.id = old.id)
       ) then
      new.side := old.side;
    end if;
    if new.side is null then new.side := old.side; end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke execute on function public.guard_profile() from authenticated, anon, public;
