begin;
insert into auth.users(id) values
 ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002'), ('00000000-0000-4000-8000-000000000003');
insert into public.profiles(id,display_name) values
 ('00000000-0000-4000-8000-000000000001','Alice'), ('00000000-0000-4000-8000-000000000002','Bob'), ('00000000-0000-4000-8000-000000000003','Charlie');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
select set_config('test.chat',public.start_direct_chat('00000000-0000-4000-8000-000000000002')::text,true);
select set_config('test.message',public.send_direct_message(current_setting('test.chat')::uuid,gen_random_uuid(),'hello')->'message'->>'id',true);
do $$
declare chat uuid:=current_setting('test.chat')::uuid; msg uuid:=current_setting('test.message')::uuid; result jsonb;
begin
  if public.get_direct_chat_peer(chat) <> '00000000-0000-4000-8000-000000000002'::uuid then raise exception 'Wrong peer'; end if;
  result:=public.mark_direct_messages(chat,array[msg],true);
  if jsonb_array_length(result->'changed_ids')<>0 then raise exception 'Sender forged receipt';end if;
  if exists(select 1 from public.messages where id=msg and (delivered_at is not null or read_at is not null)) then raise exception 'Sender advanced receipt';end if;
  begin
    update public.messages set read_at=now(),delivered_at=now() where id=msg;
    raise exception 'Direct update allowed';
  exception when insufficient_privilege then null;end;
end
$$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
do $$
declare chat uuid:=current_setting('test.chat')::uuid; msg uuid:=current_setting('test.message')::uuid; result jsonb; delivery timestamptz; read_time timestamptz; reply uuid;
begin
  if public.get_direct_chat_peer(chat) <> '00000000-0000-4000-8000-000000000001'::uuid then raise exception 'Wrong receiver peer'; end if;
  result:=public.mark_direct_messages(chat,array[msg],false);
  if result->'changed_ids'<>jsonb_build_array(msg) then raise exception 'Delivery not recorded';end if;
  select delivered_at into strict delivery from public.messages where id=msg;
  if delivery is null or exists(select 1 from public.messages where id=msg and read_at is not null) then raise exception 'Invalid delivered state';end if;
  result:=public.mark_direct_messages(chat,array[msg],false);
  if jsonb_array_length(result->'changed_ids')<>0 then raise exception 'Delivery retry not idempotent';end if;
  result:=public.mark_direct_messages(chat,array[msg],true);
  if result->'changed_ids'<>jsonb_build_array(msg) then raise exception 'Read not recorded';end if;
  select read_at into strict read_time from public.messages where id=msg;
  if read_time is null or read_time<delivery then raise exception 'Invalid read time';end if;
  result:=public.mark_direct_messages(chat,array[msg],true);
  if jsonb_array_length(result->'changed_ids')<>0 or not exists(select 1 from public.messages where id=msg and delivered_at=delivery and read_at=read_time) then raise exception 'Read retry changed timestamps';end if;
  reply:=(public.send_direct_message(chat,gen_random_uuid(),'reply')->'message'->>'id')::uuid;
  perform set_config('test.reply',reply::text,true);
  result:=public.mark_direct_messages(chat,array[reply],true);
  if jsonb_array_length(result->'changed_ids')<>0 then raise exception 'Recipient forged own receipt';end if;
  begin
    perform public.mark_direct_messages(chat,array[]::uuid[],true);
    raise exception 'Empty receipt batch accepted';
  exception when sqlstate '22023' then null;end;
  begin
    perform public.mark_direct_messages(chat,array_fill(msg,array[51]),true);
    raise exception 'Oversized receipt batch accepted';
  exception when sqlstate '22023' then null;end;
end
$$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $$
declare reply uuid:=current_setting('test.reply')::uuid; chat uuid:=current_setting('test.chat')::uuid;
begin
  perform public.mark_direct_messages(chat,array[reply],true);
  if not exists(select 1 from public.messages where id=reply and read_at is not null and delivered_at is not null and read_at>=delivered_at) then raise exception 'Read did not imply delivery';end if;
end
$$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
do $$
begin
  begin
    perform public.get_direct_chat_peer(current_setting('test.chat')::uuid);
    raise exception 'Non-member learned peer';
  exception when insufficient_privilege then null;end;
  begin
    perform public.mark_direct_messages(current_setting('test.chat')::uuid,array[current_setting('test.message')::uuid],true);
    raise exception 'Non-member changed receipt';
  exception when insufficient_privilege then null;end;
end
$$;
reset role;
set local role anon;
do $$
begin
  begin
    perform public.get_direct_chat_peer(current_setting('test.chat')::uuid);
    raise exception 'Anonymous learned peer';
  exception when insufficient_privilege then null;end;
  begin
    perform public.mark_direct_messages(current_setting('test.chat')::uuid,array[current_setting('test.message')::uuid],true);
    raise exception 'Anonymous changed receipt';
  exception when insufficient_privilege then null;end;
end
$$;
rollback;
