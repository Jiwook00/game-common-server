import type { Redis } from "ioredis";

declare module "ioredis" {
  interface Redis {
    incrementGameRateLimit(
      key: string,
      windowSeconds: number,
    ): Promise<[count: number, remainingMilliseconds: number]>;
  }
}

export function defineRateLimitCommand(redis: Redis): void {
  // 한 명령에서 증가와 만료를 처리해 연결이 끊겨도 만료 없는 키를 남기지 않는다.
  redis.defineCommand("incrementGameRateLimit", {
    numberOfKeys: 1,
    lua: `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1]) * 1000
end
return {count, ttl}
`,
  });
}
