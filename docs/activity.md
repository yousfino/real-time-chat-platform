# Presence, typing and durable receipts

## Cloud rollout

Wait for both CI jobs to pass, then run [202612170004_presence_receipts.sql](../supabase/migrations/202612170004_presence_receipts.sql) once in the Supabase SQL Editor. Merge the feature PR after applying the migration, then wait for both Render services to deploy. No new variables or service-role key. The earlier tables and messages are retained; old messages initially have unknown delivery/read times.

## Acceptance tests

1. Open the deployed site in a regular and private browser window with two test accounts. Open the same private conversation on both clients; each should show Online. Sign out of one account and verify Offline appears on the other. Signing back in should restore Online. If the same account is connected in two tabs, closing one should not mark it Offline.
2. Type without sending. The other window should show the typing indicator, then clear it after a pause or switching chats. Draft text is never transmitted.
3. Keep the recipient signed in but on another screen (or focus the sender window). Send a message: Sent means stored in PostgreSQL, Delivered means the recipient client acknowledged its ID, and Read means the recipient opened/loaded that incoming message in a focused, visible conversation.
4. With recipient offline, send another message. It should stay Sent until recipient reconnects, then change to Delivered. Open and focus the conversation to mark Read. Check both statuses change without a refresh. Allow Render's free-tier cold start to complete.
5. Refresh both pages and verify message history and receipt states persist. Inspect delivered_at and read_at in the existing messages table. Read must imply delivery; older messages are acknowledged when clients sync or load them.
6. Optional third account: verify it cannot subscribe to the private conversation or modify its receipts (CI checks the underlying authorization).

## Engineering notes

- Presence is derived from the number of authenticated sockets per user on one API instance. Only authorized conversation participants can watch each other's presence. Typing signals carry a chat ID and boolean only, are throttled, and expire after four seconds on the server (five-second client fallback). Disconnects clear typing state; a socket may watch one conversation.
- A user room emits incoming message IDs after commit. The recipient acknowledges the notification or pending IDs fetched through RLS during inbox sync. A focused conversation acknowledges read for its loaded inbound messages. Read indicates client acknowledgement, not proof of human attention.
- The database RPC derives the peer using auth.uid(), restricts updates to received messages in the conversation, bounds batches to 50, and never overwrites receipt timestamps. Direct table writes remain denied. Socket notifications are emitted only after successful persistence.
- Client receipt requests are serialized and retry transient failures. Reconnect/manual refresh catches up up to 500 pending message IDs per sync; open history marks loaded incoming messages read. Large histories can require further refreshes. Status for past messages reflects the first acknowledgement, not reconstructed historical delivery.
- The API remains single-instance on free Render. Presence is not a last-seen record, and free hosting/network disconnects can affect its latency. Direct RPC activity can persist without a socket notification, so reconnect/refresh remains the fallback. No multi-instance broker or durable event stream is included here.
- Node socket integration tests mock activity persistence. SQL tests run against isolated PostgreSQL with a simulated Supabase auth contract. The deployed two-account acceptance checks remain necessary.
