import express from 'express';
import cors from 'cors';

export function createApp(frontendOrigin: string) {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: frontendOrigin }));
  app.use(express.json({ limit: '32kb' }));
  app.get('/health', (_req, res) => res.status(200).json({ status: 'ok', service: 'chat-api' }));
  return app;
}
