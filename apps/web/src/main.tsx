import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { createClient, type Session } from '@supabase/supabase-js';
import { io } from 'socket.io-client';
import './style.css';
import './auth.css';
const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const supabase = url && key ? createClient(url, key) : null;
const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';
function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [signup, setSignup] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [verified, setVerified] = useState(false);
  useEffect(() => {
    if (!supabase) { setLoading(false); return; }
    const {data:{subscription}} = supabase.auth.onAuthStateChange((_event, value) => { setSession(value); setLoading(false); });
    return () => subscription.unsubscribe();
  }, []);
  const id = session?.user.id;
  const token = session?.access_token;
  useEffect(() => {
    setName('');
    if (!id || !supabase) return;
    let active = true;
    void supabase.from('profiles').select('display_name').eq('id', id).maybeSingle().then(({data,error}) => {
      if (active) { if (error) setNotice(error.message); else setName(data?.display_name ?? ''); }
    });
    return () => { active = false; };
  }, [id]);
  useEffect(() => {
    setConnected(false); setVerified(false);
    if (!token) return;
    const abort = new AbortController();
    void fetch(apiUrl + '/api/me', {headers:{Authorization:'Bearer ' + token},signal:abort.signal}).then(r => setVerified(r.ok)).catch(() => {});
    const socket = io(apiUrl, {transports:['websocket'],auth:{token}});
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    return () => { abort.abort(); socket.disconnect(); };
  }, [token]);
  async function authenticate(e: React.FormEvent) {
    e.preventDefault(); if (!supabase || busy) return;
    setBusy(true); setNotice('');
    try {
      const {error} = signup ? await supabase.auth.signUp({email,password,options:{emailRedirectTo:window.location.origin}}) : await supabase.auth.signInWithPassword({email,password});
      setNotice(error ? error.message : signup ? 'Check your email to confirm your account.' : '');
      if (!error) setPassword('');
    } catch { setNotice('Authentication unavailable. Try again.'); } finally { setBusy(false); }
  }
  async function save(e: React.FormEvent) {
    e.preventDefault(); if (!supabase || !id || busy) return;
    setBusy(true);
    try {
      const {error} = await supabase.from('profiles').upsert({id,display_name:name.trim()});
      setNotice(error ? error.message : 'Profile saved.');
    } catch { setNotice('Unable to save profile.'); } finally { setBusy(false); }
  }
  return <main><div className="panel"><div className="eyebrow">CLOUD-FIRST · PORTFOLIO PROJECT</div><h1>Real-Time Chat</h1>
    {!supabase ? <p>Missing public Supabase configuration.</p> : loading ? <p>Loading session…</p> : session ? <>
      <p>Signed in as {session.user.email}</p>
      <form onSubmit={save}><label>Display name<input required maxLength={80} value={name} onChange={e=>setName(e.target.value)} /></label><button disabled={busy}>Save profile</button></form>
      <div className="status"><span className={connected?'dot active':'dot'}/>{connected?'Live WebSocket connected':'Connecting to the chat API…'}</div>
      <p>{verified?'Backend identity verified':'Backend identity not yet verified'}</p>
      <button onClick={async()=>{const {error}=await supabase.auth.signOut();setNotice(error?.message ?? '');}}>Sign out</button>
    </> : <><form onSubmit={authenticate}><label>Email<input type="email" autoComplete="email" required value={email} onChange={e=>setEmail(e.target.value)}/></label><label>Password<input type="password" autoComplete={signup?'new-password':'current-password'} minLength={8} required value={password} onChange={e=>setPassword(e.target.value)}/></label><button disabled={busy}>{signup?'Create account':'Sign in'}</button></form><button className="secondary" onClick={()=>{setSignup(!signup);setNotice('');}}>{signup?'Already registered? Sign in':'Create an account'}</button></>}
    {notice && <p role="status">{notice}</p>}</div></main>;
}
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
