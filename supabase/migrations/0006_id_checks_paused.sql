-- 0006: pause the ID-check requirement until Didit is connected (owner's go-ahead, Dec 9, 2026).
-- Without Didit keys the only "check" was a test-mode button that passed anyone, so the
-- "ID checked" label meant nothing. Until real checks run, chats open without one.
-- To turn the requirement back on when Didit is live: redefine id_checks_required() to return true,
-- and build the app with YM_ID_CHECKS=on (or remove idChecks from live.config.json).

create or replace function public.id_checks_required() returns boolean
language sql immutable set search_path = public as $$ select false $$;

create or replace function public.can_send(m uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  mt matches%rowtype;
  sent int;
  open_chats int;
begin
  select * into mt from matches where id = m;
  if mt.id is null or (me <> mt.family_id and me <> mt.helper_id) then return 'denied'; end if;
  if is_blocked_between(mt.family_id, mt.helper_id) then return 'blocked'; end if;
  -- both sides need a passed ID check before they can message (while ID checks are required)
  if public.id_checks_required()
     and not exists (select 1 from checks c where c.user_id = me and c.kind in ('id', 'household_id') and c.status = 'passed') then
    return 'needs_id';
  end if;
  if me = mt.helper_id then return 'ok'; end if;
  if chat_unlocked(me, mt.helper_id) then return 'ok'; end if;
  select count(*) into sent from messages where match_id = m and sender_id = me and kind = 'text';
  if sent >= 1 then return 'locked'; end if;
  select count(distinct match_id) into open_chats from messages where sender_id = me and kind = 'text';
  if open_chats >= 3 then return 'capped'; end if;
  return 'ok';
end $$;

-- The test-mode "passes" on real accounts were not real checks: remove them so no profile shows
-- "ID checked" until Didit has checked it. On Dec 9 these were 3 team test accounts (kind 'id', vendor 'test':
-- 2 passed on 2026-11-17, 1 pending since then).
delete from public.checks c
using public.profiles p
where p.id = c.user_id and not p.is_seed and c.kind in ('id', 'household_id') and c.vendor = 'test';
