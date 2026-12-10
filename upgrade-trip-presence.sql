-- Apply after upgrade-pre-embarque.sql.
begin;

alter table public.van_passengers
  add column if not exists next_trip_going boolean not null default true;

create or replace function van_private.selected_roster(people jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(passenger order by pos), '[]'::jsonb)
  from jsonb_array_elements(people) with ordinality as r(passenger, pos)
  where passenger->'next_trip_going' is distinct from 'false'::jsonb
$$;

revoke all on function van_private.selected_roster(jsonb) from public, anon, authenticated;

create or replace function van_private.change_roster(owner_id uuid, a jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare oldlist jsonb:=van_private.roster(owner_id); ids uuid[]; target uuid:=(a->>'id')::uuid;
 pos int:=(a->>'order')::int; op text:=a->>'op'; nm text:=btrim(a->>'name'); addr text:=btrim(a->>'address');
 lat float8:=(a->>'latitude')::float8; lng float8:=(a->>'longitude')::float8; oldp public.van_passengers;
begin
 if exists(select 1 from public.van_trips where driver_id=owner_id and ended_at is null) then raise exception 'Encerre a viagem para alterar os passageiros.'; end if;
 if a->>'version' is distinct from md5(oldlist::text) then raise exception 'A lista mudou em outro aparelho. Atualize os passageiros.'; end if;
 select * into oldp from public.van_passengers where id=target and driver_id=owner_id and archived_at is null;
 if target is null or op is null or op not in ('save','move','remove','presence')
    or (op<>'save' and oldp.id is null) then raise exception 'Passageiro ou operação inválida.'; end if;
 if op='presence' then
   if jsonb_typeof(a->'going') is distinct from 'boolean' then raise exception 'Selecione Vai ou Não vai.'; end if;
   update public.van_passengers set next_trip_going=(a->>'going')::boolean
     where id=target and driver_id=owner_id and archived_at is null;
   oldlist:=van_private.roster(owner_id);
   return jsonb_build_object('people',oldlist,'version',md5(oldlist::text));
 end if;
 select coalesce(array_agg((p->>'id')::uuid order by ord),'{}'::uuid[]) into ids
 from jsonb_array_elements(oldlist) with ordinality s(p,ord) where (p->>'id')::uuid<>target;
 if op<>'remove' and (pos is null or pos not between 1 and least(9999,cardinality(ids)+1)) then raise exception 'Ordem de busca inválida.'; end if;
 if op='save' and (nm is null or length(nm) not between 1 and 120 or addr is null or length(addr) not between 1 and 240 or
  lat is null or lng is null or lat not between -90 and 90 or lng not between -180 and 180) then raise exception 'Confira o nome, o endereço e o ponto de embarque.'; end if;
 update public.van_passengers set pickup_order=null where driver_id=owner_id and archived_at is null;
 if op='remove' then update public.van_passengers set archived_at=clock_timestamp() where id=target and driver_id=owner_id;
 else
  if op='save' then
   if oldp.id is null then insert into public.van_passengers(id,driver_id,name,address,latitude,longitude) values(target,owner_id,nm,addr,lat,lng);
   else update public.van_passengers set name=nm,address=addr,latitude=lat,longitude=lng where id=target and driver_id=owner_id; end if;
  end if;
  ids:=ids[1:pos-1] || array[target] || ids[pos:cardinality(ids)];
 end if;
 update public.van_passengers p set pickup_order=s.ord from unnest(ids) with ordinality s(id,ord) where p.id=s.id and p.driver_id=owner_id;
 oldlist:=van_private.roster(owner_id);
 return jsonb_build_object('people',oldlist,'version',md5(oldlist::text));
end $$;

create or replace function van_private.driver(op text,a jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare owner_id uuid:=auth.uid(); t public.van_trips; roster jsonb; s jsonb; idx integer;
 arr timestamptz; dep timestamptz; outcome text; now_at timestamptz:=clock_timestamp(); trips jsonb; selected jsonb;
begin
 if owner_id is null or coalesce((auth.jwt()->>'is_anonymous')::boolean,false) then raise exception 'Entre com a conta do motorista.'; end if;
 perform pg_advisory_xact_lock(hashtextextended(owner_id::text,0));
 if op='roster' then return van_private.change_roster(owner_id,a); end if;
 if op='history' then
  select coalesce(jsonb_agg(v order by started_at desc,id desc),'[]') into trips from (
   select van_private.trip_view(h)-'share_id' v, started_at,id from public.van_trips h where driver_id=owner_id
   and (a->>'before' is null or (started_at,id)<((a->>'before')::timestamptz,(a->>'before_id')::uuid))
   and (a->>'from' is null or started_at>=(a->>'from')::timestamptz)
   and (a->>'until' is null or started_at<(a->>'until')::timestamptz)
   order by started_at desc,id desc limit 75) q;
  return trips;
 end if;
 if op in ('snapshot','open') then
  select * into t from public.van_trips where driver_id=owner_id and ended_at is null;
  roster:=van_private.roster(owner_id);
  if op='open' and t.id is null then
   if a ? 'version' and a->>'version' is distinct from md5(roster::text) then
     raise exception 'A lista mudou em outro aparelho. Confira a presença antes de iniciar.';
   end if;
   if jsonb_array_length(roster)=0 then raise exception 'Cadastre pelo menos um passageiro.'; end if;
   selected:=van_private.selected_roster(roster);
   if jsonb_array_length(selected)=0 then raise exception 'Marque pelo menos um passageiro como Vai.'; end if;
   select jsonb_agg((p-'pickup_token'-'created_at'-'next_trip_going')||jsonb_build_object('pickup_order',ord,'state','pending') order by ord)
   into s from jsonb_array_elements(selected) with ordinality x(p,ord);
   insert into public.van_trips(driver_id,stops,share_id,distance_m) values(owner_id,s,gen_random_uuid(),0) returning * into t;
   -- The choice is consumed only when a new trip is created successfully.
   update public.van_passengers set next_trip_going=true
     where driver_id=owner_id and archived_at is null and not next_trip_going;
   roster:=van_private.roster(owner_id);
  elsif op='open' and t.share_id is null then
   -- A v3 trip may already be open. Preserve its stops, times and compatible invitation.
   update public.van_trips set share_id=coalesce((select share_token from public.van_locations where driver_id=owner_id and active),gen_random_uuid()),
   tracking=tracking||'{"partial":true}'::jsonb,
   stops=(select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('latitude',p.latitude,'longitude',p.longitude,'address',p.address,'pickup_order',ord))
     ||jsonb_strip_nulls(item) order by ord),'[]') from jsonb_array_elements(t.stops) with ordinality x(item,ord)
     left join public.van_passengers p on p.id=(item->>'id')::uuid and p.driver_id=owner_id)
   where id=t.id returning * into t;
  end if;
  if op='open' then
   if (a->>'sender')::uuid is null then raise exception 'Identificação do transmissor ausente.'; end if;
   if t.tracking?'sender' and t.tracking->>'sender'<>a->>'sender' and not coalesce((a->>'takeover')::boolean,false) and (
      (t.tracking->>'sender_at')::timestamptz>now_at-interval '20 seconds' or exists(select 1 from public.van_locations
       where driver_id=owner_id and trip_id=t.id and active and updated_at>now_at-interval '20 seconds'))
    then raise exception 'Esta viagem está recebendo GPS de outro aparelho.'; end if;
   update public.van_trips set tracking=tracking||jsonb_build_object('sender',a->>'sender','sender_at',now_at) where id=t.id returning * into t;
  end if;
  return jsonb_build_object('people',roster,'version',md5(roster::text),'trip',van_private.trip_view(t));
 end if;
 select * into t from public.van_trips where driver_id=owner_id and id=(a->>'trip')::uuid for update;
 if t.id is null then raise exception 'Viagem indisponível.'; end if;
 if op='close' and t.ended_at is not null then return van_private.trip_view(t); end if;
 if op<>'correct' and t.ended_at is not null then raise exception 'Viagem encerrada.'; end if;
 if op='gps' then
  if t.share_id is null then raise exception 'Retome a viagem antes de compartilhar o GPS.'; end if;
  return van_private.observe(t,a);
 elsif op='route_context' then
  if (t.tracking->>'route_at')::timestamptz>now_at-interval '20 seconds' then raise exception 'Aguarde o próximo cálculo de rota.'; end if;
  select jsonb_build_array(longitude,latitude) into s from public.van_locations where driver_id=owner_id and trip_id=t.id and active and updated_at>now_at-interval '15 seconds';
  if s is null then raise exception 'Aguardando GPS recente.'; end if;
  update public.van_trips set tracking=tracking||jsonb_build_object('route_at',now_at) where id=t.id;
  return jsonb_build_object('origin',s,'stops',(select coalesce(jsonb_agg(jsonb_build_array(p->'longitude',p->'latitude') order by ord),'[]')
    from jsonb_array_elements(t.stops) with ordinality x(p,ord) where p->>'finished_at' is null),
    'next',t.stops->van_private.next_stop(t.stops)->>'id');
 elsif op='dispatch' then return jsonb_build_object('trip',t.id);
 elsif op='close' then
  idx:=van_private.next_stop(t.stops); s:=t.stops->idx;
  if s->>'arrived_at' is not null then
   s:=s||jsonb_build_object('finished_at',coalesce(s->>'last_seen_at',s->>'arrived_at'),'state','unconfirmed','review',true);
   t.stops:=jsonb_set(t.stops,array[idx::text],s);
  end if;
  update public.van_trips set ended_at=now_at,stops=t.stops,tracking=jsonb_strip_nulls(jsonb_build_object('partial',tracking->'partial')) where id=t.id returning * into t;
  update public.van_locations set active=false,share_token=gen_random_uuid(),latitude=null,longitude=null,accuracy=null,speed=null,heading=null,
   estimates=null,updated_at=now_at where driver_id=owner_id;
  delete from van_private.subscriptions where trip_id=t.id;
  return van_private.trip_view(t);
 elsif op in ('finish','correct') then
  select (ord-1)::int,item into idx,s from jsonb_array_elements(t.stops) with ordinality x(item,ord) where item->>'id'=a->>'passenger';
  outcome:=a->>'state';
  if s is null or outcome is null or outcome not in ('boarded','absent','unconfirmed') then raise exception 'Registro de embarque inválido.'; end if;
  if op='finish' then
   if s->>'finished_at' is not null then return van_private.trip_view(t); end if;
   if idx is distinct from van_private.next_stop(t.stops) then raise exception 'A ordem das paradas mudou.'; end if;
   s:=s||jsonb_build_object('finished_at',now_at,'state',outcome);
  else
   arr:=(a->>'arrival')::timestamptz; dep:=(a->>'departure')::timestamptz;
   if dep is null or dep<t.started_at or dep>coalesce(t.ended_at,now_at) or (arr is not null and (arr<t.started_at or arr>dep)) then raise exception 'Confira os horários dentro do período da viagem.'; end if;
   if t.ended_at is null and s->>'finished_at' is null and idx is distinct from van_private.next_stop(t.stops) then raise exception 'Corrija esta parada após o encerramento.'; end if;
   s:=s||jsonb_build_object('arrived_at',arr,'finished_at',dep,'last_seen_at',dep,'wait_s',case when arr is not null then extract(epoch from dep-arr) end,
    'state',outcome,'review',false,'corrected_at',now_at);
  end if;
  update public.van_trips set stops=jsonb_set(stops,array[idx::text],s),tracking=case when idx=van_private.next_stop(t.stops) then tracking-'hold'-'go' else tracking end
   where id=t.id returning * into t;
  return van_private.trip_view(t);
 end if;
 raise exception 'Operação desconhecida.';
end $$;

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
    stops := van_private.selected_roster(van_private.roster(owner_id));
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
  from jsonb_array_elements(van_private.selected_roster(van_private.roster(c.driver_id))) with ordinality as r(stop, pos)
  where stop->>'id' = c.passenger_id::text;
  if not found then return '{"status":"invalid"}'::jsonb; end if;
  return jsonb_build_object('status', 'waiting', 'ticket', c.ticket,
    'view', jsonb_build_object('started_at', null, 'stop', summary));
end;
$$;

commit;
