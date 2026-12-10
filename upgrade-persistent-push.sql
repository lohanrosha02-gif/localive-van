-- Persistent opt-in. Apply after upgrade-fixed-passenger-codes.sql.
begin;
create table if not exists van_private.persistent_push (
  passenger_id uuid primary key references public.van_passengers(id) on delete cascade,
  endpoint text not null unique,
  subscription jsonb not null,
  updated_at timestamptz not null default clock_timestamp()
);
alter table van_private.persistent_push enable row level security;
revoke all on van_private.persistent_push from public, anon, authenticated;
grant select, delete on van_private.persistent_push to service_role;

-- Only a valid individual pickup credential (or unexpired waiting ticket)
-- can authorize registration. No access to private keys or other devices.
create or replace function van_private.notification(op text, a jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  view_data jsonb;
  p public.van_passengers;
  sub jsonb;
  ep text;
  pubkey text;
begin
  if a->>'ticket' is not null then
    view_data := van_private.wait_pickup((a->>'ticket')::uuid);
    if view_data->>'status' not in ('waiting','ok') then
      raise exception 'Acesso expirado. Entre com seu código.';
    end if;
    view_data := view_data->'view';
  elsif jsonb_typeof(a->'access')='object' then
    view_data := van_private.passenger('view',a->'access');
  else
    raise exception 'Entre com seu código individual.';
  end if;
  select * into p from public.van_passengers where id=(view_data->'stop'->>'id')::uuid and archived_at is null;
  if not found then raise exception 'Passageiro indisponível.'; end if;
  if op='key' then
    select keys->>'publicKey' into pubkey from van_private.push_keys where singleton;
    if pubkey is null then raise exception 'Serviço de avisos indisponível.'; end if;
    return jsonb_build_object('key',pubkey);
  end if;
  ep := coalesce(a->>'endpoint',a->'subscription'->>'endpoint');
  if ep is null or length(ep)>2048 then raise exception 'Inscrição inválida.'; end if;
  if op='status' then
    return jsonb_build_object('active',exists(select 1 from van_private.persistent_push where passenger_id=p.id and endpoint=ep));
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p.driver_id::text,0));
  perform pg_advisory_xact_lock(740861904);
  if not exists(select 1 from public.van_passengers where id=p.id and archived_at is null) then
    raise exception 'Passageiro indisponível.';
  end if;
  if op='disable' then
    delete from van_private.subscriptions where passenger_id=p.id and endpoint=ep;
    delete from van_private.persistent_push where passenger_id=p.id and endpoint=ep;
    return jsonb_build_object('active',false);
  elsif op='subscribe' then
    sub := a->'subscription';
    if sub is null or length(sub::text)>4500 or sub->>'endpoint' is distinct from ep
      or ep !~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*(push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com))/[^?#[:space:]]+$'
      or coalesce(sub->'keys'->>'p256dh','') !~ '^[a-zA-Z0-9_-]{87}=?$'
      or coalesce(sub->'keys'->>'auth','') !~ '^[a-zA-Z0-9_-]{22}(==)?$'
    then raise exception 'Inscrição push incompatível.'; end if;
    -- One enrolled device per passenger, one passenger per endpoint.
    delete from van_private.subscriptions where passenger_id=p.id or endpoint=ep;
    delete from van_private.persistent_push where endpoint=ep and passenger_id<>p.id;
    insert into van_private.persistent_push(passenger_id,endpoint,subscription)
      values(p.id,ep,sub)
      on conflict(passenger_id) do update set endpoint=excluded.endpoint,
        subscription=excluded.subscription,updated_at=clock_timestamp();
    insert into van_private.subscriptions(trip_id,passenger_id,endpoint,subscription)
      select t.id,p.id,ep,sub from public.van_trips t
      where t.driver_id=p.driver_id and t.ended_at is null and t.share_id is not null
        and exists(select 1 from jsonb_array_elements(t.stops) s where s->>'id'=p.id::text and s->>'finished_at' is null)
      on conflict(trip_id,passenger_id) do update set endpoint=excluded.endpoint,subscription=excluded.subscription;
    return jsonb_build_object('active',true);
  end if;
  raise exception 'Operação desconhecida.';
end $$;
create or replace function public.van_notification(op text,a jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select van_private.notification(op,a)
$$;
revoke all on function van_private.notification(text,jsonb),public.van_notification(text,jsonb) from public,anon,authenticated;
grant execute on function van_private.notification(text,jsonb),public.van_notification(text,jsonb) to anon;

create or replace function van_private.seed_persistent_push()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.ended_at is not null or new.share_id is null then return new; end if;
  perform pg_advisory_xact_lock(740861904);
  -- Only passengers actually selected for this trip receive an enrollment.
  delete from van_private.subscriptions b using van_private.persistent_push d,public.van_passengers p
    where b.endpoint=d.endpoint and d.passenger_id=p.id and p.driver_id=new.driver_id
      and p.archived_at is null and b.trip_id<>new.id
      and exists(select 1 from jsonb_array_elements(new.stops) s where s->>'id'=p.id::text);
  insert into van_private.subscriptions(trip_id,passenger_id,endpoint,subscription)
    select new.id,p.id,d.endpoint,d.subscription
    from van_private.persistent_push d join public.van_passengers p on p.id=d.passenger_id
    where p.driver_id=new.driver_id and p.archived_at is null
      and exists(select 1 from jsonb_array_elements(new.stops) s where s->>'id'=p.id::text and s->>'finished_at' is null)
    on conflict(trip_id,passenger_id) do update set endpoint=excluded.endpoint,subscription=excluded.subscription;
  return new;
end $$;
revoke all on function van_private.seed_persistent_push() from public,anon,authenticated;
drop trigger if exists van_seed_persistent_push on public.van_trips;
create trigger van_seed_persistent_push after insert on public.van_trips
for each row execute function van_private.seed_persistent_push();

create or replace function van_private.clear_archived_push()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.archived_at is not null and old.archived_at is null then
    perform pg_advisory_xact_lock(740861904);
    delete from van_private.subscriptions where passenger_id=new.id;
    delete from van_private.persistent_push where passenger_id=new.id;
  end if;
  return new;
end $$;
revoke all on function van_private.clear_archived_push() from public,anon,authenticated;
drop trigger if exists van_clear_archived_push on public.van_passengers;
create trigger van_clear_archived_push after update of archived_at on public.van_passengers
for each row execute function van_private.clear_archived_push();
-- Clean up expired endpoints after the existing authenticated dispatch worker
-- confirms that the push service returned 404/410. Normal trip closure does not
-- remove persistent enrollment.
create or replace function van_private.worker(op text,a jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare result jsonb; job van_private.alerts; target uuid:=(a->>'trip')::uuid;
begin
 if op='keys' then
  if a?'new' then insert into van_private.push_keys values(true,a->'new') on conflict do nothing; end if;
  select keys into result from van_private.push_keys where singleton; return result;
 elsif op='claim' then
  select j.* into job from van_private.alerts j join public.van_trips t on t.id=j.trip_id and t.ended_at is null
  join van_private.subscriptions b using(trip_id,passenger_id)
  where j.trip_id=target and j.delivered_at is null and j.triggered_at>clock_timestamp()-interval '90 seconds'
   and j.attempts<6 and coalesce(j.claimed_until,'-infinity')<=clock_timestamp()
   and exists(select 1 from jsonb_array_elements(t.stops) s where s->>'id'=j.passenger_id::text and s->>'finished_at' is null)
  order by j.triggered_at limit 1 for update of j skip locked;
  if job.trip_id is null then return null; end if;
  update van_private.alerts set claim=gen_random_uuid(),attempts=attempts+1,claimed_until=clock_timestamp()+interval '12 seconds'
   where trip_id=job.trip_id and passenger_id=job.passenger_id returning * into job;
  select jsonb_build_object('trip',target,'passenger',job.passenger_id,'claim',job.claim,'subscription',subscription,'at',job.triggered_at)
   into result from van_private.subscriptions where trip_id=target and passenger_id=job.passenger_id;
  return result;
 elsif op='ack' then
  update van_private.alerts set delivered_at=case when a->>'status'='sent' then clock_timestamp() end,
   claimed_until=clock_timestamp()+interval '5 seconds',claim=null
   where trip_id=target and passenger_id=(a->>'passenger')::uuid and claim=(a->>'claim')::uuid returning * into job;
  if job.trip_id is not null and a->>'status'='gone' then
   delete from van_private.subscriptions where trip_id=target and passenger_id=job.passenger_id and endpoint=a->>'endpoint';
   delete from van_private.persistent_push where passenger_id=job.passenger_id and endpoint=a->>'endpoint';
  end if;
  return 'true'::jsonb;
 end if; raise exception 'Operação desconhecida.';
end $$;
revoke all on function van_private.worker(text,jsonb) from public,anon,authenticated;
grant execute on function van_private.worker(text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
