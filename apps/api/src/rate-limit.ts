import { z } from 'zod';
export type RateOperation='send'|'create-group';
export type RateLimit=(userId:string,operation:RateOperation)=>Promise<{allowed:boolean;retryAfterSeconds:number}>;
const limit={send:20,'create-group':5} as const;
const windowSeconds=60;
const script="local n=redis.call('INCR',KEYS[1]); if n==1 or redis.call('TTL',KEYS[1])<0 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return {n,redis.call('TTL',KEYS[1])}";
const responseSchema=z.object({result:z.tuple([z.number().int().positive(),z.number().int().nonnegative()])});

// A single atomic Redis operation per attempted action. Never send message content.
export function createRateLimiter(url:string,token:string,request:typeof fetch=fetch):RateLimit {
  return async(userId,operation)=>{
    if(!url||!token)throw new Error('Rate limiter not configured');
    const endpoint=new URL(url);
    if(endpoint.protocol!=='https:')throw new Error('Rate limiter requires HTTPS');
    const response=await request(endpoint,{
      method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(['EVAL',script,1,'real-time-chat:limit:'+operation+':'+userId,String(windowSeconds)]),
      signal:AbortSignal.timeout(3000)
    });
    if(!response.ok)throw new Error('Rate limiter unavailable');
    const [count,ttl]=responseSchema.parse(await response.json()).result;
    return {allowed:count<=limit[operation],retryAfterSeconds:Math.max(1,ttl)};
  };
}
