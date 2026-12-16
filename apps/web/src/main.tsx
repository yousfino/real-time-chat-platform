import React from 'react';
import ReactDOM from 'react-dom/client';
import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import './style.css';

function App() {
  const [connected, setConnected] = useState(false);
  const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:3000';
  useEffect(() => {
    const socket = io(apiUrl, { transports: ['websocket'], reconnection: true });
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    return () => { socket.disconnect(); };
  }, [apiUrl]);
  return <main><div className="panel"><div className="eyebrow">CLOUD-FIRST · PORTFOLIO PROJECT</div><h1>Real-Time Chat</h1><p>Foundation deployed. Authentication, conversations and message delivery are coming in upcoming sprints.</p><div className="status"><span className={connected ? 'dot active' : 'dot'} />{connected ? 'Live WebSocket connected' : 'Connecting to the chat API…'}</div><div className="meta">React · TypeScript · Socket.IO · Node.js</div></div></main>;
}

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
