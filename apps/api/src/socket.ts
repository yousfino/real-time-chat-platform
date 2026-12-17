import { Server } from 'socket.io';
import type { Server as HttpServer } from 'node:http';
import type { VerifyToken } from './auth.js';
import { messageInput, userRoom, watchInput, typingInput, receiptInput, groupCreateInput, type PersistMessage, type ChatActivity, type GroupActivity } from './chat.js';

import type { RateLimit,RateOperation } from './rate-limit.js';

const presenceRoom=(id:string)=>'presence:'+id;
const typingKey=(chatId:string,id:string)=>chatId+':'+id;
const typingLifetime=4000;

export function attachSockets(server: HttpServer, origin: string, verify: VerifyToken, persist: PersistMessage, activity:ChatActivity,group?:GroupActivity,rateLimit?:RateLimit) {
  const io = new Server(server, { maxHttpBufferSize: 32 * 1024, cors: { origin }, allowRequest: (req, cb) => cb(null, req.headers.origin === origin) });
  const typingUsers=new Map<string,Set<string>>();
  const online=(id:string)=>(io.sockets.adapter.rooms.get(userRoom(id))?.size??0)>0;
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth.token;
      const identity = typeof token === 'string' ? await verify(token) : null;
      if (!identity) return next(new Error('Unauthorized'));
      socket.data.userId = identity.id;
      next();
    } catch { next(new Error('Identity provider unavailable')); }
  });
  io.on('connection', (socket) => {
    const userId = String(socket.data.userId);
    const token = String(socket.handshake.auth.token);
    let expiration: number;
    try { expiration = Number(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp) * 1000; }
    catch { expiration = NaN; }
    if (!Number.isFinite(expiration) || expiration <= Date.now()) { socket.disconnect(true); return; }
    const timer = setTimeout(() => socket.disconnect(true), Math.min(expiration - Date.now(), 2147483647));
    const wasOnline=online(userId);
    void socket.join(userRoom(userId));
    if(!wasOnline) io.to(presenceRoom(userId)).emit('presence:changed',{userId,online:true});
    let watching:{chatId:string;peerId:string}|null=null;
    let watchVersion=0;
    let lastWatch=0;
    let watchBusy=false;
    let typingTimer:ReturnType<typeof setTimeout>|undefined;
    let lastTyping=0;
    let lastReceipt=0;
    let receiptBusy=false;
    function stopTyping() {
      clearTimeout(typingTimer);typingTimer=undefined;
      if(!watching) return;
      const key=typingKey(watching.chatId,userId);
      const active=typingUsers.get(key);
      if(!active?.delete(socket.id)) return;
      if(!active.size) {
        typingUsers.delete(key);
        io.to(userRoom(watching.peerId)).emit('typing:changed',{chatId:watching.chatId,userId,active:false});
      }
    }
    function clearWatch() {
      stopTyping();
      if(watching) void socket.leave(presenceRoom(watching.peerId));
      watching=null;
      lastTyping=0;
    }
    socket.once('disconnect', () => {
      clearTimeout(timer);watchVersion++;clearWatch();
      if(!online(userId)) io.to(presenceRoom(userId)).emit('presence:changed',{userId,online:false});
    });
    socket.emit('system:ready', { connected: true });
    socket.on('chat:watch',async(raw:unknown,ack:unknown)=>{
      if(typeof ack!=='function') return;
      const input=watchInput.safeParse(raw);
      if(!input.success) {ack({ok:false});return;}
      if(input.data.chatId===null) {watchVersion++;clearWatch();ack({ok:true});return;}
      if(watchBusy || Date.now()-lastWatch<200) {ack({ok:false,retry:true});return;}
      lastWatch=Date.now();watchBusy=true;
      const version=++watchVersion;
      clearWatch();
      try {
        const peerId=await activity.peer(token,input.data.chatId);
        if(!socket.connected || version!==watchVersion || Date.now()>=expiration) {ack({ok:false,retry:true});return;}
        watching={chatId:input.data.chatId,peerId};
        void socket.join(presenceRoom(peerId));
        ack({ok:true,peerId,online:online(peerId),typing:(typingUsers.get(typingKey(input.data.chatId,peerId))?.size??0)>0});
      } catch {ack({ok:false});}
      finally {watchBusy=false;}
    });
    socket.on('typing:set',(raw:unknown)=>{
      const input=typingInput.safeParse(raw);
      if(!input.success || !watching || input.data.chatId!==watching.chatId || Date.now()>=expiration) return;
      if(!input.data.active) {stopTyping();return;}
      if(Date.now()-lastTyping<600) return;
      lastTyping=Date.now();
      const key=typingKey(watching.chatId,userId);
      const active=typingUsers.get(key)??new Set<string>();
      active.add(socket.id);typingUsers.set(key,active);
      // Repeated signals renew the recipient's fallback timer.
      io.to(userRoom(watching.peerId)).emit('typing:changed',{chatId:watching.chatId,userId,active:true});
      clearTimeout(typingTimer);typingTimer=setTimeout(stopTyping,typingLifetime);
    });
    socket.on('messages:receipt',async(raw:unknown,ack:unknown)=>{
      if(typeof ack!=='function') return;
      const input=receiptInput.safeParse(raw);
      if(!input.success) {ack({ok:false});return;}
      if(receiptBusy || Date.now()-lastReceipt<100) {ack({ok:false,retry:true});return;}
      receiptBusy=true;lastReceipt=Date.now();
      try {
        if(Date.now()>=expiration) {ack({ok:false});return;}
        if(input.data.kind==='group'){
          if(!group)throw new Error('Group unavailable');
          const result=await group.receipt(token,input.data);
          if(!result.member_ids.includes(userId))throw new Error('Unexpected membership');
          if(result.changed_ids.length)io.to(result.member_ids.map(userRoom)).emit('receipts:changed',{kind:'group',chatId:input.data.chatId,messageIds:result.changed_ids});
        }else{
          const result=await activity.receipt(token,input.data);
          if(result.changed_ids.length)io.to(userRoom(userId)).to(userRoom(result.peer_id)).emit('receipts:changed',{chatId:input.data.chatId,messageIds:result.changed_ids});
        }
        ack({ok:true});
      } catch {ack({ok:false});}
      finally {receiptBusy=false;}
    });
    async function permit(operation:RateOperation,ack:(value:object)=>void) {
      try{
        if(!rateLimit)throw new Error('Rate limiter unavailable');
        const result=await rateLimit(userId,operation);
        if(!result.allowed){ack({ok:false,error:'Rate limit reached. Retry in '+result.retryAfterSeconds+'s.',retryAfterSeconds:result.retryAfterSeconds});return false;}
        return true;
      }catch{ack({ok:false,error:'Send protection temporarily unavailable. Try again later.'});return false;}
    }
    let creating=false;
    socket.on('group:create',async(raw:unknown,ack:unknown)=>{
      if(typeof ack!=='function')return;
      const input=groupCreateInput.safeParse(raw);
      if(!input.success||input.data.invitees.includes(userId)||!group){ack({ok:false,error:'Select two to nine other members and a group name.'});return;}
      if(creating){ack({ok:false,error:'Group creation in progress.'});return;}
      creating=true;
      try{
        const identity=await verify(token);
        if(!identity||identity.id!==userId||Date.now()>=expiration){ack({ok:false,error:'Session expired'});socket.disconnect(true);return;}
        if(!await permit('create-group',value=>ack(value)))return;
        const result=await group.create(token,input.data);
        if(!result.member_ids.includes(userId))throw new Error('Unexpected group response');
        io.to(result.member_ids.map(userRoom)).emit('chat:changed');
        ack({ok:true,id:result.group_id});
      }catch{ack({ok:false,error:'Unable to create group. Refresh chats before retrying.'});}
      finally{creating=false;}
    });
    let inFlight = false;
    socket.on('message:send', async (raw: unknown, ack: unknown) => {
      if (typeof ack !== 'function') return;
      const input = messageInput.safeParse(raw);
      if (!input.success) { ack({ok: false, error: 'Invalid message'}); return; }
      if (inFlight) { ack({ok: false, error: 'Send in progress; retry'}); return; }
      inFlight = true;
      try {
        const identity = await verify(token);
        if (!identity || identity.id !== userId || Date.now() >= expiration) { ack({ok: false, error: 'Session expired'}); socket.disconnect(true); return; }
        if(!await permit('send',value=>ack(value)))return;
        if(input.data.kind==='group'){
          if(!group)throw new Error('Group unavailable');
          const result=await group.send(token,input.data);
          if(result.message.sender_id!==userId||result.message.group_id!==input.data.chatId||result.message.client_id!==input.data.requestId||!result.member_ids.includes(userId))throw new Error('Unexpected group response');
          io.to(result.member_ids.map(userRoom)).emit('chat:changed');
          const recipients=result.member_ids.filter(id=>id!==userId);
          if(recipients.length)io.to(recipients.map(userRoom)).emit('message:incoming',{kind:'group',chatId:input.data.chatId,messageIds:[result.message.id]});
          ack({ok:true,id:result.message.id});return;
        }
        const result = await persist(token, input.data);
        if (result.message.sender_id !== userId || result.message.conversation_id !== input.data.chatId || result.message.client_id !== input.data.requestId) throw new Error('Unexpected database response');
        io.to(userRoom(userId)).to(userRoom(result.peer_id)).emit('chat:changed');
        io.to(userRoom(result.peer_id)).emit('message:incoming',{chatId:input.data.chatId,messageIds:[result.message.id]});
        ack({ok: true, id: result.message.id});
      } catch { ack({ok: false, error: 'Unable to send. Retry the same message.'}); }
      finally { inFlight = false; }
    });
  });
  return io;
}
