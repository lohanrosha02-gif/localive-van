-- Temporary notification diagnostic. Does not create trips or arrival alerts.
alter table van_private.persistent_push add column if not exists test_after timestamptz;
alter table van_private.persistent_push add column if not exists test_token uuid;

create or replace function van_private.push_test(op text,a jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v jsonb;
  pass_id uuid;
  ep text;
  token uuid;
  result jsonb;
begin
  if op='reserve' then
    if a->>'ticket' is not null then
      v:=van_private.wait_pickup((a->>'ticket')::uuid);
      if v->>'status' not in ('waiting','ok') then raise exception 'Acesso expirado.'; end if;
      v:=v->'view';
    elsif jsonb_typeof(a->'access')='object' then
      v:=van_private.passenger('view',a->'access');
    else raise exception 'Entre com seu código individual.'; end if;
    pass_id:=(v->'stop'->>'id')::uuid;
    ep:=a->>'endpoint';
    if ep is null or length(ep)>2048 then raise exception 'Inscrição inválida.'; end if;
    if not exists(select 1 from public.van_passengers p where p.id=pass_id and p.archived_at is null) then
      raise exception 'Passageiro indisponível.';
    end if;
    token:=gen_random_uuid();
    update van_private.persistent_push d
      set test_after=clock_timestamp()+interval '5 seconds',test_token=token
      where d.passenger_id=pass_id and d.endpoint=ep
        and (d.test_after is null or d.test_after<=clock_timestamp()-interval '55 seconds')
      returning jsonb_build_object('token',token,'passenger',pass_id,'endpoint',ep) into result;
    return result;
  elsif op='claim' then
    update van_private.persistent_push d set test_token=null
      where d.passenger_id=(a->>'passenger')::uuid and d.endpoint=a->>'endpoint'
        and d.test_token=(a->>'token')::uuid and d.test_after<=clock_timestamp()
        and d.test_after>=clock_timestamp()-interval '30 seconds'
        and exists(select 1 from public.van_passengers p where p.id=d.passenger_id and p.archived_at is null)
      returning jsonb_build_object('passenger',d.passenger_id,'subscription',d.subscription) into result;
    return result;
  end if;
  raise exception 'Operação inválida.';
end $$;
create or replace function public.van_push_test(op text,a jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select van_private.push_test(op,a)
$$;
revoke all on function van_private.push_test(text,jsonb),public.van_push_test(text,jsonb) from public,anon,authenticated;
grant execute on function van_private.push_test(text,jsonb),public.van_push_test(text,jsonb) to service_role;
notify pgrst,'reload schema';
