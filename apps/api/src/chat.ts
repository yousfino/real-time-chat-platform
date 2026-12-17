import { z } from 'zod';
export const messageInput = z.object({
  chatId: z.string().uuid(),
  requestId: z.string().uuid(),
  body: z.string().trim().min(1).max(4000),
  kind:z.enum(['direct','group']).optional()
}).strict();
export type MessageInput = z.infer<typeof messageInput>;
const saved = z.object({
  peer_id: z.string().uuid(),
  message: z.object({
    id: z.string().uuid(), conversation_id: z.string().uuid(),
    sender_id: z.string().uuid(), client_id: z.string().uuid(),
    body: z.string(), created_at: z.string()
  })
});
export type SavedMessage = z.infer<typeof saved>;
export type PersistMessage = (token: string, input: MessageInput) => Promise<SavedMessage>;
export function createPersistence(url: string, key: string): PersistMessage {
  return async (token, input) => {
    if (!url || !key) throw new Error('Missing database configuration');
    const response = await fetch(new URL('/rest/v1/rpc/send_direct_message', url), {
      method: 'POST',
      headers: { apikey: key, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({chat_id: input.chatId, request_id: input.requestId, message_body: input.body}),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? 'Not authorized' : 'Unable to persist message');
    return saved.parse(await response.json());
  };
}
export function userRoom(id: string) { return 'user:' + id; }

export const watchInput = z.object({chatId:z.string().uuid().nullable()}).strict();
export const typingInput = z.object({chatId:z.string().uuid(),active:z.boolean()}).strict();
export const receiptInput = z.object({
  chatId:z.string().uuid(), messageIds:z.array(z.string().uuid()).min(1).max(50), read:z.boolean(),kind:z.enum(['direct','group']).optional()
}).strict();
export type ReceiptInput = z.infer<typeof receiptInput>;
export type ChatActivity = {
  peer: (token:string,chatId:string)=>Promise<string>;
  receipt: (token:string,input:ReceiptInput)=>Promise<{peer_id:string;changed_ids:string[]}>;
};

export function createActivity(url:string,key:string):ChatActivity {
  async function rpc(token:string,name:string,body:object):Promise<unknown> {
    if (!url || !key) throw new Error('Missing database configuration');
    const response=await fetch(new URL('/rest/v1/rpc/'+name,url),{
      method:'POST',headers:{apikey:key,Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('Activity operation rejected');
    return response.json();
  }
  return {
    peer:async(token,chatId)=>z.string().uuid().parse(await rpc(token,'get_direct_chat_peer',{chat_id:chatId})),
    receipt:async(token,input)=>z.object({peer_id:z.string().uuid(),changed_ids:z.array(z.string().uuid()).max(50)})
      .parse(await rpc(token,'mark_direct_messages',{chat_id:input.chatId,message_ids:input.messageIds,mark_read:input.read}))
  };
}

export const groupCreateInput=z.object({
  name:z.string().trim().min(1).max(80),invitees:z.array(z.string().uuid()).min(2).max(9)
}).strict().refine(input=>new Set(input.invitees).size===input.invitees.length);
type GroupCreate=z.infer<typeof groupCreateInput>;
const members=z.array(z.string().uuid()).min(1).max(10);
const groupCreated=z.object({group_id:z.string().uuid(),member_ids:members});
const groupSaved=z.object({member_ids:members,message:z.object({
  id:z.string().uuid(),group_id:z.string().uuid(),sender_id:z.string().uuid(),client_id:z.string().uuid(),
  body:z.string(),created_at:z.string()
})});
const groupReceipt=z.object({member_ids:members,changed_ids:z.array(z.string().uuid()).max(50)});
export type GroupActivity={
  create:(token:string,input:GroupCreate)=>Promise<z.infer<typeof groupCreated>>;
  send:(token:string,input:MessageInput)=>Promise<z.infer<typeof groupSaved>>;
  receipt:(token:string,input:ReceiptInput)=>Promise<z.infer<typeof groupReceipt>>;
};
export function createGroupActivity(url:string,key:string):GroupActivity {
  async function rpc(token:string,name:string,body:object):Promise<unknown> {
    if(!url||!key)throw new Error('Missing database configuration');
    const response=await fetch(new URL('/rest/v1/rpc/'+name,url),{
      method:'POST',headers:{apikey:key,Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(10000)
    });
    if(!response.ok)throw new Error('Group operation rejected');
    return response.json();
  }
  return {
    create:async(token,input)=>groupCreated.parse(await rpc(token,'create_chat_group',{group_name:input.name,invitees:input.invitees})),
    send:async(token,input)=>groupSaved.parse(await rpc(token,'send_group_message',{group_ref:input.chatId,request_id:input.requestId,message_body:input.body})),
    receipt:async(token,input)=>groupReceipt.parse(await rpc(token,'mark_group_messages',{group_ref:input.chatId,message_ids:input.messageIds,mark_read:input.read}))
  };
}
