import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter } from './rate-limit.js';

test('Upstash REST limiter uses one atomic command and distinct user/operation keys',async()=>{
  const keys:string[]=[];
  const counts=new Map<string,number>();
  const request:typeof fetch=async(input,init)=>{
    assert.equal(String(input),'https://redis.example.invalid/');
    assert.equal((init?.headers as Record<string,string>).Authorization,'Bearer test-token');
    const command=JSON.parse(String(init?.body)) as [string,string,number,string,string];
    assert.equal(command[0],'EVAL');assert.match(command[1],/INCR/);assert.match(command[1],/EXPIRE/);
    assert.equal(command[2],1);assert.equal(command[4],'60');
    const key=command[3];keys.push(key);const count=(counts.get(key)??0)+1;counts.set(key,count);
    return new Response(JSON.stringify({result:[count,42]}),{status:200});
  };
  const limiter=createRateLimiter('https://redis.example.invalid','test-token',request);
  for(let i=0;i<20;i++)assert.equal((await limiter('alice','send')).allowed,true);
  assert.deepEqual(await limiter('alice','send'),{allowed:false,retryAfterSeconds:42});
  assert.equal((await limiter('bob','send')).allowed,true);
  for(let i=0;i<5;i++)assert.equal((await limiter('alice','create-group')).allowed,true);
  assert.equal((await limiter('alice','create-group')).allowed,false);
  assert.equal(new Set(keys).size,3);
});
test('missing, invalid or unavailable Redis configuration fails closed',async()=>{
  await assert.rejects(createRateLimiter('','')('alice','send'),/not configured/);
  await assert.rejects(createRateLimiter('http://redis.example.invalid','x')('alice','send'),/HTTPS/);
  await assert.rejects(createRateLimiter('https://redis.example.invalid','x',async()=>new Response('{}',{status:503}))('alice','send'),/unavailable/);
  await assert.rejects(createRateLimiter('https://redis.example.invalid','x',async()=>new Response('{"error":"ERR"}'))('alice','send'));
});
