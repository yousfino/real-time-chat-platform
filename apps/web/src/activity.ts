import type { Socket } from 'socket.io-client';
import type { SupabaseClient } from '@supabase/supabase-js';

type Receipt = {chatId:string;messageIds:string[];read:boolean};
type Ack = {ok:boolean;retry?:boolean};
const queues=new WeakMap<Socket,Promise<boolean>>();
const wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

// Serialize receipts from notifications, inbox sync and the open conversation.
export function queueReceipt(socket:Socket,input:Receipt):Promise<boolean> {
  const previous=queues.get(socket)??Promise.resolve(true);
  const next=previous.catch(()=>false).then(async()=>{
    for(let attempt=0;attempt<3&&socket.connected;attempt++) {
      try {
        const ack=await socket.timeout(12000).emitWithAck('messages:receipt',input) as Ack;
        if(ack?.ok) return true;
        if(!ack?.retry) return false;
      } catch { /* Idempotent database operation; retry on lost acknowledgement. */ }
      await wait(200*(attempt+1));
    }
    return false;
  });
  queues.set(socket,next);
  void next.finally(()=>{if(queues.get(socket)===next)queues.delete(socket);});
  return next;
}

// On reconnection acknowledge pending incoming IDs visible via RLS, even
// when the user has not opened a conversation. No message body is needed.
const syncing=new WeakSet<Socket>();
export async function syncInbox(client:SupabaseClient,socket:Socket,userId:string) {
  if(syncing.has(socket)) return;
  syncing.add(socket);
  try {
    for(let page=0;page<10&&socket.connected;page++) {
      const {data,error}=await client.from('messages').select('id,conversation_id')
        .neq('sender_id',userId).is('delivered_at',null)
        .order('created_at').order('id').limit(50);
      if(error||!data?.length||!socket.connected) return;
      const byChat=new Map<string,string[]>();
      for(const row of data) {
        const ids=byChat.get(row.conversation_id)??[];
        ids.push(row.id);byChat.set(row.conversation_id,ids);
      }
      for(const [chatId,messageIds] of byChat) {
        if(!await queueReceipt(socket,{chatId,messageIds,read:false})) return;
      }
      if(data.length<50) return;
    }
  } catch { /* A reconnect or the manual refresh button retries pending IDs. */ }
  finally {syncing.delete(socket);}
}
