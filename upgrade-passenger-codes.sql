-- Install after upgrade-v6.sql. No changes to passenger or trip records.
begin;

create table if not exists van_private.pickup_codes (
  trip_id uuid not null,
  passenger_id uuid not null,
  code text not null unique check (code ~ '^[0-9]{6}$'),
  expires_at timestamptz not null,
  primary key (trip_id, passenger_id)
);
create table if not exists van_private.code_failures (
  attempted_at timestamptz not null
);
create index if not exists van_code_failure_time on van_private.code_failures (attempted_at);
alter table van_private.pickup_codes enable row level security;
alter table van_private.code_failures enable row level security;
revoke all on van_private.pickup_codes, van_private.code_failures from public, anon, authenticated;

create or replace function van_private.issue_codes(trip uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  current_trip public.van_trips;
  pass_id uuid;
  sample bytea;
  draw int;
  candidate text;
  expires timestamptz := clock_timestamp() + interval '6 hours';
begin
  if owner_id is null or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then
    raise exception 'Entre com a conta do motorista.';
  end if;
  select * into current_trip from public.van_trips
    where id = trip and driver_id = owner_id and ended_at is null for share;
  if not found or current_trip.share_id is null then
    raise exception 'A viagem precisa estar ativa para emitir códigos.';
  end if;
  perform pg_advisory_xact_lock(740861902);
  delete from van_private.pickup_codes where expires_at <= clock_timestamp();
  for pass_id in
    select (s->>'id')::uuid from pg_catalog.jsonb_array_elements(current_trip.stops) x(s)
  loop
    if exists (select 1 from van_private.pickup_codes where trip_id = trip and passenger_id = pass_id) then
      continue;
    end if;
    loop
      sample := pg_catalog.uuid_send(gen_random_uuid());
      draw := get_byte(sample, 0) * 65536 + get_byte(sample, 1) * 256 + get_byte(sample, 2);
      if draw >= 16000000 then continue; end if;
      candidate := lpad((draw % 1000000)::text, 6, '0');
      insert into van_private.pickup_codes values (trip, pass_id, candidate, expires)
        on conflict do nothing;
      exit when found;
    end loop;
  end loop;
  return coalesce((
    select jsonb_object_agg(passenger_id, code) from van_private.pickup_codes where trip_id = trip
  ), '{}'::jsonb);
end;
$$;

create or replace function van_private.enter_code(input_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  now_at timestamptz := clock_timestamp();
  credentials jsonb;
  view_data jsonb;
begin
  if input_code is null or input_code !~ '^[0-9]{6}$' then
    return '{"status":"invalid"}'::jsonb;
  end if;

  -- Serialize short-code checks across the project instead of trusting a client-supplied identity.
  perform pg_advisory_xact_lock(740861903);
  delete from van_private.code_failures where attempted_at <= now_at - interval '15 minutes';
  if (select count(*) from van_private.code_failures) >= 12 then
    return '{"status":"limited"}'::jsonb;
  end if;

  select jsonb_build_object('van', t.share_id, 'passenger', c.passenger_id, 'code', p.pickup_token)
    into credentials
  from van_private.pickup_codes c
  join public.van_trips t on t.id = c.trip_id and t.ended_at is null
  join public.van_passengers p on p.id = c.passenger_id and p.driver_id = t.driver_id
  where c.code = input_code and c.expires_at > now_at;

  if credentials is not null then
    begin
      view_data := van_private.passenger('view', credentials);
      return jsonb_build_object('status', 'ok', 'access', credentials, 'view', view_data);
    exception when raise_exception then
      null;
    end;
  end if;
  insert into van_private.code_failures values (now_at);
  return '{"status":"invalid"}'::jsonb;
end;
$$;

create or replace function public.van_issue_pickup_codes(trip uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select van_private.issue_codes(trip)
$$;
create or replace function public.van_enter_pickup_code(input_code text)
returns jsonb language sql security invoker set search_path = '' as $$
  select van_private.enter_code(input_code)
$$;
revoke all on function van_private.issue_codes(uuid), public.van_issue_pickup_codes(uuid),
  van_private.enter_code(text), public.van_enter_pickup_code(text) from public, anon, authenticated;
grant execute on function van_private.issue_codes(uuid), public.van_issue_pickup_codes(uuid) to authenticated;
grant execute on function van_private.enter_code(text), public.van_enter_pickup_code(text) to anon;
commit;
