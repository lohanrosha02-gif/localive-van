begin;
create schema if not exists van_private;
revoke all on schema van_private from public;
grant usage on schema van_private to anon;
create or replace function van_private.passenger_choices(trip_token uuid)
returns table(name text)
language sql stable security definer set search_path = ''
as $$
 select p.name from public.van_passengers p
 join public.van_locations v on v.driver_id=p.driver_id
 where v.share_token=trip_token and v.active is true
 and v.updated_at > now()-interval '30 seconds'
 order by p.pickup_order nulls last,p.created_at;
$$;
revoke all on function van_private.passenger_choices(uuid) from public;
grant execute on function van_private.passenger_choices(uuid) to anon;
create or replace function public.van_passenger_choices(trip_token uuid)
returns table(name text)
language sql stable security invoker set search_path = ''
as $$ select * from van_private.passenger_choices(trip_token); $$;
revoke all on function public.van_passenger_choices(uuid) from public,authenticated;
grant execute on function public.van_passenger_choices(uuid) to anon;
commit;
notify pgrst, 'reload schema';