# Private messaging milestone

## Cloud rollout

1. Verify GitHub Actions (Node checks and disposable PostgreSQL security tests).
2. In the existing Supabase SQL Editor, run the contents of [202612170003_private_messages.sql](../supabase/migrations/202612170003_private_messages.sql) once. Earlier profile migrations must already be applied. Do not run the CI bootstrap or fixture scripts on the hosted database.
3. Merge the feature PR and let both Render services redeploy. No new environment variables or Supabase service-role key are needed.
4. Open the hosted web client in a regular and a private browser window. Sign in with different accounts and save different display names.
5. Search for the other display name (at least two characters), open the result, and send a message. The receiver should see the conversation appear; open it and reply without refreshing.
6. Refresh both windows, sign out and in again, and confirm history persists. Reopening the same contact should reuse its conversation. Send an empty message and check the UI prevents it.
7. In Supabase Table Editor inspect direct_conversations and messages as project admin. Confirm there is one conversation and one row per delivered message. Optionally use a third account to verify it cannot see the conversation in its list.

## Design

- Both users must have profiles. Authenticated discovery returns matching display names and IDs only; profile RLS is unchanged.
- PostgreSQL stores messages; a unique (sender_id, client_id) constraint makes retrying the same request safe. A database RPC verifies membership and derives sender/recipient from the authenticated user.
- Direct table writes are denied to browser roles. Row-level security limits reads to conversation members. The API forwards the user's token, not a privileged service key.
- Socket.IO validates session identity, payload, origin and membership through the RPC. After the database commits, a user-room event tells only the two participants' connected clients to refetch. The acknowledgement confirms database persistence, not that the other user read the message.
- The browser loads the newest 50 messages with cursor pagination, refreshes on connect/notification, and offers a manual refresh. After missing many messages offline, reload the conversation and use history pagination.

## Scope and limitations

This MVP targets a single Render API instance; multi-instance fanout, durable event delivery, abuse throttling, group chat, presence, typing indicators, read receipts and end-to-end encryption are future work. Display-name searches are available to signed-in users (20 results); the list is limited to 100 conversations. Direct RPC sends persist but do not produce socket notifications; the UI sends over the authenticated socket. Free hosting may sleep or disconnect; reconnect and refresh use stored history. In-memory retry IDs are kept while the conversation remains mounted; refreshing a failed send loses that retry ID.

CI simulates the Supabase auth.uid() contract with temporary roles and UUIDs on PostgreSQL; it is not a test of the hosted Supabase gateway. Socket tests use a mocked persistence function. The cloud two-account check above is required before considering the milestone complete.
