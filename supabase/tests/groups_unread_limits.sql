begin;
insert into auth.users(id) values
 ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002'),
 ('00000000-0000-4000-8000-000000000003'), ('00000000-0000-4000-8000-000000000004');
insert into public.profiles(id,display_name) values
 ('00000000-0000-4000-8000-000000000001','Alice'),('00000000-0000-4000-8000-000000000002','Bob'),
 ('00000000-0000-4000-8000-000000000003','Charlie'),('00000000-0000-4000-8000-000000000004','Outsider');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
select set_config('test.group',public.create_chat_group('Team',array['00000000-0000-4000-8000-000000000002'::uuid,'00000000-0000-4000-8000-000000000003'::uuid])->>'group_id',true);
select set_config('test.direct',public.start_direct_chat('00000000-0000-4000-8000-000000000002')::text,true);
select set_config('test.request',gen_random_uuid()::text,true);
select set_config('test.message',public.send_group_message(current_setting('test.group')::uuid,current_setting('test.request')::uuid,'Hello')->'message'->>'id',true);
select set_config('test.direct_message',public.send_direct_message(current_setting('test.direct')::uuid,gen_random_uuid(),'Private')->'message'->>'id',true);
do $$
declare group_ref uuid:=current_setting('test.group')::uuid; message uuid:=current_setting('test.message')::uuid; result jsonb;
begin
  if (select count(*) from public.get_chat_group_members(group_ref))<>3 then raise exception 'Missing group members';end if;
  if (select count(*) from public.group_message_receipts where message_id=message)<>2 then raise exception 'Missing recipient receipts';end if;
  if (select count(*) from public.list_chat_summaries())<>2 then raise exception 'Missing summaries';end if;
  if exists(select 1 from public.list_chat_summaries() where unread_count<>0) then raise exception 'Own messages unread';end if;
  result:=public.send_group_message(group_ref,current_setting('test.request')::uuid,'Hello');
  if result->'message'->>'id'<>message::text or (select count(*) from public.group_messages)<>1 then raise exception 'Retry duplicated group message';end if;
  if jsonb_array_length(public.mark_group_messages(group_ref,array[message],true)->'changed_ids')<>0 then raise exception 'Sender forged a receipt';end if;
  begin
    perform public.create_chat_group('Invalid',array['00000000-0000-4000-8000-000000000002'::uuid,'00000000-0000-4000-8000-000000000002'::uuid]);
    raise exception 'Duplicate member accepted';
  exception when sqlstate '22023' then null;end;
end
$$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
do $$
declare group_ref uuid:=current_setting('test.group')::uuid; message uuid:=current_setting('test.message')::uuid; result jsonb;
begin
  if (select unread_count from public.list_chat_summaries() where kind='group')<>1
    or (select unread_count from public.list_chat_summaries() where kind='direct')<>1 then raise exception 'Unread counts missing';end if;
  result:=public.mark_group_messages(group_ref,array[message],false);
  if jsonb_array_length(result->'changed_ids')<>1 then raise exception 'Delivery failed';end if;
  if (select unread_count from public.list_chat_summaries() where kind='group')<>1 then raise exception 'Delivery cleared unread';end if;
  result:=public.mark_group_messages(group_ref,array[message],true);
  if jsonb_array_length(result->'changed_ids')<>1 then raise exception 'Read failed';end if;
  if (select unread_count from public.list_chat_summaries() where kind='group')<>0 then raise exception 'Group unread not cleared';end if;
  if (select count(*) from public.group_message_receipts where message_id=message and read_at is not null)<>1 then raise exception 'Read modified another member';end if;
  if jsonb_array_length(public.mark_group_messages(group_ref,array[message],true)->'changed_ids')<>0 then raise exception 'Read retry not idempotent';end if;
  perform public.mark_direct_messages(current_setting('test.direct')::uuid,array[current_setting('test.direct_message')::uuid],true);
  if (select unread_count from public.list_chat_summaries() where kind='direct')<>0 then raise exception 'Direct unread not cleared';end if;
  begin
    update public.group_message_receipts set delivered_at=now(),read_at=now() where message_id=message;
    raise exception 'Direct receipt write allowed';
  exception when insufficient_privilege then null;end;
end
$$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
do $$
begin
  if (select unread_count from public.list_chat_summaries() where kind='group')<>1 then raise exception 'Member unread state shared';end if;
  perform public.mark_group_messages(current_setting('test.group')::uuid,array[current_setting('test.message')::uuid],true);
  if (select unread_count from public.list_chat_summaries() where kind='group')<>0 then raise exception 'Member unread not cleared';end if;
  if (select count(*) from public.group_message_receipts where message_id=current_setting('test.message')::uuid and read_at is not null)<>2 then raise exception 'Independent receipts missing';end if;
end
$$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000004',true);
do $$
declare group_ref uuid:=current_setting('test.group')::uuid;
begin
  if (select count(*) from public.chat_groups)<>0 or (select count(*) from public.group_members)<>0 or (select count(*) from public.group_messages)<>0 or (select count(*) from public.group_message_receipts)<>0 or (select count(*) from public.list_chat_summaries())<>0 then raise exception 'Outsider read group';end if;
  begin
    perform public.get_chat_group_members(group_ref);
    raise exception 'Outsider learned members';
  exception when insufficient_privilege then null;end;
  begin
    perform public.send_group_message(group_ref,gen_random_uuid(),'forged');
    raise exception 'Outsider sent';
  exception when insufficient_privilege then null;end;
  begin
    perform public.mark_group_messages(group_ref,array[current_setting('test.message')::uuid],true);
    raise exception 'Outsider updated receipts';
  exception when insufficient_privilege then null;end;
end
$$;
reset role;
-- Fill the quota as administrator in the isolated fixture. A future bucket
-- avoids a flaky minute-boundary test; the trigger must not reset backwards.
update chat_private.send_quota set sent_count=60,minute_start=date_trunc('minute',clock_timestamp())+interval '1 minute'
 where user_id='00000000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $$
declare group_ref uuid:=current_setting('test.group')::uuid;
begin
  perform public.send_group_message(group_ref,current_setting('test.request')::uuid,'Hello');
  begin
    perform public.send_group_message(group_ref,gen_random_uuid(),'Over quota');
    raise exception 'Group quota bypass';
  exception when sqlstate '54000' then null;end;
  begin
    perform public.send_direct_message(current_setting('test.direct')::uuid,gen_random_uuid(),'Over quota');
    raise exception 'Direct quota bypass';
  exception when sqlstate '54000' then null;end;
  if (select count(*) from public.group_messages)<>1 or (select count(*) from public.messages)<>1 then raise exception 'Quota rejection persisted message';end if;
end
$$;
reset role;
set local role anon;
do $$
begin
  begin
    perform public.list_chat_summaries();
    raise exception 'Anonymous summaries allowed';
  exception when insufficient_privilege then null;end;
  begin
    perform public.create_chat_group('Invalid',array[]::uuid[]);
    raise exception 'Anonymous create allowed';
  exception when insufficient_privilege then null;end;
end
$$;
rollback;
