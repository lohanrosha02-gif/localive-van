-- Apply after upgrade-trip-presence.sql.
begin;

create table if not exists van_private.fixed_pickup_codes (
  passenger_id uuid primary key references public.van_passengers(id) on delete cascade,
  code text not null unique check (code ~ '^[0-9]{6}$')
);

alter table van_private.fixed_pickup_codes enable row level security;
revoke all on van_private.fixed_pickup_codes from public, anon, authenticated;

-- Retain the number already shown to the passenger. Prefer the number for an
-- open trip, then one prepared before departure, then the last number recorded.
select pg_advisory_xact_lock(740861902);
with candidates as (
  select c.passenger_id, c.code, c.expires_at,
    case when t.id is not null and c.expires_at > now() then 0
      when c.trip_id is null and c.expires_at > now() then 2 else 3 end as priority
  from van_private.pretrip_codes c
  left join public.van_trips t on t.id = c.trip_id and t.ended_at is null
  union all
  select c.passenger_id, c.code, c.expires_at,
    case when t.id is not null and c.expires_at > now() then 1 else 3 end
  from van_private.pickup_codes c
  left join public.van_trips t on t.id = c.trip_id and t.ended_at is null
), unique_codes as (
  select code from candidates group by code having count(distinct passenger_id) = 1
)
insert into van_private.fixed_pickup_codes (passenger_id, code)
select distinct on (c.passenger_id) c.passenger_id, c.code
from candidates c
join unique_codes using (code)
join public.van_passengers p on p.id = c.passenger_id
order by c.passenger_id, c.priority, c.expires_at desc, c.code
on conflict do nothing;

create or replace function van_private.new_pickup_number()
returns text language plpgsql set search_path = '' as $$
declare
  sample bytea;
  draw int;
  candidate text;
begin
  -- The caller holds the shared code-generation lock.
  for attempt in 1..100 loop
    sample := pg_catalog.uuid_send(gen_random_uuid());
    draw := get_byte(sample, 0) * 65536 + get_byte(sample, 1) * 256 + get_byte(sample, 2);
    if draw >= 16000000 then continue; end if;
    candidate := lpad((draw % 1000000)::text, 6, '0');
    if not exists (select 1 from van_private.fixed_pickup_codes where code = candidate)
      and not exists (select 1 from van_private.pickup_codes where code = candidate)
      and not exists (select 1 from van_private.pretrip_codes where code = candidate) then
      return candidate;
    end if;
  end loop;
  raise exception 'Não foi possível gerar outro código. Tente novamente.';
end;
$$;

create or replace function van_private.issue_codes(trip uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  current_trip public.van_trips;
  stops jsonb;
  result jsonb := '{}'::jsonb;
  pass_id uuid;
  candidate text;
begin
  if owner_id is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then
    raise exception 'Entre com a conta do motorista.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text, 0));
  if trip is null then
    if exists (select 1 from public.van_trips where driver_id = owner_id and ended_at is null) then
      raise exception 'Uma viagem já está em andamento. Atualize a lista de passageiros.';
    end if;
    stops := van_private.selected_roster(van_private.roster(owner_id));
  else
    select * into current_trip from public.van_trips
      where id = trip and driver_id = owner_id and ended_at is null for share;
    if not found or current_trip.share_id is null then
      raise exception 'A viagem precisa estar ativa para consultar códigos.';
    end if;
    stops := current_trip.stops;
  end if;

  perform pg_advisory_xact_lock(740861902);
  for pass_id in
    select p.id from jsonb_array_elements(stops) x(s)
    join public.van_passengers p on p.id = (s->>'id')::uuid and p.driver_id = owner_id
    where p.archived_at is null
  loop
    select c.code into candidate from van_private.fixed_pickup_codes c
      where c.passenger_id = pass_id;
    if candidate is null then
      candidate := van_private.new_pickup_number();
      insert into van_private.fixed_pickup_codes (passenger_id, code)
        values (pass_id, candidate);
    end if;
    result := result || jsonb_build_object(pass_id, candidate);
  end loop;
  return result;
end;
$$;

create or replace function van_private.enter_code(input_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  now_at timestamptz := clock_timestamp();
  entry van_private.pickup_codes;
  pass_id uuid;
  owner_id uuid;
  active_trip uuid;
  ticket_id uuid;
  result jsonb;
begin
  if input_code is null or input_code !~ '^[0-9]{6}$' then
    return '{"status":"invalid"}'::jsonb;
  end if;
  perform pg_advisory_xact_lock(740861903);
  delete from van_private.code_failures where attempted_at <= now_at - interval '15 minutes';
  if (select count(*) from van_private.code_failures) >= 12 then
    return '{"status":"limited"}'::jsonb;
  end if;

  select p.id, p.driver_id into pass_id, owner_id from van_private.fixed_pickup_codes c
  join public.van_passengers p on p.id = c.passenger_id
  where c.code = input_code;

  if found then
    perform pg_advisory_xact_lock(hashtextextended(owner_id::text, 0));
    select id into active_trip from public.van_trips
      where driver_id = owner_id and ended_at is null;
    if active_trip is not null then
      result := van_private.live_pickup(active_trip, pass_id);
    elsif exists (
      select 1 from public.van_passengers p
      where p.id = pass_id and p.archived_at is null and p.next_trip_going
    ) then
      -- The number is permanent, but a waiting ticket belongs to one departure.
      select c.ticket into ticket_id from van_private.pretrip_codes c
        where c.driver_id = owner_id and c.passenger_id = pass_id
          and c.code = input_code and c.trip_id is null and c.expires_at > now_at;
      if ticket_id is null then
        insert into van_private.pretrip_codes as c (driver_id, passenger_id, code, expires_at)
          values (owner_id, pass_id, input_code, now_at + interval '6 hours')
          on conflict (driver_id, passenger_id) do update
          set trip_id = null, code = excluded.code, ticket = excluded.ticket, expires_at = excluded.expires_at
          returning c.ticket into ticket_id;
      end if;
      result := van_private.wait_pickup(ticket_id);
    end if;
  else
    -- Let a different, already-distributed number finish its old session.
    select ticket into ticket_id from van_private.pretrip_codes where code = input_code;
    if found then
      result := van_private.wait_pickup(ticket_id);
    else
      select * into entry from van_private.pickup_codes where code = input_code and expires_at > now_at;
      if found then result := van_private.live_pickup(entry.trip_id, entry.passenger_id); end if;
    end if;
  end if;
  if result->>'status' in ('waiting', 'ok') then return result; end if;
  insert into van_private.code_failures values (now_at);
  return '{"status":"invalid"}'::jsonb;
end;
$$;

commit;
