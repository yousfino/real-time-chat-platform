import { useCallback,useEffect,useRef,useState,type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Socket } from 'socket.io-client';
import { queueReceipt } from './activity';

export type GroupInfo={id:string;kind:'group';peer_id:null;display_name:string;unread_count:number;member_count:number};
type Member={id:string;display_name:string};
type Receipt={recipient_id:string;delivered_at:string|null;read_at:string|null};
type Message={id:string;sender_id:string;body:string;created_at:string;group_message_receipts:Receipt[]};
const columns='id,sender_id,body,created_at,group_message_receipts(recipient_id,delivered_at,read_at)';
const pageSize=50;

function mergeMessages(previous:Message[],incoming:Message[]){
  const rows=new Map(previous.map(m=>[m.id,m]));
  for(const row of incoming){
    const receipts=new Map((rows.get(row.id)?.group_message_receipts??[]).map(r=>[r.recipient_id,r]));
    for(const receipt of row.group_message_receipts){
      const old=receipts.get(receipt.recipient_id);
      receipts.set(receipt.recipient_id,{...receipt,delivered_at:receipt.delivered_at??old?.delivered_at??null,read_at:receipt.read_at??old?.read_at??null});
    }
    rows.set(row.id,{...row,group_message_receipts:Array.from(receipts.values())});
  }
  return Array.from(rows.values()).sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id));
}
function receiptLabel(message:Message){
  const rows=message.group_message_receipts;
  if(!rows.length)return '✓ Sent';
  const delivered=rows.filter(r=>r.delivered_at!==null).length;
  const read=rows.filter(r=>r.read_at!==null).length;
  if(read===rows.length)return '✓✓ Read by all';
  if(delivered===0)return '✓ Sent';
  return '✓✓ Delivered '+delivered+'/'+rows.length+' · Read '+read+'/'+rows.length;
}

export function GroupConversation({client,chat,userId,socket,connected,revision}:{
  client:SupabaseClient;chat:GroupInfo;userId:string;socket:Socket|null;connected:boolean;revision:number
}){
  const [members,setMembers]=useState<Member[]>([]);
  const [messages,setMessages]=useState<Message[]>([]);
  const [loading,setLoading]=useState(true);
  const [more,setMore]=useState(false);
  const [olderBusy,setOlderBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [draft,setDraft]=useState('');
  const [sending,setSending]=useState(false);
  const [focused,setFocused]=useState(()=>document.visibilityState==='visible'&&document.hasFocus());
  const pending=useRef<{id:string;body:string}|null>(null);
  const receiptPending=useRef(new Set<string>());
  const initial=useRef(true);
  const tail=useRef<HTMLDivElement>(null);
  const scroll=useRef(true);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const history=useCallback(async(before?:Message)=>{
    let query=client.from('group_messages').select(columns).eq('group_id',chat.id)
      .order('created_at',{ascending:false}).order('id',{ascending:false}).limit(pageSize);
    if(before)query=query.or('created_at.lt.'+before.created_at+',and(created_at.eq.'+before.created_at+',id.lt.'+before.id+')');
    const {data,error}=await query;if(error)throw error;
    return (data??[]) as Message[];
  },[client,chat.id]);
  useEffect(()=>{
    let active=true;
    void client.rpc('get_chat_group_members',{group_ref:chat.id}).then(({data,error})=>{
      if(active&&!error)setMembers((data??[]) as Member[]);
    });
    return()=>{active=false;};
  },[client,chat.id,revision]);
  useEffect(()=>{
    let active=true;
    void history().then(rows=>{
      if(!active)return;
      if(initial.current){setMore(rows.length===pageSize);initial.current=false;}
      scroll.current=true;setMessages(previous=>mergeMessages(previous,rows));setLoading(false);
    }).catch(()=>{if(active){setNotice('Unable to load history. Refresh to retry.');setLoading(false);}});
    return()=>{active=false;};
  },[history,revision]);
  useEffect(()=>{if(scroll.current){tail.current?.scrollIntoView({block:'nearest'});scroll.current=false;}},[messages]);
  useEffect(()=>{
    if(!socket)return;
    let active=true;
    const receipts=(event:{kind?:string;chatId:string;messageIds:string[]})=>{
      if(event.kind!=='group'||event.chatId!==chat.id||!event.messageIds.length)return;
      void client.from('group_messages').select(columns).eq('group_id',chat.id).in('id',event.messageIds).then(({data,error})=>{
        if(active&&!error&&data)setMessages(previous=>{
          const ids=new Set(previous.map(m=>m.id));
          return mergeMessages(previous,(data as Message[]).filter(m=>ids.has(m.id)));
        });
      });
    };
    socket.on('receipts:changed',receipts);
    return()=>{active=false;socket.off('receipts:changed',receipts);};
  },[socket,client,chat.id]);
  useEffect(()=>{
    const update=()=>setFocused(document.visibilityState==='visible'&&document.hasFocus());
    document.addEventListener('visibilitychange',update);window.addEventListener('focus',update);window.addEventListener('blur',update);
    return()=>{document.removeEventListener('visibilitychange',update);window.removeEventListener('focus',update);window.removeEventListener('blur',update);};
  },[]);
  useEffect(()=>{
    if(!focused||!connected||!socket)return;
    const ids=messages.filter(m=>m.sender_id!==userId&&m.group_message_receipts.some(r=>r.recipient_id===userId&&!r.read_at)&&!receiptPending.current.has(m.id)).map(m=>m.id);
    if(!ids.length)return;
    const pendingIds=receiptPending.current;ids.forEach(id=>pendingIds.add(id));
    void(async()=>{
      try{
        for(let i=0;i<ids.length;i+=50){
          if(!mounted.current||!socket.connected||document.visibilityState!=='visible'||!document.hasFocus())break;
          const batch=ids.slice(i,i+50);
          if(!await queueReceipt(socket,{kind:'group',chatId:chat.id,messageIds:batch,read:true}))break;
          const {data,error}=await client.from('group_messages').select(columns).eq('group_id',chat.id).in('id',batch);
          if(mounted.current&&!error&&data)setMessages(previous=>mergeMessages(previous,data as Message[]));
        }
      }finally{ids.forEach(id=>pendingIds.delete(id));}
    })().catch(()=>{});
  },[messages,focused,connected,socket,chat.id,userId,client,revision]);
  async function older(){
    if(!messages.length||olderBusy)return;
    setOlderBusy(true);
    try{const rows=await history(messages[0]);setMore(rows.length===pageSize);scroll.current=false;setMessages(previous=>mergeMessages(previous,rows));}
    catch{setNotice('Unable to load older messages.');}finally{setOlderBusy(false);}
  }
  function send(e:FormEvent){
    e.preventDefault();const body=draft.trim();
    if(!socket?.connected||sending||!body)return;
    if(!pending.current||pending.current.body!==body)pending.current={body,id:crypto.randomUUID()};
    setSending(true);setNotice('');
    socket.timeout(25000).emit('message:send',{kind:'group',chatId:chat.id,requestId:pending.current.id,body},(err:Error|null,ack?:{ok:boolean;error?:string})=>{
      if(!mounted.current)return;
      setSending(false);
      if(err||!ack?.ok){setNotice(ack?.error??'No acknowledgement. Retry the same message.');return;}
      pending.current=null;setDraft('');
      void history().then(rows=>{if(mounted.current){scroll.current=true;setMessages(previous=>mergeMessages(previous,rows));}}).catch(()=>setNotice('Message saved. Refresh to load history.'));
    });
  }
  return <section className="conversation" aria-label={'Group '+chat.display_name}>
    <header className="conversation-header"><div className="avatar group-avatar">G</div><div><h2>{chat.display_name}</h2><p>{chat.member_count} members{members.length?' · '+members.map(m=>m.id===userId?'You':m.display_name).join(', '):''}</p></div></header>
    <div className="history" aria-label="Group message history">
      {more&&<button className="subtle" disabled={olderBusy} onClick={()=>void older()}>{olderBusy?'Loading…':'Load older messages'}</button>}
      {loading?<p>Loading history…</p>:messages.length===0?<p className="empty">Start the group conversation.</p>:messages.map(message=><div key={message.id} className={'message '+(message.sender_id===userId?'mine':'theirs')}>
        {message.sender_id!==userId&&<div className="message-author">{members.find(m=>m.id===message.sender_id)?.display_name??'Member'}</div>}
        <div>{message.body}</div><div className="message-meta"><time dateTime={message.created_at}>{new Date(message.created_at).toLocaleString([],{dateStyle:'short',timeStyle:'short'})}</time>
        {message.sender_id===userId&&<span className="receipt">{receiptLabel(message)}</span>}</div>
      </div>)}
      <div ref={tail}/>
    </div>
    <form className="composer" onSubmit={send}><label><span className="sr-only">Group message</span><input value={draft} onChange={e=>setDraft(e.target.value)} placeholder={connected?'Write a message…':'Waiting for connection…'} maxLength={4000} disabled={sending}/></label><button disabled={!connected||sending||!draft.trim()}>{sending?'Sending…':'Send'}</button></form>
    {notice&&<p className="chat-notice" role="status">{notice}</p>}
  </section>;
}
