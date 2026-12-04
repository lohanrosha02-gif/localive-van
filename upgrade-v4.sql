begin;
alter table public.van_passengers add column if not exists address text check (length(address) <= 240);
alter table public.van_passengers add column if not exists pickup_order integer check (pickup_order between 1 and 9999);
create unique index if not exists van_passenger_driver_order on public.van_passengers(driver_id,pickup_order) where pickup_order is not null;
commit;
notify pgrst, 'reload schema';