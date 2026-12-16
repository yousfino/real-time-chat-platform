import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { createApp } from './app.js';
import { createVerifier } from './auth.js';
const port = Number(process.env.PORT || 3000);
const frontendOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:5173';
const verify = createVerifier(process.env.SUPABASE_URL || '', process.env.SUPABASE_PUBLISHABLE_KEY || '');
const server = createServer(createApp(frontendOrigin, verify));
const io = new Server(server, { cors: { origin: frontendOrigin }, allowRequest: (req, cb) => cb(null, req.headers.origin === frontendOrigin) });
io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth.token;
    const user = typeof token === 'string' ? await verify(token) : null;
    if (!user) return next(new Error('Unauthorized'));
    socket.data.userId = user.id;
    next();
  } catch { next(new Error('Identity provider unavailable')); }
});
io.on('connection', (socket) => {
  socket.emit('system:ready', { connected: true });
});
server.listen(port, '0.0.0.0', () => console.info('Chat API listening on port ' + port));
process.on('SIGTERM', () => io.close());
process.on('SIGINT', () => io.close());
