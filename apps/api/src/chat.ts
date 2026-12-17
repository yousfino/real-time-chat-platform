import { z } from 'zod';
export const messageInput = z.object({
  chatId: z.string().uuid(),
  requestId: z.string().uuid(),
  body: z.string().trim().min(1).max(4000)
}).strict();
export type MessageInput = z.infer<typeof messageInput>;
const saved = z.object({
  peer_id: z.string().uuid(),
  message: z.object({
    id: z.string().uuid(), conversation_id: z.string().uuid(),
    sender_id: z.string().uuid(), client_id: z.string().uuid(),
    body: z.string(), created_at: z.string()
  })
});
export type SavedMessage = z.infer<typeof saved>;
export type PersistMessage = (token: string, input: MessageInput) => Promise<SavedMessage>;
export function createPersistence(url: string, key: string): PersistMessage {
  return async (token, input) => {
    if (!url || !key) throw new Error('Missing database configuration');
    const response = await fetch(new URL('/rest/v1/rpc/send_direct_message', url), {
      method: 'POST',
      headers: { apikey: key, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({chat_id: input.chatId, request_id: input.requestId, message_body: input.body}),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? 'Not authorized' : 'Unable to persist message');
    return saved.parse(await response.json());
  };
}
export function userRoom(id: string) { return 'user:' + id; }
