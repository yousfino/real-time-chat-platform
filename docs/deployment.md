# Deploy using Render Blueprints

1. Merge the bootstrap PR once CI passes.
2. In Render Dashboard, choose **New → Blueprint**, select this repository and approve the `render.yaml` services. Verify **Free** for both services before confirming; do not select paid upgrades.
3. For `real-time-chat-api`, set `FRONTEND_ORIGIN` to the exact HTTPS URL of the static frontend, without trailing slash. Fill other requested environment variables from your own service dashboards; never send secrets in chat.
4. For `real-time-chat-web`, set `VITE_API_URL` to the API's HTTPS URL, without trailing slash. `VITE_` variables become visible in public browser bundles, so only use public values.
5. From Supabase Dashboard → Connect, use the **Session pooler** connection URI for `DATABASE_URL`, with TLS required and URL-encoded password. The direct database hostname is generally IPv6-only on the Free plan.
6. Deploy both services. If the frontend or backend URLs changed, update the corresponding environment variables and redeploy both.
7. Verify `https://YOUR-API.onrender.com/health` returns `{ "status": "ok", "service": "chat-api" }` and the frontend displays **Live WebSocket connected** after the API wakes up.
8. No tables, authentication, file upload or actual messaging exists yet. Redis and Supabase integration will be added in later PRs.

Note: Because a sleeping Render web service may take time to wake, the initial frontend can display *Connecting* until the WebSocket reconnects. Do not use artificial keep-alive polling merely to defeat free-tier restrictions.
