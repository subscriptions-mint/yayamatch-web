-- Launch clean-up, run on the live project on Dec 9, 2026 (owner's go-ahead).
-- Kept here as a record; it has already been applied. The undo is at the bottom.
--
-- 1. Hide every sample profile from real users (what the admin "Show sample profiles" switch does).
--    Existing matches with a sample stay readable to the person in them.
-- 2. Stop hidden samples from liking each new user when they finish onboarding.
-- 3. Turn off the two shared sample sign-ins (Kristine, Santos). Their password was in the
--    staging build, so anyone could still sign in with it after the button was gone.
--    YM_SEED_PASSWORD was also taken off Vercel Production (it stays on Preview only).

update public.helpers  set visible = false where public.is_sample(id) and visible;
update public.families set visible = false where public.is_sample(id) and visible;

update public.profiles set seed_likes_new = false where is_seed and not demo_login and seed_likes_new;

update auth.users set banned_until = '2999-12-31 00:00:00+00'
where id in (select id from public.profiles where demo_login);

-- ---------- Undo ----------
-- update public.helpers  set visible = true where public.is_sample(id);
-- update public.families set visible = true where public.is_sample(id);
-- update public.profiles set seed_likes_new = true where id in (
--   '05751ef6-8ee7-4791-af3b-0aece6aa9c92','17413608-e5f3-4b5e-a51d-79cdc6c74fe9','2d3dbb7a-4373-4a92-a836-2eb5de81718d',
--   '42b23abf-7a61-4c55-ab76-d3c0922dd92f','5c4d8345-45fe-4353-a826-8ff7dd978b4f','5cb33c17-3672-46e2-aacb-d3d47e7da0b4',
--   '762a2b7e-31b7-434a-a2df-8f05b87f3a8a','7eed4a85-8b15-4445-ad3d-ba6bf6b052fb','86e32c90-aaf3-4c48-ac8b-261b434b0884',
--   '8c17006e-1cec-44c8-a079-7d04e3ab8d66','961e64f3-5569-4c45-a795-c60d941fabd1','96bda845-5899-4a04-af05-726856f6d627',
--   '98bb9674-a4d3-431f-a616-ca30e3cf0732','9c8bb0a7-e640-46c0-ae19-e60a68ff81f6','a2e725f0-4e4b-47d5-a2ae-f60f600ae698',
--   'c78cd49d-c1d8-4b24-a811-ae40c668b9a6','e44f469b-d56a-431d-a28b-97672a4caf26','fb042f60-9f1d-4c80-ac52-ac4ee0cd03fe');
-- update auth.users set banned_until = null where id in (select id from public.profiles where demo_login);
-- (and put YM_SEED_PASSWORD back on Production in Vercel, then redeploy)
