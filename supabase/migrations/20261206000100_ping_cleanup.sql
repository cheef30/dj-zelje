-- Ping za GitHub Actions (besplatan Supabase projekat se pauzira posle 7 dana bez aktivnosti)
-- i čišćenje demo nastupa.

create function public.ping() returns timestamptz
language sql stable set search_path = '' as $$ select now(); $$;
revoke execute on function public.ping() from public;
grant execute on function public.ping() to anon, authenticated;

select cron.schedule('djz-demo-cleanup', '30 6 * * *', $$
  delete from public.sessions where id like 'djz-demo-%' and updated_at < now() - interval '1 day';
$$);
