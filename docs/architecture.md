# Architecture (bootstrap)

```mermaid
flowchart LR
  Browser[React + Socket.IO client] -->|HTTPS + WSS| API[Node/Express/Socket.IO on Render]
  API --> Database[(Supabase PostgreSQL)]
  API --> Cache[(Upstash Redis)]
  Browser -->|Supabase Auth, future sprint| Auth[Supabase Auth]
  API --> Logs[Sentry, future sprint]
```

## Engineering boundaries
- PostgreSQL is the source of truth for users, conversations, memberships and messages.
- Socket.IO handles active, authenticated realtime sessions; no unauthenticated send-message events.
- Upstash is initially planned for TTL-backed presence and rate limiting, **not** the primary message store. Redis pub/sub scaling would require a TCP subscriber and the Socket.IO Redis adapter.
- Database credentials and Redis tokens are server-only. Only public Supabase publishable keys may reach the browser.
- First deploy uses `/health` and WebSocket connectivity only. No auth or message persistence is implemented yet.
- Future sprints will implement RLS, validated identity, membership authorization, pagination, delivery acknowledgements and observability.

## Free-tier constraints
Render free web services sleep during periods without inbound traffic. Clients need automatic reconnect and robust recovery of missed messages from Postgres once implemented. Free-tier quotas may change; check before deployment.
