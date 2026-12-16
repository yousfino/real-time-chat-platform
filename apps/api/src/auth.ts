export type Identity = { id: string };
export type VerifyToken = (token: string) => Promise<Identity | null>;
export function bearer(header: string | undefined): string | null {
  const match = /^Bearer ([^\s]+)$/i.exec(header ?? '');
  return match?.[1] ?? null;
}
export function createVerifier(url: string, key: string): VerifyToken {
  return async (token) => {
    if (!url || !key || !token) return null;
    const response = await fetch(new URL('/auth/v1/user', url), {
      headers: { apikey: key, Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(10000)
    });
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new Error('Identity provider unavailable');
    const user = await response.json() as { id?: unknown };
    return typeof user.id === 'string' ? { id: user.id } : null;
  };
}
