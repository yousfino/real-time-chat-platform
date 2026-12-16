import express from 'express';
import cors from 'cors';
import { bearer, type VerifyToken } from './auth.js';
export function createApp(frontendOrigin: string, verify: VerifyToken = async () => null) {
  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: frontendOrigin }));
  app.use(express.json({ limit: '32kb' }));
  app.get('/health', (_req, res) => res.status(200).json({ status: 'ok', service: 'chat-api' }));
  app.get('/api/me', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = bearer(req.get('authorization'));
    if (!token) { res.sendStatus(401); return; }
    try {
      const user = await verify(token);
      if (!user) { res.sendStatus(401); return; }
      res.json(user);
    } catch { res.sendStatus(503); }
  });
  return app;
}
