# Group chats, unread counts and rate limiting

## Deploy
1. Wait for both CI jobs. Apply [202612170005_groups_unread_limits.sql](../supabase/migrations/202612170005_groups_unread_limits.sql) once in the existing Supabase SQL Editor. Do not run CI fixtures against hosted data.
2. Check that the existing Render API environment variables UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN contain the Upstash HTTPS REST endpoint and writable token. Keep these values backend-only. No new environment variables or paid service. Do not change the database or hosting plan.
3. Merge the PR and let both services redeploy. If sends say protection unavailable, check those two variables and the Upstash dashboard; a missing or unavailable limiter rejects the write rather than silently bypassing it.
4. Use the hosted web app with three test accounts and distinct saved display names (regular window, private window and separate browser/profile). Optionally use a fourth non-member.

## Acceptance checks
- Existing direct history, message sends, presence, typing and read receipts still work.
- In New group, enter a name, search and select two other members, and create. The group appears for all three without refresh.
- Send messages in all directions; sender names and independent per-recipient delivery/read counts update. The group appears again after reload/sign-out/in.
- Leave a recipient focused on a different conversation or screen. Send one direct and one group message; both show unread badges. Opening each in a focused window clears only that user's badge. Delivery alone does not clear unread.
- Sign out a member, send a group message, sign back in and verify delivery sync, then open the group to mark it read.
- Optionally verify an unrelated fourth account cannot see the group's name, history or members.
- For a short rate-limit test, send 21 messages quickly from one test account (within a fresh 60-second window). The first 20 valid attempts may proceed; subsequent attempts are rejected with a retry delay, without storing new messages. Wait for the delay and retry the draft. In Upstash, inspect the command/activity metrics without exposing the token. Do not run a load test on the free plan.

## Design / limitations
- Separate membership, group messages and per-recipient receipt tables preserve the old direct data and RPCs. RLS restricts group rows to members. Immutable group membership (3–10 including creator) for this release; a creator can make at most 50 groups. Joining, leaving, editing and deleting groups, group presence/typing and per-member detailed receipt UI are deferred. All members can see the group's receipt rows and the sender sees aggregate counts. Group create is not idempotent: refresh after an ambiguous acknowledgement before trying again.
- Both direct and group unread counts are derived from durable read receipts, not a mutable frontend counter. The list shows the newest 100 conversations; recent history and 50-row cursor pagination remain. Reconnection acknowledges up to 500 direct and 500 group pending deliveries per sync. Focused loaded history is read acknowledgement, not proof of human attention.
- Redis uses one atomic Lua increment/expiration per valid WebSocket send attempt (20 per user per 60s) or group creation (5 per user per 60s). Keys expire and contain user IDs, not message content. Retries count as attempts. Requests fail closed if Redis is unavailable. No paid infrastructure added; remain within existing free-tier quotas. See [Upstash REST API](https://upstash.com/docs/redis/features/restapi).
- The user-token database RPCs remain callable from the browser. A separate transactional PostgreSQL backstop caps new direct and group writes combined at 60 per user per UTC minute; duplicate requests do not consume new database quota. RPC calls bypass WebSocket notifications and the stricter Redis attempt limit; refresh/reconnect catches up. This is not a full abuse-prevention system or multi-instance event broker.
- Socket tests use mocked persistence and rate limiter; unit tests mock Upstash HTTP. Database CI uses disposable PostgreSQL with a simulated Supabase Auth identity. Production Redis credentials and real browser behavior require manual cloud acceptance testing.
