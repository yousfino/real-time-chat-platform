# Real-Time Chat Platform

A cloud-first, open-source real-time messaging portfolio project. The first bootstrap establishes a React + TypeScript frontend, an Express + Socket.IO backend, Docker packaging, automated CI, and a Render Blueprint. **It is not a functional chat application yet.**

## Stack
- Frontend: React, Vite, TypeScript
- Backend: Node.js, Express, TypeScript, Socket.IO
- Planned cloud integrations: Supabase PostgreSQL/Auth/Storage, Upstash Redis, Sentry
- Deployment: Render Free (static website and Docker web service)
- CI: GitHub Actions; tests: Node built-in test runner

## Quick start

Requires Node.js 22 and npm.

```sh
npm install
npm run dev:api
# In a second terminal
npm run dev:web
```

The frontend runs at `http://localhost:5173`; the API at `http://localhost:3000/health`.

```sh
npm run check
```

## Deployment
See [deployment](docs/deployment.md), [architecture](docs/architecture.md), and the root `.env.example`. **Never commit real secrets.** A `render.yaml` blueprint is included. Supabase project ID: `xywggrgynedoklqxsiil` (public identifier).

## Planned milestones
1. Bootstrap + continuous integration + first public deployment.
2. Authentication, profiles, secure sessions and persistence.
3. Private conversations, authorization, durable messages and Socket.IO acknowledgements.
4. Group chats, read receipts, typing indicators and presence.
5. Attachments, quality/security hardening, monitoring and documentation.

## Security
CI permissions are read-only; use protected branches and PR reviews where available. All privileged service credentials belong in server-side environment variables; the frontend must never include a secret key, database URI or Redis token. Realtime actions will require authenticated user and conversation authorization before enabling message sends.
