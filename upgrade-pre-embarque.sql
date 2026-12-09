-- Apply after upgrade-passenger-codes.sql.
begin;

create table if not exists van_private.pretrip_codes (
  driver_id uuid not null,
  passenger_id uuid not null,
  trip_id uuid,
  code text not null unique check (code ~ '^[0-9]{6}$'),
  ticket uuid not null unique default gen_random_uuid(),
  expires_at timestamptz not null,
  primary key (driver_id, passenger_id)
);
alter table van_private.pretrip_codes enable row level security;
revoke all on van_private.pretrip_codes from public, anon, authenticated;

create or replace function van_private.bind_pretrip_codes()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.ended_at is null and new.share_id is not null then
    update van_private.pretrip_codes
      set trip_id = new.id
      where driver_id = new.driver_id and trip_id is null and expires_at > clock_timestamp();
  end if;
  return new;
end;
$$;
revoke all on function van_private.bind_pretrip_codes() from public, anon, authenticated;
drop trigger if exists van_bind_pretrip_codes on public.van_trips;
create trigger van_bind_pretrip_codes after insert on public.van_trips
for each row execute function van_private.bind_pretrip_codes();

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
    if not exists (select 1 from van_private.pickup_codes where code = candidate)
      and not exists (select 1 from van_private.pretrip_codes where code = candidate) then
      return candidate;
    end if;
  end loop;
  raise exception 'Não foi possível gerar outro código. Tente novamente.';
end;
$$;
revoke all on function van_private.new_pickup_number() from public, anon, authenticated;

create or replace function van_private.issue_codes(trip uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  current_trip public.van_trips;
  stops jsonb;
  result jsonb := '{}'::jsonb;
  pass_id uuid;
  candidate text;
  updated_at timestamptz;
begin
  if owner_id is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then
    raise exception 'Entre com a conta do motorista.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text, 0));
  if trip is null then
    if exists (select 1 from public.van_trips where driver_id = owner_id and ended_at is null) then
      raise exception 'Uma viagem já está em andamento. Atualize a lista de passageiros.';
    end if;
    stops := van_private.roster(owner_id);
  else
    select * into current_trip from public.van_trips
      where id = trip and driver_id = owner_id and ended_at is null for share;
    if not found or current_trip.share_id is null then
      raise exception 'A viagem precisa estar ativa para emitir códigos.';
    end if;
    stops := current_trip.stops;
  end if;

  perform pg_advisory_xact_lock(740861902);
  updated_at := clock_timestamp();
  delete from van_private.pickup_codes where expires_at <= updated_at;
  -- Expired rows from other drivers can be ignored until their next request.
  delete from van_private.pretrip_codes where driver_id = owner_id and expires_at <= updated_at;
  for pass_id in
    select (s->>'id')::uuid from pg_catalog.jsonb_array_elements(stops) x(s)
  loop
    select c.code into candidate from van_private.pretrip_codes c
      where c.driver_id = owner_id and c.passenger_id = pass_id and c.trip_id is not distinct from trip;
    if candidate is null and trip is not null then
      select c.code into candidate from van_private.pickup_codes c
        where c.trip_id = trip and c.passenger_id = pass_id;
    end if;
    if candidate is null then
      candidate := van_private.new_pickup_number();
      if trip is null then
        insert into van_private.pretrip_codes(driver_id, passenger_id, code, expires_at)
          values (owner_id, pass_id, candidate, updated_at + interval '6 hours')
          on conflict (driver_id, passenger_id) do update
          set trip_id = null, code = excluded.code, ticket = excluded.ticket, expires_at = excluded.expires_at;
      else
        insert into van_private.pickup_codes values (trip, pass_id, candidate, updated_at + interval '6 hours');
      end if;
    end if;
    result := result || jsonb_build_object(pass_id, candidate);
  end loop;
  return result;
end;
$$;

create or replace function van_private.live_pickup(trip_id uuid, pass_id uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare
  credentials jsonb;
  view_data jsonb;
begin
  select jsonb_build_object('van', t.share_id, 'passenger', p.id, 'code', p.pickup_token)
    into credentials
  from public.van_trips t join public.van_passengers p on p.driver_id = t.driver_id
  where t.id = trip_id and t.share_id is not null and t.ended_at is null and p.id = pass_id;
  if not found then return null; end if;
  view_data := van_private.passenger('view', credentials);
  return jsonb_build_object('status', 'ok', 'access', credentials, 'view', view_data);
exception when raise_exception then
  return null;
end;
$$;
revoke all on function van_private.live_pickup(uuid, uuid) from public, anon, authenticated;

create or replace function van_private.wait_pickup(ticket_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c van_private.pretrip_codes;
  summary jsonb;
begin
  select * into c from van_private.pretrip_codes
    where ticket = ticket_id and expires_at > clock_timestamp();
  if not found then return '{"status":"invalid"}'::jsonb; end if;
  if c.trip_id is not null then
    return coalesce(van_private.live_pickup(c.trip_id, c.passenger_id), '{"status":"invalid"}'::jsonb);
  end if;
  select jsonb_build_object('id', stop->>'id', 'name', stop->>'name', 'pickup_order', pos,
    'latitude', stop->'latitude', 'longitude', stop->'longitude')
  into summary
  from jsonb_array_elements(van_private.roster(c.driver_id)) with ordinality as r(stop, pos)
  where stop->>'id' = c.passenger_id::text;
  if not found then return '{"status":"invalid"}'::jsonb; end if;
  return jsonb_build_object('status', 'waiting', 'ticket', c.ticket,
    'view', jsonb_build_object('started_at', null, 'stop', summary));
end;
$$;

create or replace function van_private.enter_code(input_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  now_at timestamptz := clock_timestamp();
  entry van_private.pickup_codes;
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
  select ticket into ticket_id from van_private.pretrip_codes where code = input_code;
  if found then
    result := van_private.wait_pickup(ticket_id);
  else
    select * into entry from van_private.pickup_codes where code = input_code and expires_at > now_at;
    if found then result := van_private.live_pickup(entry.trip_id, entry.passenger_id); end if;
  end if;
  if result->>'status' in ('waiting', 'ok') then return result; end if;
  insert into van_private.code_failures values (now_at);
  return '{"status":"invalid"}'::jsonb;
end;
$$;

create or replace function public.van_wait_pickup_code(ticket_id uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select van_private.wait_pickup(ticket_id)
$$;
revoke all on function van_private.wait_pickup(uuid), public.van_wait_pickup_code(uuid)
from public, anon, authenticated;
grant execute on function van_private.wait_pickup(uuid), public.van_wait_pickup_code(uuid) to anon;
commit;
