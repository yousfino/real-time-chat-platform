import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient, Session } from '@supabase/supabase-js';
import { io, type Socket } from 'socket.io-client';
import { queueReceipt, syncInbox } from './activity';
import { GroupConversation,type GroupInfo } from './group-chat';

type Peer = {id: string; display_name: string};
type ConversationInfo = {id:string;kind:'direct';peer_id:string;display_name:string;unread_count:number;member_count:number};
type ChatSummary=ConversationInfo|GroupInfo;
const chatKey=(chat:ChatSummary)=>chat.kind+':'+chat.id;
type Message = {id: string; sender_id: string; body: string; created_at: string; delivered_at:string|null; read_at:string|null};
const messageColumns='id,sender_id,body,created_at,delivered_at,read_at';
const pageSize = 50;
const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';

function mergeMessages(first: Message[], second: Message[]) {
  const rows=new Map(first.map(m=>[m.id,m]));
  for(const row of second) {
    const previous=rows.get(row.id);
    rows.set(row.id,{...row,delivered_at:row.delivered_at??previous?.delivered_at??null,read_at:row.read_at??previous?.read_at??null});
  }
  return Array.from(rows.values()).sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id));
}
function Conversation({client, chat, userId, socket, connected, revision}: {
  client: SupabaseClient; chat: ConversationInfo; userId: string;
  socket: Socket | null; connected: boolean; revision: number;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const [peerOnline,setPeerOnline]=useState<boolean|null>(null);
  const [peerTyping,setPeerTyping]=useState(false);
  const [focused,setFocused]=useState(()=>document.visibilityState==='visible'&&document.hasFocus());
  const typingSent=useRef(0);
  const typingIdle=useRef<ReturnType<typeof setTimeout>>();
  const receiptPending=useRef(new Set<string>());
  const initial = useRef(true);
  const pending = useRef<{body: string; id: string} | null>(null);
  const tail = useRef<HTMLDivElement>(null);
  const shouldScroll = useRef(true);
  const history = useCallback(async (before?: Message) => {
    let query = client.from('messages').select(messageColumns).eq('conversation_id', chat.id)
      .order('created_at',{ascending:false}).order('id',{ascending:false}).limit(pageSize);
    if (before) query = query.or('created_at.lt.' + before.created_at + ',and(created_at.eq.' + before.created_at + ',id.lt.' + before.id + ')');
    const {data,error} = await query;
    if (error) throw error;
    return (data ?? []) as Message[];
  }, [client, chat.id]);
  // Listen only while this conversation is mounted. The watch itself is
  // authorized by the server against the current user's database membership.
  useEffect(()=>{
    setPeerOnline(null);setPeerTyping(false);
    if(!socket||!connected)return;
    let active=true;
    let peerTimer:ReturnType<typeof setTimeout>|undefined;
    let retryTimer:ReturnType<typeof setTimeout>|undefined;
    function typing(value:boolean) {
      clearTimeout(peerTimer);setPeerTyping(value);
      if(value)peerTimer=setTimeout(()=>setPeerTyping(false),5000);
    }
    const presence=(event:{userId:string;online:boolean})=>{
      if(event.userId===chat.peer_id){
        setPeerOnline(event.online);if(!event.online)typing(false);
      }
    };
    const onTyping=(event:{chatId:string;userId:string;active:boolean})=>{
      if(event.chatId===chat.id&&event.userId===chat.peer_id)typing(event.active);
    };
    const receipts=(event:{kind?:string;chatId:string;messageIds:string[]})=>{
      if(event.kind==='group'||event.chatId!==chat.id||!event.messageIds.length)return;
      void client.from('messages').select(messageColumns).eq('conversation_id',chat.id).in('id',event.messageIds)
        .then(({data,error})=>{
          if(active&&!error&&data) setMessages(previous=>{
            const loaded=new Set(previous.map(m=>m.id));
            return mergeMessages(previous,(data as Message[]).filter(m=>loaded.has(m.id)));
          });
        });
    };
    socket.on('presence:changed',presence);socket.on('typing:changed',onTyping);socket.on('receipts:changed',receipts);
    const watch=(attempt:number)=>{
      if(!active||!socket.connected)return;
      socket.timeout(12000).emit('chat:watch',{chatId:chat.id},(err:Error|null,ack?:{ok:boolean;retry?:boolean;peerId?:string;online?:boolean;typing?:boolean})=>{
        if(!active)return;
        if(!err&&ack?.ok&&ack.peerId===chat.peer_id) {
          setPeerOnline(Boolean(ack.online));typing(Boolean(ack.typing));
        } else if(attempt<3&&(err||ack?.retry))retryTimer=setTimeout(()=>watch(attempt+1),350);
      });
    };
    watch(0);
    return ()=>{
      active=false;clearTimeout(peerTimer);clearTimeout(retryTimer);clearTimeout(typingIdle.current);typingSent.current=0;
      if(socket.connected) {
        socket.emit('typing:set',{chatId:chat.id,active:false});
        socket.emit('chat:watch',{chatId:null},()=>{});
      }
      socket.off('presence:changed',presence);socket.off('typing:changed',onTyping);socket.off('receipts:changed',receipts);
    };
  },[socket,connected,chat.id,chat.peer_id,client]);
  useEffect(()=>{
    const update=()=>setFocused(document.visibilityState==='visible'&&document.hasFocus());
    document.addEventListener('visibilitychange',update);window.addEventListener('focus',update);window.addEventListener('blur',update);
    return ()=>{document.removeEventListener('visibilitychange',update);window.removeEventListener('focus',update);window.removeEventListener('blur',update);};
  },[]);
  useEffect(()=>{
    if(!focused||!socket||!connected)return;
    const ids=messages.filter(m=>m.sender_id!==userId&&!m.read_at&&!receiptPending.current.has(m.id)).map(m=>m.id);
    if(!ids.length)return;
    const pending=receiptPending.current;
    ids.forEach(id=>pending.add(id));
    void (async()=>{
      try {
        for(let offset=0;offset<ids.length;offset+=50) {
          if(!socket.connected||document.visibilityState!=='visible'||!document.hasFocus())break;
          const batch=ids.slice(offset,offset+50);
          if(!await queueReceipt(socket,{chatId:chat.id,messageIds:batch,read:true}))break;
          const {data,error}=await client.from('messages').select(messageColumns).eq('conversation_id',chat.id).in('id',batch);
          if(!error&&data)setMessages(previous=>mergeMessages(previous,data as Message[]));
        }
      } finally {ids.forEach(id=>pending.delete(id));}
    })().catch(()=>{});
  },[messages,focused,socket,connected,chat.id,userId,client,revision]);
  useEffect(() => {
    let current = true;
    void history().then(rows => {
      if (!current) return;
      if (initial.current) { setMore(rows.length === pageSize); initial.current = false; }
      shouldScroll.current = true;
      setMessages(previous => mergeMessages(previous, rows));
      setLoading(false);
    }).catch(() => { if (current) { setNotice('Unable to load messages. Refresh to retry.'); setLoading(false); } });
    return () => {current = false;};
  }, [history, revision]);
  useEffect(() => {
    if (shouldScroll.current) { tail.current?.scrollIntoView({block:'nearest'}); shouldScroll.current = false; }
  }, [messages]);
  async function older() {
    if (!messages.length || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const rows = await history(messages[0]);
      setMore(rows.length === pageSize);
      shouldScroll.current = false;
      setMessages(previous => mergeMessages(previous, rows));
    } catch { setNotice('Unable to load older messages.'); }
    finally { setLoadingOlder(false); }
  }
  function stopTyping(){
    clearTimeout(typingIdle.current);typingSent.current=0;
    if(socket?.connected)socket.emit('typing:set',{chatId:chat.id,active:false});
  }
  function changeDraft(value:string){
    setDraft(value);
    if(!socket?.connected)return;
    if(!value.trim()){stopTyping();return;}
    if(Date.now()-typingSent.current>=900) {
      socket.emit('typing:set',{chatId:chat.id,active:true});typingSent.current=Date.now();
    }
    clearTimeout(typingIdle.current);typingIdle.current=setTimeout(stopTyping,1500);
  }
  function send(e: FormEvent) {
    e.preventDefault();
    const body = draft.trim();
    if (!socket || !connected || !body || sending) return;
    if (!pending.current || pending.current.body !== body) pending.current = {body, id: crypto.randomUUID()};
    const requestId = pending.current.id;
    stopTyping();setSending(true); setNotice('');
    socket.timeout(25000).emit('message:send', {chatId:chat.id,requestId,body}, (err: Error | null, ack?: {ok:boolean; error?:string}) => {
      setSending(false);
      if (err || !ack?.ok) { setNotice(ack?.error ?? 'No acknowledgement. Retry to avoid duplicates.'); return; }
      pending.current = null; setDraft('');
      // The notification usually refreshes the history first. Also refresh
      // after acknowledgement in case the notification was missed.
      void history().then(rows => {shouldScroll.current = true; setMessages(previous => mergeMessages(previous, rows));})
        .catch(() => setNotice('Message saved. Refresh to load history.'));
    });
  }
  return <section className="conversation" aria-label={'Conversation with ' + chat.display_name}>
    <header className="conversation-header"><div className="avatar">{chat.display_name.slice(0,1).toUpperCase()}</div><div><h2>{chat.display_name}</h2><p className={peerOnline?'peer-online':''}>{!connected||peerOnline===null?'Status unavailable':peerOnline?'Online':'Offline'}</p></div></header>
    <div className="history" aria-label="Message history">
      {more && <button className="subtle" disabled={loadingOlder} onClick={()=>void older()}>{loadingOlder?'Loading…':'Load older messages'}</button>}
      {loading ? <p>Loading history…</p> : messages.length === 0 ? <p className="empty">Start the conversation with a message.</p> : messages.map(message=><div key={message.id} className={'message ' + (message.sender_id===userId?'mine':'theirs')}><div>{message.body}</div><div className="message-meta"><time dateTime={message.created_at}>{new Date(message.created_at).toLocaleString([], {dateStyle:'short',timeStyle:'short'})}</time>{message.sender_id===userId&&<span className={message.read_at?'receipt read':'receipt'}>{message.read_at?'✓✓ Read':message.delivered_at?'✓✓ Delivered':'✓ Sent'}</span>}</div></div>)}
      <div ref={tail}/>
    </div>
    <div className="typing-indicator" role="status">{peerTyping?chat.display_name+' is typing…':''}</div>
    <form className="composer" onSubmit={send}>
      <label><span className="sr-only">Message</span><input placeholder={connected?'Write a message…':'Waiting for connection…'} value={draft} onChange={e=>changeDraft(e.target.value)} maxLength={4000} disabled={sending} /></label>
      <button disabled={!connected || sending || !draft.trim()}>{sending?'Sending…':'Send'}</button>
    </form>
    {notice && <p className="chat-notice" role="status">{notice}</p>}
  </section>;
}
export function Chat({client, session}: {client: SupabaseClient;session:Session}) {
  const [socket,setSocket] = useState<Socket|null>(null);
  const [connected,setConnected] = useState(false);
  const [verified,setVerified] = useState(false);
  const [revision,setRevision] = useState(0);
  const [conversations,setConversations] = useState<ChatSummary[]>([]);
  const [listRevision,setListRevision]=useState(0);
  const [groupMode,setGroupMode]=useState(false);
  const [groupName,setGroupName]=useState('');
  const [invitees,setInvitees]=useState<Peer[]>([]);
  const [creating,setCreating]=useState(false);
  const [selected,setSelected] = useState<string|null>(null);
  const [search,setSearch] = useState('');
  const [results,setResults] = useState<Peer[]>([]);
  const [notice,setNotice] = useState('');
  const [searching,setSearching] = useState(false);
  const [opening,setOpening] = useState(false);
  const token=session.access_token;
  useEffect(() => {
    setConnected(false);setVerified(false);
    const abort = new AbortController();
    const next = io(apiUrl,{transports:['websocket'],auth:{token}});
    setSocket(next);
    next.on('connect', () => {
      setConnected(true);setRevision(x=>x+1);
      void syncInbox(client,next,session.user.id);
      void fetch(apiUrl+'/api/me',{headers:{Authorization:'Bearer '+token},signal:abort.signal}).then(r=>setVerified(r.ok)).catch(()=>{});
    });
    next.on('disconnect',()=>{setConnected(false);setVerified(false);});
    next.on('connect_error',()=>setConnected(false));
    next.on('chat:changed',()=>setRevision(x=>x+1));
    next.on('receipts:changed',()=>setListRevision(x=>x+1));
    next.on('message:incoming',(event:{kind?:'group';chatId:string;messageIds:string[]})=>{void queueReceipt(next,{kind:event.kind,chatId:event.chatId,messageIds:event.messageIds,read:false});});
    return () => {abort.abort();next.removeAllListeners();next.disconnect();};
  }, [token,client,session.user.id]);
  useEffect(()=>{
    let active = true;
    void client.rpc('list_chat_summaries').then(({data,error})=>{
      if (!active) return;
      if (error) setNotice('Unable to load conversations. Refresh to retry.');
      else setConversations((data ?? []) as ChatSummary[]);
    });
    return ()=>{active=false;};
  },[client,revision,listRevision]);
  async function discover(e: FormEvent) {
    e.preventDefault(); const query=search.trim();
    if(query.length<2 || searching) return;
    setSearching(true);setNotice('');
    try {
      const {data,error}=await client.rpc('find_chat_profiles',{query});
      if(error) throw error;
      setResults((data??[]) as Peer[]);
      if (!data?.length) setNotice('No matching users. Ask your contact to save a display name.');
    } catch {setNotice('Unable to search users.');}
    finally {setSearching(false);}
  }
  async function start(peer: Peer){
    if (opening) return;
    setOpening(true); setNotice('');
    try {
      const {data,error}=await client.rpc('start_direct_chat',{peer:peer.id});
      if(error || typeof data!=='string') throw error ?? new Error('Missing conversation');
      setConversations(previous=>previous.some(c=>c.kind==='direct'&&c.id===data)?previous:[{id:data,kind:'direct',peer_id:peer.id,display_name:peer.display_name,unread_count:0,member_count:2},...previous]);
      setSelected('direct:'+data);setResults([]);setSearch('');setRevision(x=>x+1);
    } catch {setNotice('Unable to open conversation. Both users need saved profiles.');}
    finally {setOpening(false);}
  }
  async function createGroup(){
    if(!socket?.connected||creating||!groupName.trim()||invitees.length<2)return;
    setCreating(true);setNotice('');
    try{
      const ack=await socket.timeout(25000).emitWithAck('group:create',{name:groupName.trim(),invitees:invitees.map(p=>p.id)}) as {ok:boolean;id?:string;error?:string};
      if(!ack.ok||!ack.id){setNotice(ack.error??'Unable to create group.');return;}
      const id=ack.id;
      setConversations(previous=>previous.some(c=>c.kind==='group'&&c.id===id)?previous:[{id,kind:'group',peer_id:null,display_name:groupName.trim(),unread_count:0,member_count:invitees.length+1},...previous]);
      setSelected('group:'+id);setGroupMode(false);setGroupName('');setInvitees([]);setSearch('');setResults([]);setRevision(x=>x+1);
    }catch{setNotice('No acknowledgement. Refresh your chats before creating another group.');}
    finally{setCreating(false);}
  }
  const chat=conversations.find(c=>chatKey(c)===selected);
  return <div className="chat-workspace">
    <div className="chat-toolbar"><div className="status"><span className={connected?'dot active':'dot'}/>{connected?'Live WebSocket connected':'Connecting to the chat API…'}</div><span>{verified?'Backend identity verified':'Identity verification pending'}</span><button className="subtle" onClick={()=>{setRevision(x=>x+1);if(socket?.connected)void syncInbox(client,socket,session.user.id);}}>Refresh</button></div>
    <div className="chat-columns">
      <aside className="chat-sidebar">
        <div className="sidebar-heading"><h2>Chats</h2><button className="subtle" disabled={creating} onClick={()=>{setGroupMode(!groupMode);setResults([]);setSearch('');setInvitees([]);setGroupName('');}}>{groupMode?'Cancel':'New group'}</button></div>
        {groupMode&&<div className="group-setup"><label>Group name<input value={groupName} onChange={e=>setGroupName(e.target.value)} maxLength={80} disabled={creating} placeholder="e.g. Project team"/></label><p>Choose 2–9 other members.</p>
          <div className="invitees">{invitees.map(peer=><button className="subtle" key={peer.id} disabled={creating} onClick={()=>setInvitees(old=>old.filter(p=>p.id!==peer.id))}>{peer.display_name} ×</button>)}</div>
        </div>}
        <form onSubmit={discover}><label>Find users<input placeholder="Search display name" minLength={2} maxLength={80} required value={search} onChange={e=>setSearch(e.target.value)}/></label><button disabled={searching}>{searching?'Searching…':'Search'}</button></form>
        {results.map(peer=><button key={peer.id} className="chat-item" disabled={groupMode?(creating||invitees.length>=9||invitees.some(p=>p.id===peer.id)):opening} onClick={()=>groupMode?setInvitees(old=>[...old,peer]):void start(peer)}>{groupMode?'+ ':''}{peer.display_name}</button>)}
        {groupMode&&<button className="create-group" disabled={!connected||creating||!groupName.trim()||invitees.length<2} onClick={()=>void createGroup()}>{creating?'Creating…':'Create group'}</button>}
        {notice&&<p role="status">{notice}</p>}
        <h3>Conversations</h3>
        {conversations.length===0&&<p>No conversations yet.</p>}
        {conversations.map(c=><button className={'chat-item '+(selected===chatKey(c)?'selected':'')} key={chatKey(c)} onClick={()=>setSelected(chatKey(c))}><span className={'avatar '+(c.kind==='group'?'group-avatar':'')}>{c.kind==='group'?'G':c.display_name.slice(0,1).toUpperCase()}</span><span className="chat-name">{c.display_name}{c.kind==='group'&&<small>{c.member_count} members</small>}</span>{c.unread_count>0&&<span className="unread-badge" aria-label={c.unread_count+' unread'}>{c.unread_count>99?'99+':c.unread_count}</span>}</button>)}
      </aside>
      {chat?chat.kind==='group'?<GroupConversation key={chatKey(chat)} client={client} chat={chat} userId={session.user.id} socket={socket} connected={connected} revision={revision}/>:<Conversation key={chatKey(chat)} client={client} chat={chat} userId={session.user.id} socket={socket} connected={connected} revision={revision}/>:<section className="conversation empty"><h2>Select a conversation</h2><p>Find a contact or create a group to start chatting.</p></section>}
    </div>
  </div>;
}
