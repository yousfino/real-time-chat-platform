begin;

-- Direct conversations and their historical receipts are deliberately unchanged.
create table public.chat_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table public.group_members (
  group_id uuid not null references public.chat_groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key(group_id,user_id)
);
create index group_members_user on public.group_members(user_id,group_id);
create table public.group_messages (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.chat_groups(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  client_id uuid not null,
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  created_at timestamptz not null default now(),
  unique(sender_id,client_id),
  unique(id,group_id)
);
create index group_messages_history on public.group_messages(group_id,created_at desc,id desc);
create table public.group_message_receipts (
  message_id uuid not null,
  group_id uuid not null,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  delivered_at timestamptz,
  read_at timestamptz,
  primary key(message_id,recipient_id),
  foreign key(message_id,group_id) references public.group_messages(id,group_id) on delete cascade,
  check (read_at is null or (delivered_at is not null and read_at >= delivered_at))
);
create index group_receipts_unread on public.group_message_receipts(recipient_id,group_id) where read_at is null;
create index group_receipts_pending on public.group_message_receipts(recipient_id,message_id) where delivered_at is null;
create index direct_messages_unread on public.messages(conversation_id,sender_id) where read_at is null;

alter table public.chat_groups enable row level security;
alter table public.group_members enable row level security;
alter table public.group_messages enable row level security;
alter table public.group_message_receipts enable row level security;
revoke all on public.chat_groups,public.group_members,public.group_messages,public.group_message_receipts from public,anon,authenticated;
grant select on public.chat_groups,public.group_members,public.group_messages,public.group_message_receipts to authenticated;

-- This deliberately checks the current authenticated identity, never a caller-supplied user.
create function chat_private.is_group_member(group_ref uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.group_members gm where gm.group_id=group_ref and gm.user_id=auth.uid())
$$;
revoke execute on function chat_private.is_group_member(uuid) from public,anon,authenticated;
grant execute on function chat_private.is_group_member(uuid) to authenticated;
create policy group_read on public.chat_groups for select to authenticated using (chat_private.is_group_member(id));
create policy group_members_read on public.group_members for select to authenticated using (chat_private.is_group_member(group_id));
create policy group_messages_read on public.group_messages for select to authenticated using (chat_private.is_group_member(group_id));
create policy group_receipts_read on public.group_message_receipts for select to authenticated using (chat_private.is_group_member(group_id));

create function chat_private.require_group_members(group_ref uuid) returns uuid[]
language plpgsql stable security definer set search_path='' as $$
declare members uuid[];
begin
  if not chat_private.is_group_member(group_ref) then raise exception 'Not a group member' using errcode='42501'; end if;
  select array_agg(gm.user_id order by gm.user_id) into members from public.group_members gm where gm.group_id=group_ref;
  return members;
end
$$;

create function chat_private.create_chat_group(group_name text,invitees uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); group_ref uuid; members uuid[]; clean text:=btrim(group_name);
begin
  if me is null or not exists(select 1 from public.profiles where id=me) then raise exception 'Profile required' using errcode='42501'; end if;
  if clean is null or char_length(clean) not between 1 and 80 or invitees is null or cardinality(invitees) not between 2 and 9 then raise exception 'Invalid group' using errcode='22023'; end if;
  if array_position(invitees,null) is not null or me=any(invitees)
    or (select count(distinct x) from unnest(invitees) x)<>cardinality(invitees)
    or (select count(*) from public.profiles p where p.id=any(invitees))<>cardinality(invitees) then
    raise exception 'Invalid group members' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(me::text,57219));
  if (select count(*) from public.chat_groups where owner_id=me)>=50 then raise exception 'Group limit reached' using errcode='54000';end if;
  insert into public.chat_groups(name,owner_id) values(clean,me) returning id into group_ref;
  members:=array_append(invitees,me);
  insert into public.group_members(group_id,user_id) select group_ref,x from unnest(members) x;
  return jsonb_build_object('group_id',group_ref,'member_ids',members);
end
$$;
create function chat_private.get_chat_group_members(group_ref uuid) returns table(id uuid,display_name text)
language plpgsql stable security definer set search_path='' as $$
begin
  perform chat_private.require_group_members(group_ref);
  return query select p.id,p.display_name from public.group_members gm join public.profiles p on p.id=gm.user_id where gm.group_id=group_ref order by p.display_name,p.id;
end
$$;

create function chat_private.send_group_message(group_ref uuid,request_id uuid,message_body text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); members uuid[]; saved public.group_messages%rowtype; clean text:=btrim(message_body);
begin
  members:=chat_private.require_group_members(group_ref);
  if request_id is null or clean is null or char_length(clean) not between 1 and 4000 then raise exception 'Invalid message' using errcode='22023'; end if;
  insert into public.group_messages(group_id,sender_id,client_id,body) values(group_ref,me,request_id,clean) on conflict(sender_id,client_id) do nothing;
  select * into strict saved from public.group_messages where sender_id=me and client_id=request_id;
  if saved.group_id<>group_ref or saved.body<>clean then raise exception 'Conflicting request' using errcode='22023'; end if;
  insert into public.group_message_receipts(message_id,group_id,recipient_id)
    select saved.id,group_ref,x from unnest(members) x where x<>me on conflict(message_id,recipient_id) do nothing;
  return jsonb_build_object('message',to_jsonb(saved),'member_ids',members);
end
$$;

create function chat_private.mark_group_messages(group_ref uuid,message_ids uuid[],mark_read boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); members uuid[]; stamp timestamptz:=clock_timestamp(); changed uuid[];
begin
  members:=chat_private.require_group_members(group_ref);
  if message_ids is null or cardinality(message_ids) not between 1 and 50 or mark_read is null then raise exception 'Invalid receipt batch' using errcode='22023'; end if;
  with updated as (
    update public.group_message_receipts r set delivered_at=coalesce(r.delivered_at,stamp),
      read_at=case when mark_read then coalesce(r.read_at,greatest(r.delivered_at,stamp)) else r.read_at end
    where r.group_id=group_ref and r.recipient_id=me and r.message_id=any(message_ids)
      and (r.delivered_at is null or (mark_read and r.read_at is null))
    returning r.message_id
  ) select coalesce(array_agg(message_id),array[]::uuid[]) into changed from updated;
  return jsonb_build_object('member_ids',members,'changed_ids',changed);
end
$$;

-- One bounded conversation list; unread counts are recipient-specific and durable.
create function chat_private.list_chat_summaries()
returns table(id uuid,kind text,peer_id uuid,display_name text,unread_count bigint,member_count bigint)
language sql stable security definer set search_path='' as $$
  select summary.id,summary.kind,summary.peer_id,summary.display_name,summary.unread_count,summary.member_count
  from (
    select c.id,'direct'::text kind,p.id peer_id,p.display_name,
      (select count(*) from public.messages m where m.conversation_id=c.id and m.sender_id<>auth.uid() and m.read_at is null) unread_count,
      2::bigint member_count,c.created_at
    from public.direct_conversations c join public.profiles p on p.id=case when c.user_a=auth.uid() then c.user_b else c.user_a end
    where auth.uid() in(c.user_a,c.user_b)
    union all
    select g.id,'group'::text,null::uuid,g.name,
      (select count(*) from public.group_message_receipts r where r.group_id=g.id and r.recipient_id=auth.uid() and r.read_at is null),
      (select count(*) from public.group_members gm where gm.group_id=g.id),g.created_at
    from public.chat_groups g join public.group_members member on member.group_id=g.id and member.user_id=auth.uid()
  ) summary order by summary.created_at desc,summary.id limit 100
$$;

-- Defense in depth: API Redis limits cannot be bypassed without also meeting
-- a PostgreSQL cap. AFTER INSERT runs only for genuinely inserted messages.
create table chat_private.send_quota (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  minute_start timestamptz not null,
  sent_count integer not null check(sent_count>0)
);
revoke all on chat_private.send_quota from public,anon,authenticated;
create function chat_private.enforce_send_quota() returns trigger
language plpgsql security definer set search_path='' as $$
declare bucket timestamptz:=date_trunc('minute',clock_timestamp()); used integer;
begin
  insert into chat_private.send_quota as q(user_id,minute_start,sent_count) values(new.sender_id,bucket,1)
    on conflict(user_id) do update set minute_start=greatest(q.minute_start,excluded.minute_start),
      sent_count=case when q.minute_start>=excluded.minute_start then q.sent_count+1 else 1 end
    returning sent_count into used;
  if used>60 then raise exception 'Database send limit reached' using errcode='54000'; end if;
  return new;
end
$$;
revoke execute on function chat_private.enforce_send_quota() from public,anon,authenticated;
create trigger direct_send_quota after insert on public.messages for each row execute function chat_private.enforce_send_quota();
create trigger group_send_quota after insert on public.group_messages for each row execute function chat_private.enforce_send_quota();

create function public.create_chat_group(group_name text,invitees uuid[]) returns jsonb
language sql security invoker set search_path='' as $$select chat_private.create_chat_group(group_name,invitees)$$;
create function public.get_chat_group_members(group_ref uuid) returns table(id uuid,display_name text)
language sql stable security invoker set search_path='' as $$select * from chat_private.get_chat_group_members(group_ref)$$;
create function public.send_group_message(group_ref uuid,request_id uuid,message_body text) returns jsonb
language sql security invoker set search_path='' as $$select chat_private.send_group_message(group_ref,request_id,message_body)$$;
create function public.mark_group_messages(group_ref uuid,message_ids uuid[],mark_read boolean) returns jsonb
language sql security invoker set search_path='' as $$select chat_private.mark_group_messages(group_ref,message_ids,mark_read)$$;
create function public.list_chat_summaries()
returns table(id uuid,kind text,peer_id uuid,display_name text,unread_count bigint,member_count bigint)
language sql stable security invoker set search_path='' as $$select * from chat_private.list_chat_summaries()$$;
revoke execute on function chat_private.require_group_members(uuid),
 chat_private.create_chat_group(text,uuid[]),chat_private.get_chat_group_members(uuid),chat_private.send_group_message(uuid,uuid,text),
 chat_private.mark_group_messages(uuid,uuid[],boolean),chat_private.list_chat_summaries(),
 public.create_chat_group(text,uuid[]),public.get_chat_group_members(uuid),public.send_group_message(uuid,uuid,text),
 public.mark_group_messages(uuid,uuid[],boolean),public.list_chat_summaries() from public,anon,authenticated;
grant execute on function chat_private.create_chat_group(text,uuid[]),chat_private.get_chat_group_members(uuid),chat_private.send_group_message(uuid,uuid,text),
 chat_private.mark_group_messages(uuid,uuid[],boolean),chat_private.list_chat_summaries(),
 public.create_chat_group(text,uuid[]),public.get_chat_group_members(uuid),public.send_group_message(uuid,uuid,text),
 public.mark_group_messages(uuid,uuid[],boolean),public.list_chat_summaries() to authenticated;
commit;
