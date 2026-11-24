-- 0005: speed fixes from the Supabase performance advisor. No change to who can see or change what.
--
-- 1. Row security policies: call auth.uid() once per query, not once per row, by wrapping it
--    as (select auth.uid()). Same rule, same result; Postgres just evaluates it a single time.
-- 2. Indexes on foreign keys that had none, so lookups and deletes on those columns stay fast.

do $$
declare
  p record;
  q text;
  c text;
  stmt text;
begin
  for p in
    select tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (coalesce(qual, '') like '%auth.uid()%' or coalesce(with_check, '') like '%auth.uid()%')
  loop
    -- skip anything already wrapped, so this file is safe to run twice
    q := case when p.qual is null then null
              else replace(replace(p.qual, '( SELECT auth.uid() AS uid)', '__UID__'), 'auth.uid()', '(select auth.uid())') end;
    c := case when p.with_check is null then null
              else replace(replace(p.with_check, '( SELECT auth.uid() AS uid)', '__UID__'), 'auth.uid()', '(select auth.uid())') end;
    q := replace(q, '__UID__', '(select auth.uid())');
    c := replace(c, '__UID__', '(select auth.uid())');
    stmt := format('alter policy %I on public.%I', p.policyname, p.tablename);
    if q is not null then stmt := stmt || format(' using (%s)', q); end if;
    if c is not null then stmt := stmt || format(' with check (%s)', c); end if;
    execute stmt;
  end loop;
end $$;

create index if not exists blocks_blocked_id_idx     on public.blocks (blocked_id);
create index if not exists hires_family_id_idx       on public.hires (family_id);
create index if not exists hires_helper_id_idx       on public.hires (helper_id);
create index if not exists matches_helper_id_idx     on public.matches (helper_id);
create index if not exists messages_sender_id_idx    on public.messages (sender_id);
create index if not exists passes_target_id_idx      on public.passes (target_id);
create index if not exists purchases_target_id_idx   on public.purchases (target_id);
create index if not exists reports_reporter_id_idx   on public.reports (reporter_id);
create index if not exists reports_resolved_by_idx   on public.reports (resolved_by);
create index if not exists reports_target_id_idx     on public.reports (target_id);
