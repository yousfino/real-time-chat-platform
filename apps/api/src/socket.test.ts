import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { io as connect, type Socket } from 'socket.io-client';
import { attachSockets } from './socket.js';
import { messageInput, type PersistMessage } from './chat.js';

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
  const io=attachSockets(server,origin,async t=>tokens.has(t)?{id:tokens.get(t)!}:null,persist);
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
