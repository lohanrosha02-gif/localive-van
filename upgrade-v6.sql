-- LocaLive Van: atualização única, inclusive para instalações anteriores à v4.
begin;
create schema if not exists van_private;
create table if not exists public.van_locations (
 driver_id uuid primary key references auth.users(id), share_token uuid not null default gen_random_uuid(),
 active boolean not null default false, latitude double precision, longitude double precision,
 speed double precision, accuracy double precision, heading double precision, updated_at timestamptz not null default now()
);
create table if not exists public.van_passengers (
 id uuid primary key default gen_random_uuid(), driver_id uuid not null default auth.uid() references auth.users(id),
 name text not null check(length(name) between 1 and 120), latitude double precision not null check(latitude between -90 and 90),
 longitude double precision not null check(longitude between -180 and 180), pickup_token uuid not null unique default gen_random_uuid(),
 created_at timestamptz not null default now()
);
create table if not exists public.van_trips (
 id uuid primary key default gen_random_uuid(), driver_id uuid not null default auth.uid() references auth.users(id),
 started_at timestamptz not null default now(), ended_at timestamptz, stops jsonb not null default '[]',
 check(ended_at is null or ended_at>=started_at)
);
alter table public.van_passengers add column if not exists address text check(length(address)<=240),
 add column if not exists pickup_order integer check(pickup_order between 1 and 9999),
 add column if not exists archived_at timestamptz;
alter table public.van_trips add column if not exists share_id uuid,
 add column if not exists distance_m double precision, add column if not exists tracking jsonb not null default '{}';
alter table public.van_locations add column if not exists trip_id uuid references public.van_trips(id),
 add column if not exists estimates jsonb;
create unique index if not exists van_one_open_trip on public.van_trips(driver_id) where ended_at is null;
create unique index if not exists van_share_id on public.van_trips(share_id) where share_id is not null;
create unique index if not exists van_passenger_driver_order on public.van_passengers(driver_id,pickup_order) where pickup_order is not null;
create index if not exists van_history_order on public.van_trips(driver_id,started_at desc,id desc);
create table if not exists van_private.subscriptions(
 trip_id uuid not null references public.van_trips(id), passenger_id uuid not null, endpoint text not null unique,
 subscription jsonb not null, primary key(trip_id,passenger_id)
);
create table if not exists van_private.alerts(
 trip_id uuid not null references public.van_trips(id), passenger_id uuid not null, triggered_at timestamptz not null,
 claimed_until timestamptz, claim uuid, delivered_at timestamptz, attempts integer not null default 0,
 primary key(trip_id,passenger_id)
);
create table if not exists van_private.push_keys(singleton boolean primary key check(singleton), keys jsonb not null);
create index if not exists van_alert_due on van_private.alerts(trip_id, triggered_at) where delivered_at is null;
alter table van_private.subscriptions enable row level security;
alter table van_private.alerts enable row level security;
alter table van_private.push_keys enable row level security;
alter table public.van_locations enable row level security;
alter table public.van_passengers enable row level security;
alter table public.van_trips enable row level security;
revoke all on schema van_private from public, anon, authenticated;
revoke all on all tables in schema van_private from public, anon, authenticated;
-- Previous versions granted individual columns as well as table-level privileges.
do $$
declare n text; cols text;
begin
 foreach n in array array['van_locations','van_passengers','van_trips'] loop
  select string_agg(quote_ident(column_name),',') into cols from information_schema.columns where table_schema='public' and table_name=n;
  execute format('revoke all privileges (%s) on public.%I from public, anon, authenticated',cols,n);
  execute format('revoke all on public.%I from public, anon, authenticated',n);
  execute format('drop policy if exists van_owner_fence on public.%I',n);
  execute format('create policy van_owner_fence on public.%I as restrictive for all to authenticated using (driver_id=(select auth.uid())) with check (driver_id=(select auth.uid()))',n);
 end loop;
 if to_regprocedure('public.van_passenger_choices(uuid)') is not null then
  revoke all on function public.van_passenger_choices(uuid) from public,anon,authenticated;
 end if;
end $$;

create or replace function van_private.metres(a double precision,b double precision,c double precision,d double precision)
returns double precision language sql immutable strict set search_path='' as $$
 select 12742000*asin(sqrt(least(1,greatest(0,sin(radians(c-a)/2)^2+cos(radians(a))*cos(radians(c))*sin(radians(d-b)/2)^2))))
$$;
create or replace function van_private.roster(owner_id uuid) returns jsonb language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(p)-'driver_id'-'archived_at' order by pickup_order nulls last,created_at,id),'[]'::jsonb)
 from public.van_passengers p where driver_id=owner_id and archived_at is null
$$;
create or replace function van_private.trip_view(t public.van_trips) returns jsonb language sql stable set search_path='' as $$
 select case when t.id is not null then (to_jsonb(t)-'tracking'-'driver_id') || jsonb_build_object('distance_partial',coalesce((t.tracking->>'partial')::boolean,false)) end
$$;
create or replace function van_private.next_stop(stops jsonb) returns integer language sql immutable set search_path='' as $$
 select (ord-1)::int from jsonb_array_elements(stops) with ordinality s(item,ord)
 where item->>'finished_at' is null order by ord limit 1
$$;
create or replace function van_private.change_roster(owner_id uuid, a jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare oldlist jsonb:=van_private.roster(owner_id); ids uuid[]; target uuid:=(a->>'id')::uuid;
 pos int:=(a->>'order')::int; op text:=a->>'op'; nm text:=btrim(a->>'name'); addr text:=btrim(a->>'address');
 lat float8:=(a->>'latitude')::float8; lng float8:=(a->>'longitude')::float8; oldp public.van_passengers;
begin
 if exists(select 1 from public.van_trips where driver_id=owner_id and ended_at is null) then raise exception 'Encerre a viagem para alterar os passageiros.'; end if;
 if a->>'version' is distinct from md5(oldlist::text) then raise exception 'A lista mudou em outro aparelho. Atualize os passageiros.'; end if;
 select * into oldp from public.van_passengers where id=target and driver_id=owner_id and archived_at is null;
 if target is null or op is null or op not in ('save','move','remove') or (op<>'save' and oldp.id is null) then raise exception 'Passageiro ou operação inválida.'; end if;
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
create or replace function van_private.observe(t public.van_trips, a jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare v public.van_locations; k jsonb:=t.tracking; idx int:=van_private.next_stop(t.stops);
 s jsonb; now_at timestamptz:=clock_timestamp(); ts timestamptz:=(a->>'at')::timestamptz;
 lat float8:=(a->>'latitude')::float8; lng float8:=(a->>'longitude')::float8; acc float8:=(a->>'accuracy')::float8;
 sp float8:=(a->>'speed')::float8; hd float8:=(a->>'heading')::float8; observed_speed float8;
 gap float8; moved float8; anchor_dist float8; anchor_gap float8; proximity float8; since_ts timestamptz;
 elapsed float8; delta float8:=0; motion_reset boolean; pending boolean; metrics jsonb:=a->'estimates';
begin
 if t.tracking->>'sender' is distinct from a->>'sender' or a->>'sender' is null then raise exception 'GPS transferido para outro aparelho.'; end if;
 if ts is null or ts<t.started_at-interval '3 seconds' or ts<now_at-interval '10 seconds' or ts>now_at+interval '3 seconds' or acc is null or acc not between 0.01 and 35
 or lat is null or lng is null or lat not between -90 and 90 or lng not between -180 and 180 then raise exception 'Aguardando uma posição GPS recente e precisa.'; end if;
 if sp is not null and sp not between 0 and 60 then sp:=null; end if;
 if hd is not null and hd not between 0 and 360 then hd:=null; end if;
 select * into v from public.van_locations where driver_id=t.driver_id and trip_id=t.id and active;
 if v.driver_id is not null then
  gap:=extract(epoch from ts-v.updated_at);
  if gap<=0 then return jsonb_build_object('trip',van_private.trip_view(t),'accepted',false); end if;
  moved:=van_private.metres(v.latitude,v.longitude,lat,lng);
  if gap<=20 and moved>55*gap+greatest(acc,v.accuracy) then raise exception 'Salto de GPS descartado.'; end if;
  if hd is null and gap<=8 and moved>greatest(5,acc) then
   hd:=degrees(atan2(sin(radians(lng-v.longitude))*cos(radians(lat)),
    cos(radians(v.latitude))*sin(radians(lat))-sin(radians(v.latitude))*cos(radians(lat))*cos(radians(lng-v.longitude))));
   if hd<0 then hd:=hd+360; end if;
  end if;
 end if;
 motion_reset:=gap is null or gap>7 or acc>20;
 if motion_reset then k:=k-'hold'-'go'; end if;
 if gap>15 then k:=k||'{"partial":true}'::jsonb; end if;
 anchor_dist:=van_private.metres((k->>'lat')::float8,(k->>'lng')::float8,lat,lng);
 anchor_gap:=extract(epoch from ts-(k->>'anchor_at')::timestamptz);
 if anchor_gap is null or gap is null or gap>15 then
  k:=k||jsonb_build_object('lat',lat,'lng',lng,'anchor_at',ts);
 elsif anchor_dist>=greatest(5,acc*0.75) and anchor_gap>0 and anchor_dist/anchor_gap<=55 and (sp is null or sp>0.8) then
  delta:=anchor_dist;
  k:=k||jsonb_build_object('lat',lat,'lng',lng,'anchor_at',ts);
 end if;
 observed_speed:=sp;
 if sp is null and not motion_reset and gap>=0.4 then
  observed_speed:=case when moved<=greatest(3,least(acc,v.accuracy)*0.45) then 0 else moved/gap end;
 end if;
 if idx is not null then
  s:=t.stops->idx;
  proximity:=van_private.metres(lat,lng,(s->>'latitude')::float8,(s->>'longitude')::float8);
  if proximity<=200 and s->>'notified_at' is null then
   s:=s||jsonb_build_object('notified_at',ts);
   insert into van_private.alerts(trip_id,passenger_id,triggered_at) values(t.id,(s->>'id')::uuid,ts) on conflict do nothing;
  end if;
  if s->>'arrived_at' is null then
   if acc<=20 and proximity<=50 and observed_speed<=0.8 then
    since_ts:=coalesce((k->>'hold')::timestamptz,ts);
    k:=k||jsonb_build_object('hold',since_ts);
    if ts-since_ts>=interval '4 seconds' then
     s:=s||jsonb_build_object('arrived_at',since_ts,'last_seen_at',ts,'wait_s',extract(epoch from ts-since_ts),'state','waiting');
     k:=k-'hold';
    end if;
   else k:=k-'hold'; end if;
  else
   elapsed:=coalesce((s->>'wait_s')::float8,greatest(0,extract(epoch from coalesce((s->>'last_seen_at')::timestamptz,(s->>'arrived_at')::timestamptz)-(s->>'arrived_at')::timestamptz)));
   if motion_reset then s:=s||'{"review":true}'::jsonb; end if;
   if not motion_reset and (observed_speed>=1.5 or proximity>75) then
    since_ts:=coalesce((k->>'go')::timestamptz,ts);
    k:=k||jsonb_build_object('go',since_ts);
    if ts-since_ts>=interval '3 seconds' then
     s:=s||jsonb_build_object('finished_at',since_ts,'last_seen_at',since_ts,'state','unconfirmed');
     k:=k-'go'-'hold';
    end if;
   else
    k:=k-'go';
    if not motion_reset and observed_speed<=0.8 and proximity<=60 then
     s:=s||jsonb_build_object('wait_s',elapsed+gap,'last_seen_at',ts);
    end if;
   end if;
  end if;
  t.stops:=jsonb_set(t.stops,array[idx::text],s);
 end if;
 idx:=van_private.next_stop(t.stops);
 if idx is null or jsonb_typeof(metrics) is distinct from 'object' or metrics->>'next' is distinct from (t.stops->idx->>'id')
 or jsonb_typeof(metrics->'stops') is distinct from 'object' or pg_column_size(metrics)>80000 then metrics:=null; end if;
 insert into public.van_locations(driver_id,trip_id,share_token,active,latitude,longitude,speed,accuracy,heading,updated_at,estimates)
 values(t.driver_id,t.id,t.share_id,true,lat,lng,observed_speed,acc,hd,ts,metrics)
 on conflict(driver_id) do update set trip_id=excluded.trip_id,share_token=excluded.share_token,active=true,latitude=excluded.latitude,
 longitude=excluded.longitude,speed=excluded.speed,accuracy=excluded.accuracy,heading=excluded.heading,updated_at=excluded.updated_at,estimates=excluded.estimates;
 update public.van_trips set stops=t.stops,tracking=k,distance_m=coalesce(t.distance_m,0)+delta where id=t.id returning * into t;
 select exists(select from van_private.alerts j join van_private.subscriptions b using(trip_id,passenger_id)
   where j.trip_id=t.id and j.delivered_at is null and j.triggered_at>now_at-interval '90 seconds'
   and coalesce(j.claimed_until,'-infinity')<=now_at and j.attempts<6) into pending;
 return jsonb_build_object('trip',van_private.trip_view(t),'accepted',true,'dispatch',pending);
end $$;

create or replace function van_private.driver(op text,a jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare owner_id uuid:=auth.uid(); t public.van_trips; roster jsonb; s jsonb; idx integer;
 arr timestamptz; dep timestamptz; outcome text; now_at timestamptz:=clock_timestamp(); trips jsonb;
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
   if jsonb_array_length(roster)=0 then raise exception 'Cadastre pelo menos um passageiro.'; end if;
   select jsonb_agg((p-'pickup_token'-'created_at')||jsonb_build_object('pickup_order',ord,'state','pending') order by ord)
   into s from jsonb_array_elements(roster) with ordinality x(p,ord);
   insert into public.van_trips(driver_id,stops,share_id,distance_m) values(owner_id,s,gen_random_uuid(),0) returning * into t;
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
create or replace function van_private.passenger(op text,a jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare t public.van_trips; s jsonb; result jsonb; idx int; n int; v public.van_locations; sub jsonb; metric jsonb; now_at timestamptz:=clock_timestamp();
begin
 select * into t from public.van_trips where share_id=(a->>'van')::uuid and ended_at is null;
 if t.id is null then raise exception 'Convite inválido ou viagem encerrada.'; end if;
 if op='choices' then
  select coalesce(jsonb_agg(jsonb_build_object('id',p->>'id','name',p->>'name','order',ord) order by ord),'[]') into result
  from jsonb_array_elements(t.stops) with ordinality x(p,ord); return result;
 end if;
 select p,(ord-1)::int into s,idx from jsonb_array_elements(t.stops) with ordinality x(p,ord)
 join public.van_passengers b on b.id=(p->>'id')::uuid and b.driver_id=t.driver_id
 where b.pickup_token=(a->>'code')::uuid and b.id=(a->>'passenger')::uuid;
 if s is null then raise exception 'O código individual não corresponde ao nome escolhido.'; end if;
 if op='subscribe' then
  perform 1 from public.van_trips where id=t.id and ended_at is null for share;
  if not found then raise exception 'Viagem encerrada.'; end if;
  sub:=a->'subscription';
  if sub is null or length(sub::text)>4500 or coalesce(sub->>'endpoint','') !~ '^https://([a-z0-9-]+\.)*(push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)/[^?# ]+'
    and coalesce(sub->>'endpoint','') !~ '^https://fcm\.googleapis\.com/[^?# ]+' or
    coalesce(sub->'keys'->>'p256dh','') !~ '^[a-zA-Z0-9_-]{87}=?$' or coalesce(sub->'keys'->>'auth','') !~ '^[a-zA-Z0-9_-]{22}(==)?$'
  then raise exception 'Inscrição push incompatível.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(sub->>'endpoint',1));
  delete from van_private.subscriptions where endpoint=sub->>'endpoint' and (trip_id<>t.id or passenger_id<>(s->>'id')::uuid);
  insert into van_private.subscriptions values(t.id,(s->>'id')::uuid,sub->>'endpoint',sub)
  on conflict(trip_id,passenger_id) do update set endpoint=excluded.endpoint,subscription=excluded.subscription;
  return 'true'::jsonb;
 elsif op<>'view' then raise exception 'Operação desconhecida.'; end if;
 select count(*) into n from jsonb_array_elements(t.stops) with ordinality x(p,ord) where ord<=idx and p->>'finished_at' is null;
 select * into v from public.van_locations where driver_id=t.driver_id and trip_id=t.id and active
  and updated_at between now_at-interval '15 seconds' and now_at+interval '3 seconds';
 if v.driver_id is not null and v.estimates->>'next'=(t.stops->van_private.next_stop(t.stops)->>'id') then metric:=v.estimates->'stops'->(s->>'id'); end if;
 return jsonb_build_object('trip',t.id,'server_now',now_at,'stop',s-'address','before',n,'metric',metric,
 'location',case when v.driver_id is not null then jsonb_build_object('latitude',v.latitude,'longitude',v.longitude,'accuracy',v.accuracy,'speed',v.speed,
 'heading',v.heading,'updated_at',v.updated_at) end,'started_at',t.started_at);
end $$;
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
  end if;
  return 'true'::jsonb;
 end if; raise exception 'Operação desconhecida.';
end $$;
create or replace function public.van_driver(op text,a jsonb default '{}') returns jsonb language sql security invoker set search_path='' as $$
 select van_private.driver(op,a)
$$;
create or replace function public.van_passenger(op text,a jsonb) returns jsonb language sql security invoker set search_path='' as $$
 select van_private.passenger(op,a)
$$;
create or replace function public.van_push_worker(op text,a jsonb default '{}') returns jsonb language sql security invoker set search_path='' as $$
 select van_private.worker(op,a)
$$;
revoke all on all functions in schema van_private from public,anon,authenticated;
revoke all on function public.van_driver(text,jsonb),public.van_passenger(text,jsonb),public.van_push_worker(text,jsonb) from public,anon,authenticated;
grant usage on schema van_private to authenticated,anon,service_role;
grant execute on function van_private.driver(text,jsonb),public.van_driver(text,jsonb) to authenticated;
grant execute on function van_private.passenger(text,jsonb),public.van_passenger(text,jsonb) to anon;
grant execute on function van_private.worker(text,jsonb),public.van_push_worker(text,jsonb) to service_role;
grant select,insert,update,delete on van_private.push_keys,van_private.subscriptions,van_private.alerts to service_role;
grant select on public.van_trips to service_role;
notify pgrst,'reload schema';
commit;
