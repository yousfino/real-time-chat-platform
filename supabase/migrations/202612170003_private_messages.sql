begin;

create schema if not exists chat_private;
revoke all on schema chat_private from public, anon;
grant usage on schema chat_private to authenticated;

create table public.direct_conversations (
  id uuid primary key default gen_random_uuid(),
  user_a uuid not null references public.profiles(id) on delete cascade,
  user_b uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  check (user_a < user_b),
  unique (user_a, user_b)
);
create index direct_conversations_user_b on public.direct_conversations(user_b);
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.direct_conversations(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  client_id uuid not null,
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  created_at timestamptz not null default now(),
  unique (sender_id, client_id)
);
create index messages_history on public.messages(conversation_id, created_at desc, id desc);

alter table public.direct_conversations enable row level security;
alter table public.messages enable row level security;
revoke all on public.direct_conversations, public.messages from public, anon, authenticated;
grant select on public.direct_conversations, public.messages to authenticated;
create policy direct_conversation_read on public.direct_conversations for select to authenticated
  using ((select auth.uid()) in (user_a, user_b));
create policy message_read on public.messages for select to authenticated using (
  exists (select 1 from public.direct_conversations c where c.id = conversation_id
    and (select auth.uid()) in (c.user_a, c.user_b))
);

-- The private implementations bypass row policies only for the narrowly
-- defined operations below. The API-facing wrappers run as the caller.
create function chat_private.find_chat_profiles(query text)
returns table(id uuid, display_name text)
language sql stable security definer set search_path = '' as $$
  select p.id, p.display_name from public.profiles p
  where auth.uid() is not null and p.id <> auth.uid()
    and char_length(btrim(query)) between 2 and 80
    and strpos(lower(p.display_name), lower(btrim(query))) > 0
  order by p.display_name, p.id limit 20
$$;

create function chat_private.start_direct_chat(peer uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); result uuid;
begin
  if me is null or peer is null or me = peer
    or not exists (select 1 from public.profiles p where p.id = me)
    or not exists (select 1 from public.profiles p where p.id = peer) then
    raise exception 'Invalid conversation participants' using errcode = '42501';
  end if;
  insert into public.direct_conversations(user_a, user_b)
    values (least(me, peer), greatest(me, peer)) on conflict (user_a, user_b) do nothing;
  select c.id into strict result from public.direct_conversations c
    where c.user_a = least(me, peer) and c.user_b = greatest(me, peer);
  return result;
end
$$;

create function chat_private.list_direct_chats()
returns table(id uuid, peer_id uuid, display_name text)
language sql stable security definer set search_path = '' as $$
  select c.id, p.id, p.display_name from public.direct_conversations c
  join public.profiles p on p.id = case when c.user_a = auth.uid() then c.user_b else c.user_a end
  where auth.uid() in (c.user_a, c.user_b)
  order by c.created_at desc, c.id
  limit 100
$$;

create function chat_private.send_direct_message(chat_id uuid, request_id uuid, message_body text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); peer uuid; saved public.messages%rowtype; clean text := btrim(message_body);
begin
  select case when c.user_a = me then c.user_b else c.user_a end into peer
    from public.direct_conversations c where c.id = chat_id and me in (c.user_a, c.user_b);
  if me is null or peer is null then
    raise exception 'Not a conversation member' using errcode = '42501';
  end if;
  if request_id is null or clean is null or char_length(clean) not between 1 and 4000 then
    raise exception 'Invalid message' using errcode = '22023';
  end if;
  insert into public.messages(conversation_id, sender_id, client_id, body)
    values (chat_id, me, request_id, clean)
    on conflict (sender_id, client_id) do nothing;
  select * into strict saved from public.messages m where m.sender_id = me and m.client_id = request_id;
  if saved.conversation_id <> chat_id or saved.body <> clean then
    raise exception 'Request ID already used for a different message' using errcode = '22023';
  end if;
  return jsonb_build_object('message', to_jsonb(saved), 'peer_id', peer);
end
$$;

create function public.find_chat_profiles(query text)
returns table(id uuid, display_name text) language sql stable security invoker set search_path = '' as $$
  select * from chat_private.find_chat_profiles(query)
$$;
create function public.start_direct_chat(peer uuid)
returns uuid language sql security invoker set search_path = '' as $$
  select chat_private.start_direct_chat(peer)
$$;
create function public.list_direct_chats()
returns table(id uuid, peer_id uuid, display_name text) language sql stable security invoker set search_path = '' as $$
  select * from chat_private.list_direct_chats()
$$;
create function public.send_direct_message(chat_id uuid, request_id uuid, message_body text)
returns jsonb language sql security invoker set search_path = '' as $$
  select chat_private.send_direct_message(chat_id, request_id, message_body)
$$;

revoke execute on function chat_private.find_chat_profiles(text), chat_private.start_direct_chat(uuid),
 chat_private.list_direct_chats(), chat_private.send_direct_message(uuid,uuid,text),
 public.find_chat_profiles(text), public.start_direct_chat(uuid), public.list_direct_chats(),
 public.send_direct_message(uuid,uuid,text) from public, anon, authenticated;
grant execute on function chat_private.find_chat_profiles(text), chat_private.start_direct_chat(uuid),
 chat_private.list_direct_chats(), chat_private.send_direct_message(uuid,uuid,text),
 public.find_chat_profiles(text), public.start_direct_chat(uuid), public.list_direct_chats(),
 public.send_direct_message(uuid,uuid,text) to authenticated;
commit;
