import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { io as connect, type Socket } from 'socket.io-client';
import { attachSockets } from './socket.js';
import { messageInput, receiptInput, typingInput, type PersistMessage, type ChatActivity, type GroupActivity } from './chat.js';

const a='00000000-0000-4000-8000-000000000001';
const b='00000000-0000-4000-8000-000000000002';
const c='00000000-0000-4000-8000-000000000003';
const chatId='00000000-0000-4000-8000-000000000004';
const requestId='00000000-0000-4000-8000-000000000005';
const messageId='00000000-0000-4000-8000-000000000006';
const origin='http://localhost:5173';
const token=(id:string)=>'test.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+60})).toString('base64url')+'.'+id;

test('message validation rejects impersonation, missing IDs and invalid bodies',()=>{
  const valid={chatId,requestId,body:' hello '};
  assert.equal(messageInput.parse(valid).body,'hello');
  for (const input of [{...valid,sender_id:b},{...valid,body:'   '},{...valid,body:'x'.repeat(4001)},{...valid,chatId:'invalid'}]) {
    assert.equal(messageInput.safeParse(input).success,false);
  }
});

test('authenticated sockets notify only conversation participants after persistence', {timeout:15000}, async()=>{
  const server=createServer();
  const tokens=new Map([a,b,c].map(id=>[token(id),id]));
  const byUser=(id:string)=>Array.from(tokens.entries()).find(([,user])=>user===id)![0];
  let writes=0;
  let release:()=>void=()=>{};
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const persist:PersistMessage=async (identity,input)=>{
    const sender=tokens.get(identity);
    if (sender!==a || input.chatId!==chatId) throw new Error('Not a member');
    writes++;
    await gate;
    return {peer_id:b,message:{id:messageId,conversation_id:input.chatId,sender_id:sender,client_id:input.requestId,body:input.body,created_at:new Date().toISOString()}};
  };
  const activity:ChatActivity={peer:async()=>{throw new Error('not used');},receipt:async()=>{throw new Error('not used');}};
  const io=attachSockets(server,origin,async t=>tokens.has(t)?{id:tokens.get(t)!}:null,persist,activity,undefined,async()=>({allowed:true,retryAfterSeconds:60}));
  const sockets:Socket[]=[];
  try {
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const address=server.address();
    assert.ok(address && typeof address!=='string');
    const url='http://127.0.0.1:'+address.port;
    const make=(value:string, allowedOrigin=origin)=>{
      const socket=connect(url,{transports:['websocket'],auth:{token:value},extraHeaders:{Origin:allowedOrigin},reconnection:false,forceNew:true,autoConnect:false});
      sockets.push(socket);return socket;
    };
    const rejected=make('bad');
    const bad=new Promise<Error>(resolve=>rejected.once('connect_error',resolve));rejected.connect();
    assert.match((await bad).message,/Unauthorized/);
    const foreign=make(byUser(a),'https://example.invalid');
    const denied=new Promise<Error>(resolve=>foreign.once('connect_error',resolve));foreign.connect();await denied;
    const join=async(id:string)=>{
      const socket=make(byUser(id));
      const ready=new Promise<void>((resolve,reject)=>{socket.once('system:ready',()=>resolve());socket.once('connect_error',reject);});
      socket.connect();await ready;return socket;
    };
    const [alice,bob,charlie]=await Promise.all([join(a),join(b),join(c)]);
    const notices=[0,0,0];
    [alice,bob,charlie].forEach((socket,i)=>socket.on('chat:changed',()=>{notices[i]++;}));
    const invalid=await alice.timeout(2000).emitWithAck('message:send',{chatId,requestId,body:'',sender_id:b});
    assert.equal(invalid.ok,false);assert.equal(writes,0);
    const unauthorized=await charlie.timeout(2000).emitWithAck('message:send',{chatId,requestId,body:'not mine'});
    assert.equal(unauthorized.ok,false);assert.equal(writes,0);
    let acknowledged=false;
    const sending=alice.timeout(4000).emitWithAck('message:send',{chatId,requestId,body:'hello'}).then(ack=>{acknowledged=true;return ack;});
    for(let i=0;i<100&&writes===0;i++) await delay(10);
    assert.equal(writes,1);assert.equal(acknowledged,false);assert.deepEqual(notices,[0,0,0]);
    release();
    assert.deepEqual(await sending,{ok:true,id:messageId});
    for(let i=0;i<100&&notices[1]===0;i++) await delay(10);
    assert.deepEqual(notices,[1,1,0]);
  } finally {
    release();sockets.forEach(socket=>socket.disconnect());
    await new Promise<void>(resolve=>io.close(()=>resolve()));
  }
});

test('activity validation rejects spoofed identities and oversized receipt batches',()=>{
  assert.equal(typingInput.safeParse({chatId,active:true,peerId:b}).success,false);
  assert.equal(receiptInput.safeParse({chatId,messageIds:[messageId],read:true,sender_id:a}).success,false);
  assert.equal(receiptInput.safeParse({chatId,messageIds:Array(51).fill(messageId),read:false}).success,false);
});

test('presence is member-scoped and multi-tab aware, typing expires, and receipts notify only members', {timeout:20000},async()=>{
  const server=createServer();
  const tokens=new Map([a,b,c].map(id=>[token(id),id]));
  const byUser=(id:string)=>Array.from(tokens.entries()).find(([,user])=>user===id)![0];
  const peer=async(t:string,id:string)=>{
    const user=tokens.get(t);
    if(id!==chatId || (user!==a&&user!==b))throw new Error('Not a member');
    return user===a?b:a;
  };
  const activity:ChatActivity={peer,receipt:async(t,input)=>{
    const other=await peer(t,input.chatId);
    return {peer_id:other,changed_ids:tokens.get(t)===b?input.messageIds:[]};
  }};
  const io=attachSockets(server,origin,async t=>tokens.has(t)?{id:tokens.get(t)!}:null,async()=>{throw new Error('not used');},activity);
  const sockets:Socket[]=[];
  try {
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const join=async(id:string)=>{
      const socket=connect('http://127.0.0.1:'+address.port,{transports:['websocket'],auth:{token:byUser(id)},extraHeaders:{Origin:origin},reconnection:false,forceNew:true,autoConnect:false});
      sockets.push(socket);
      const ready=new Promise<void>((resolve,reject)=>{socket.once('system:ready',()=>resolve());socket.once('connect_error',reject);});
      socket.connect();await ready;return socket;
    };
    const alice=await join(a);const charlie=await join(c);
    const outsider:string[]=[];
    for(const event of ['presence:changed','typing:changed','receipts:changed'])charlie.on(event,()=>outsider.push(event));
    assert.equal((await charlie.timeout(2000).emitWithAck('chat:watch',{chatId})).ok,false);
    assert.deepEqual(await alice.timeout(2000).emitWithAck('chat:watch',{chatId}),{ok:true,peerId:b,online:false,typing:false});
    const presence:boolean[]=[];
    alice.on('presence:changed',(event:{userId:string;online:boolean})=>{assert.equal(event.userId,b);presence.push(event.online);});
    const bob=await join(b);const bobTab=await join(b);
    for(let i=0;i<100&&!presence.length;i++)await delay(10);
    assert.deepEqual(presence,[true]);
    bobTab.disconnect();await delay(150);assert.deepEqual(presence,[true]);
    assert.equal((await bob.timeout(2000).emitWithAck('chat:watch',{chatId})).ok,true);
    const typing:boolean[]=[];
    alice.on('typing:changed',(event:{chatId:string;userId:string;active:boolean})=>{assert.equal(event.chatId,chatId);assert.equal(event.userId,b);typing.push(event.active);});
    charlie.emit('typing:set',{chatId,active:true});
    bob.emit('typing:set',{chatId,active:true});
    for(let i=0;i<100&&!typing.length;i++)await delay(10);
    assert.deepEqual(typing,[true]);
    for(let i=0;i<100&&typing.length<2;i++)await delay(50);
    assert.deepEqual(typing,[true,false]);
    const receipts:string[][]=[];
    alice.on('receipts:changed',(event:{chatId:string;messageIds:string[]})=>{assert.equal(event.chatId,chatId);receipts.push(event.messageIds);});
    assert.equal((await charlie.timeout(2000).emitWithAck('messages:receipt',{chatId,messageIds:[messageId],read:true})).ok,false);
    assert.equal((await bob.timeout(2000).emitWithAck('messages:receipt',{chatId,messageIds:[messageId],read:true})).ok,true);
    for(let i=0;i<100&&!receipts.length;i++)await delay(10);
    assert.deepEqual(receipts,[[messageId]]);
    bob.disconnect();
    for(let i=0;i<100&&presence.length<2;i++)await delay(10);
    assert.deepEqual(presence,[true,false]);assert.deepEqual(outsider,[]);
  }finally{
    sockets.forEach(socket=>socket.disconnect());
    await new Promise<void>(resolve=>io.close(()=>resolve()));
  }
});

test('group creation, send and receipt fanout are membership scoped; rate rejection prevents persistence', {timeout:15000},async()=>{
  const server=createServer();
  const d='00000000-0000-4000-8000-000000000007';
  const tokens=new Map([a,b,c,d].map(id=>[token(id),id]));
  const byUser=(id:string)=>Array.from(tokens.entries()).find(([,user])=>user===id)![0];
  const memberIds=[a,b,c];
  const member=(t:string,id:string)=>{const user=tokens.get(t);if(id!==chatId||!user||!memberIds.includes(user))throw new Error('Not a member');return user;};
  let writes=0;let rateDenied=false;let rateUnavailable=false;
  const group:GroupActivity={
    create:async(t,input)=>{assert.equal(tokens.get(t),a);assert.deepEqual(input.invitees,[b,c]);return {group_id:chatId,member_ids:memberIds};},
    send:async(t,input)=>{const user=member(t,input.chatId);writes++;return {member_ids:memberIds,message:{id:messageId,group_id:chatId,sender_id:user,client_id:input.requestId,body:input.body,created_at:new Date().toISOString()}};},
    receipt:async(t,input)=>{member(t,input.chatId);return {member_ids:memberIds,changed_ids:input.messageIds};}
  };
  const activity:ChatActivity={peer:async()=>{throw new Error('not used');},receipt:async()=>{throw new Error('not used');}};
  const io=attachSockets(server,origin,async t=>tokens.has(t)?{id:tokens.get(t)!}:null,async()=>{throw new Error('not used');},activity,group,async()=>{
    if(rateUnavailable)throw new Error('unavailable');
    return {allowed:!rateDenied,retryAfterSeconds:30};
  });
  const sockets:Socket[]=[];
  try{
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const join=async(id:string)=>{
      const socket=connect('http://127.0.0.1:'+address.port,{transports:['websocket'],auth:{token:byUser(id)},extraHeaders:{Origin:origin},reconnection:false,forceNew:true,autoConnect:false});
      sockets.push(socket);const ready=new Promise<void>((resolve,reject)=>{socket.once('system:ready',()=>resolve());socket.once('connect_error',reject);});socket.connect();await ready;return socket;
    };
    const [alice,bob,charlie,outsider]=await Promise.all([join(a),join(b),join(c),join(d)]);
    const changed=[0,0,0,0],incoming=[0,0,0,0],receipts=[0,0,0,0];
    [alice,bob,charlie,outsider].forEach((socket,i)=>{
      socket.on('chat:changed',()=>changed[i]++);
      socket.on('message:incoming',(event:{kind:string;chatId:string})=>{assert.equal(event.kind,'group');assert.equal(event.chatId,chatId);incoming[i]++;});
      socket.on('receipts:changed',()=>receipts[i]++);
    });
    assert.deepEqual(await alice.timeout(2000).emitWithAck('group:create',{name:'Team',invitees:[b,c]}),{ok:true,id:chatId});
    for(let i=0;i<100&&changed[2]===0;i++)await delay(10);
    assert.deepEqual(changed,[1,1,1,0]);
    const payload={kind:'group',chatId,requestId,body:'group hello'};
    rateDenied=true;
    const blocked=await alice.timeout(2000).emitWithAck('message:send',payload);assert.equal(blocked.ok,false);assert.equal(blocked.retryAfterSeconds,30);assert.equal(writes,0);
    rateDenied=false;rateUnavailable=true;
    assert.equal((await alice.timeout(2000).emitWithAck('message:send',payload)).ok,false);assert.equal(writes,0);
    rateUnavailable=false;
    assert.equal((await outsider.timeout(2000).emitWithAck('message:send',payload)).ok,false);
    assert.equal(writes,0);
    assert.deepEqual(await alice.timeout(2000).emitWithAck('message:send',payload),{ok:true,id:messageId});
    for(let i=0;i<100&&incoming[2]===0;i++)await delay(10);
    assert.equal(writes,1);assert.deepEqual(changed,[2,2,2,0]);assert.deepEqual(incoming,[0,1,1,0]);
    assert.equal((await outsider.timeout(2000).emitWithAck('messages:receipt',{kind:'group',chatId,messageIds:[messageId],read:true})).ok,false);
    assert.equal((await bob.timeout(2000).emitWithAck('messages:receipt',{kind:'group',chatId,messageIds:[messageId],read:true})).ok,true);
    for(let i=0;i<100&&receipts[2]===0;i++)await delay(10);
    assert.deepEqual(receipts,[1,1,1,0]);
  }finally{sockets.forEach(socket=>socket.disconnect());await new Promise<void>(resolve=>io.close(()=>resolve()));}
});
