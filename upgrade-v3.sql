begin;
create table public.van_passengers (
 id uuid primary key default gen_random_uuid(),
 driver_id uuid not null default auth.uid() references auth.users(id),
 name text not null check (length(name) between 1 and 120),
 latitude double precision not null check(latitude between -90 and 90),
 longitude double precision not null check(longitude between -180 and 180),
 pickup_token uuid not null unique default gen_random_uuid(),
 created_at timestamptz not null default now()
);
create table public.van_trips (
 id uuid primary key default gen_random_uuid(),
 driver_id uuid not null default auth.uid() references auth.users(id),
 started_at timestamptz not null default now(),
 ended_at timestamptz,
 stops jsonb not null default '[]'::jsonb,
 check(ended_at is null or ended_at >= started_at)
);
create unique index van_one_open_trip on public.van_trips(driver_id) where ended_at is null;
alter table public.van_passengers enable row level security;
alter table public.van_trips enable row level security;
revoke all on public.van_passengers, public.van_trips from public, anon, authenticated;
grant select, insert, update, delete on public.van_passengers to authenticated;
grant select, insert, update on public.van_trips to authenticated;
grant select (name,latitude,longitude,pickup_token) on public.van_passengers to anon;
create policy passenger_owner on public.van_passengers for all to authenticated
 using ((select auth.uid())=driver_id) with check ((select auth.uid())=driver_id);
create policy trip_owner on public.van_trips for all to authenticated
 using ((select auth.uid())=driver_id) with check ((select auth.uid())=driver_id);
create policy pickup_link on public.van_passengers for select to anon
 using (pickup_token::text = (nullif(current_setting('request.headers',true),'')::json ->> 'x-van-token'));
commit;
select tablename, rowsecurity from pg_tables where schemaname='public' and tablename in ('van_passengers','van_trips');