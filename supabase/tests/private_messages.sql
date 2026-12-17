begin;
insert into auth.users(id) values
 ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002'), ('00000000-0000-4000-8000-000000000003');
insert into public.profiles(id,display_name) values
 ('00000000-0000-4000-8000-000000000001','Alice'), ('00000000-0000-4000-8000-000000000002','Bob'), ('00000000-0000-4000-8000-000000000003','Charlie');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
select set_config('test.chat',public.start_direct_chat('00000000-0000-4000-8000-000000000002')::text,true);
do $$
declare chat uuid := current_setting('test.chat')::uuid;
  request uuid := '00000000-0000-4000-8000-000000000004'; first_result jsonb; second_result jsonb;
begin
  if (select count(*) from public.profiles) <> 1 then raise exception 'Profile privacy regression'; end if;
  if (select count(*) from public.find_chat_profiles('bo')) <> 1 then raise exception 'Discovery failed'; end if;
  if public.start_direct_chat('00000000-0000-4000-8000-000000000002') <> chat then raise exception 'Duplicate conversation'; end if;
  first_result := public.send_direct_message(chat,request,'  hello  ');
  second_result := public.send_direct_message(chat,request,'hello');
  if first_result <> second_result or (select count(*) from public.messages) <> 1 then raise exception 'Duplicate message'; end if;
  if first_result->'message'->>'sender_id' <> auth.uid()::text then raise exception 'Incorrect sender'; end if;
  if first_result->'message'->>'body' <> 'hello' then raise exception 'Message trim failed'; end if;
  begin
    perform public.send_direct_message(chat,request,'different');
    raise exception 'Conflicting request accepted';
  exception when sqlstate '22023' then null; end;
  begin
    perform public.send_direct_message(chat,gen_random_uuid(),'  ');
    raise exception 'Empty body accepted';
  exception when sqlstate '22023' then null; end;
end
$$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
do $$
declare chat uuid := current_setting('test.chat')::uuid; result jsonb;
begin
  if (select count(*) from public.messages) <> 1 then raise exception 'Recipient cannot read'; end if;
  if (select count(*) from public.list_direct_chats()) <> 1 then raise exception 'Recipient conversation missing'; end if;
  if public.start_direct_chat('00000000-0000-4000-8000-000000000001') <> chat then raise exception 'Reverse duplicate conversation'; end if;
  result := public.send_direct_message(chat,gen_random_uuid(),'reply');
  if result->'message'->>'sender_id' <> auth.uid()::text then raise exception 'Incorrect reply sender'; end if;
  if (select count(*) from public.messages) <> 2 then raise exception 'Reply not durable'; end if;
  begin
    insert into public.messages(conversation_id,sender_id,client_id,body)
      values(chat,'00000000-0000-4000-8000-000000000001',gen_random_uuid(),'forged');
    raise exception 'Direct insert allowed';
  exception when insufficient_privilege then null; end;
end
$$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
do $$
begin
  if (select count(*) from public.messages) <> 0 then raise exception 'Non-member read messages'; end if;
  if (select count(*) from public.direct_conversations) <> 0 then raise exception 'Non-member read conversation'; end if;
  if (select count(*) from public.list_direct_chats()) <> 0 then raise exception 'Non-member listed conversation'; end if;
  begin
    perform public.send_direct_message(current_setting('test.chat')::uuid,gen_random_uuid(),'unauthorized');
    raise exception 'Non-member sent message';
  exception when insufficient_privilege then null; end;
end
$$;
reset role;
set local role anon;
do $$
begin
  begin
    perform public.find_chat_profiles('al');
    raise exception 'Anonymous RPC access';
  exception when insufficient_privilege then null; end;
  begin
    perform id from public.messages;
    raise exception 'Anonymous direct access';
  exception when insufficient_privilege then null; end;
end
$$;
rollback;
