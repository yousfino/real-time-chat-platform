import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { createApp } from './app.js';

const port = Number(process.env.PORT || 3000);
const frontendOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:5173';
const server = createServer(createApp(frontendOrigin));
const io = new Server(server, { cors: { origin: frontendOrigin } });

// Only expose a connectivity check for now; authenticated chat events come in Sprint 2.
io.on('connection', (socket) => {
  socket.emit('system:ready', { connected: true });
});

server.listen(port, '0.0.0.0', () => {
  console.info(`Chat API listening on port ${port}`);
});

function shutdown() {
  io.close(() => server.close(() => process.exit(0)));
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
