import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient, Session } from '@supabase/supabase-js';
import { io, type Socket } from 'socket.io-client';

type Peer = {id: string; display_name: string};
type ConversationInfo = {id: string; peer_id: string; display_name: string};
type Message = {id: string; sender_id: string; body: string; created_at: string};
const pageSize = 50;
const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';

function mergeMessages(first: Message[], second: Message[]) {
  return Array.from(new Map([...first, ...second].map(m => [m.id, m])).values()).sort((a,b) =>
    a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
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
  const initial = useRef(true);
  const pending = useRef<{body: string; id: string} | null>(null);
  const tail = useRef<HTMLDivElement>(null);
  const shouldScroll = useRef(true);
  const history = useCallback(async (before?: Message) => {
    let query = client.from('messages').select('id,sender_id,body,created_at').eq('conversation_id', chat.id)
      .order('created_at',{ascending:false}).order('id',{ascending:false}).limit(pageSize);
    if (before) query = query.or('created_at.lt.' + before.created_at + ',and(created_at.eq.' + before.created_at + ',id.lt.' + before.id + ')');
    const {data,error} = await query;
    if (error) throw error;
    return (data ?? []) as Message[];
  }, [client, chat.id]);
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
  function send(e: FormEvent) {
    e.preventDefault();
    const body = draft.trim();
    if (!socket || !connected || !body || sending) return;
    if (!pending.current || pending.current.body !== body) pending.current = {body, id: crypto.randomUUID()};
    const requestId = pending.current.id;
    setSending(true); setNotice('');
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
    <header className="conversation-header"><div className="avatar">{chat.display_name.slice(0,1).toUpperCase()}</div><div><h2>{chat.display_name}</h2><p>Private conversation</p></div></header>
    <div className="history" aria-label="Message history">
      {more && <button className="subtle" disabled={loadingOlder} onClick={()=>void older()}>{loadingOlder?'Loading…':'Load older messages'}</button>}
      {loading ? <p>Loading history…</p> : messages.length === 0 ? <p className="empty">Start the conversation with a message.</p> : messages.map(message=><div key={message.id} className={'message ' + (message.sender_id===userId?'mine':'theirs')}><div>{message.body}</div><time dateTime={message.created_at}>{new Date(message.created_at).toLocaleString([], {dateStyle:'short',timeStyle:'short'})}</time></div>)}
      <div ref={tail}/>
    </div>
    <form className="composer" onSubmit={send}>
      <label><span className="sr-only">Message</span><input placeholder={connected?'Write a message…':'Waiting for connection…'} value={draft} onChange={e=>setDraft(e.target.value)} maxLength={4000} disabled={sending} /></label>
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
  const [conversations,setConversations] = useState<ConversationInfo[]>([]);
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
      void fetch(apiUrl+'/api/me',{headers:{Authorization:'Bearer '+token},signal:abort.signal}).then(r=>setVerified(r.ok)).catch(()=>{});
    });
    next.on('disconnect',()=>{setConnected(false);setVerified(false);});
    next.on('connect_error',()=>setConnected(false));
    next.on('chat:changed',()=>setRevision(x=>x+1));
    return () => {abort.abort();next.removeAllListeners();next.disconnect();};
  }, [token]);
  useEffect(()=>{
    let active = true;
    void client.rpc('list_direct_chats').then(({data,error})=>{
      if (!active) return;
      if (error) setNotice('Unable to load conversations. Refresh to retry.');
      else setConversations((data ?? []) as ConversationInfo[]);
    });
    return ()=>{active=false;};
  },[client,revision]);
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
      setConversations(previous=>[{id:data,peer_id:peer.id,display_name:peer.display_name},...previous.filter(c=>c.id!==data)]);
      setSelected(data);setResults([]);setSearch('');setRevision(x=>x+1);
    } catch {setNotice('Unable to open conversation. Both users need saved profiles.');}
    finally {setOpening(false);}
  }
  const chat=conversations.find(c=>c.id===selected);
  return <div className="chat-workspace">
    <div className="chat-toolbar"><div className="status"><span className={connected?'dot active':'dot'}/>{connected?'Live WebSocket connected':'Connecting to the chat API…'}</div><span>{verified?'Backend identity verified':'Identity verification pending'}</span><button className="subtle" onClick={()=>setRevision(x=>x+1)}>Refresh</button></div>
    <div className="chat-columns">
      <aside className="chat-sidebar">
        <h2>Chats</h2>
        <form onSubmit={discover}><label>Find users<input placeholder="Search display name" minLength={2} maxLength={80} required value={search} onChange={e=>setSearch(e.target.value)}/></label><button disabled={searching}>{searching?'Searching…':'Search'}</button></form>
        {results.map(peer=><button key={peer.id} className="chat-item" disabled={opening} onClick={()=>void start(peer)}>{peer.display_name}</button>)}
        {notice&&<p role="status">{notice}</p>}
        <h3>Conversations</h3>
        {conversations.length===0&&<p>No conversations yet.</p>}
        {conversations.map(c=><button className={'chat-item '+(selected===c.id?'selected':'')} key={c.id} onClick={()=>setSelected(c.id)}><span className="avatar">{c.display_name.slice(0,1).toUpperCase()}</span><span>{c.display_name}</span></button>)}
      </aside>
      {chat?<Conversation key={chat.id} client={client} chat={chat} userId={session.user.id} socket={socket} connected={connected} revision={revision}/>:<section className="conversation empty"><h2>Select a conversation</h2><p>Find a contact using their display name to start a private chat.</p></section>}
    </div>
  </div>;
}
