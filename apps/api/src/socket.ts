import { Server } from 'socket.io';
import type { Server as HttpServer } from 'node:http';
import type { VerifyToken } from './auth.js';
import { messageInput, userRoom, type PersistMessage } from './chat.js';

export function attachSockets(server: HttpServer, origin: string, verify: VerifyToken, persist: PersistMessage) {
  const io = new Server(server, { maxHttpBufferSize: 32 * 1024, cors: { origin }, allowRequest: (req, cb) => cb(null, req.headers.origin === origin) });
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
    // Auth was verified above. Expired connections are closed; refreshed clients reconnect.
    let expiration: number;
    try { expiration = Number(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp) * 1000; }
    catch { expiration = NaN; }
    if (!Number.isFinite(expiration) || expiration <= Date.now()) { socket.disconnect(true); return; }
    const timer = setTimeout(() => socket.disconnect(true), Math.min(expiration - Date.now(), 2147483647));
    socket.once('disconnect', () => clearTimeout(timer));
    void socket.join(userRoom(userId));
    socket.emit('system:ready', { connected: true });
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
        const result = await persist(token, input.data);
        // Never trust a client-supplied sender or recipient. The RLS-protected
        // database function identifies the two members and commits before ack.
        if (result.message.sender_id !== userId || result.message.conversation_id !== input.data.chatId || result.message.client_id !== input.data.requestId) throw new Error('Unexpected database response');
        io.to(userRoom(userId)).to(userRoom(result.peer_id)).emit('chat:changed');
        ack({ok: true, id: result.message.id});
      } catch { ack({ok: false, error: 'Unable to send. Retry the same message.'}); }
      finally { inFlight = false; }
    });
  });
  return io;
}
