begin;

alter table public.messages
  add column delivered_at timestamptz,
  add column read_at timestamptz,
  add constraint messages_receipt_order check (
    read_at is null or (delivered_at is not null and read_at >= delivered_at)
  );
create index messages_pending_delivery on public.messages(created_at, id) where delivered_at is null;

-- Authorization for ephemeral socket subscriptions and receipt writes.
create function chat_private.get_direct_chat_peer(chat_id uuid)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare me uuid := auth.uid(); peer uuid;
begin
  select case when c.user_a = me then c.user_b else c.user_a end into peer
    from public.direct_conversations c where c.id = chat_id and me in (c.user_a,c.user_b);
  if me is null or peer is null then
    raise exception 'Not a conversation member' using errcode = '42501';
  end if;
  return peer;
end
$$;

create function chat_private.mark_direct_messages(chat_id uuid, message_ids uuid[], mark_read boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); peer uuid; stamp timestamptz := clock_timestamp(); changed uuid[];
begin
  peer := chat_private.get_direct_chat_peer(chat_id);
  if message_ids is null or cardinality(message_ids) not between 1 and 50 or mark_read is null then
    raise exception 'Invalid receipt batch' using errcode = '22023';
  end if;
  -- Only the recipient can advance a receipt. Retries never overwrite timestamps.
  with updated as (
    update public.messages m
      set delivered_at = coalesce(m.delivered_at, stamp),
          read_at = case when mark_read then coalesce(m.read_at, greatest(m.delivered_at, stamp))
                         else m.read_at end
    where m.conversation_id = chat_id and m.sender_id = peer and m.sender_id <> me
      and m.id = any(message_ids)
      and (m.delivered_at is null or (mark_read and m.read_at is null))
    returning m.id
  )
  select coalesce(array_agg(id), array[]::uuid[]) into changed from updated;
  return jsonb_build_object('peer_id', peer, 'changed_ids', changed);
end
$$;

create function public.get_direct_chat_peer(chat_id uuid)
returns uuid language sql stable security invoker set search_path = '' as $$
  select chat_private.get_direct_chat_peer(chat_id)
$$;
create function public.mark_direct_messages(chat_id uuid, message_ids uuid[], mark_read boolean)
returns jsonb language sql security invoker set search_path = '' as $$
  select chat_private.mark_direct_messages(chat_id, message_ids, mark_read)
$$;

revoke execute on function chat_private.get_direct_chat_peer(uuid),
  chat_private.mark_direct_messages(uuid,uuid[],boolean),
  public.get_direct_chat_peer(uuid), public.mark_direct_messages(uuid,uuid[],boolean)
  from public, anon, authenticated;
grant execute on function chat_private.get_direct_chat_peer(uuid),
  chat_private.mark_direct_messages(uuid,uuid[],boolean),
  public.get_direct_chat_peer(uuid), public.mark_direct_messages(uuid,uuid[],boolean)
  to authenticated;
commit;
