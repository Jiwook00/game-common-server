import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Response } from "express";
import type { Redis } from "ioredis";
import type { AppConfig } from "../config/config";
import { APP_CONFIG } from "../config/tokens";
import type { GameRequest } from "../games/game-key.guard";
import { REDIS } from "../redis/redis.module";

export const RateLimit = Reflector.createDecorator<string | undefined>();

// 한 명령 안에서 증가와 만료를 처리해 연결이 끊겨도 만료 없는 키를 남기지 않는다.
const increment = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], 60)
  ttl = 60000
end
return {count, ttl}
`;

@Injectable()
export class GameRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const bucket = this.reflector.get(RateLimit, context.getHandler());
    if (bucket === undefined) return true;

    const http = context.switchToHttp();
    const request = http.getRequest<GameRequest>();
    if (request.game === undefined) throw new UnauthorizedException();
    if (this.redis.status !== "ready") return true;

    const key = `gcs:rate-limit:${bucket}:${request.game.id}:${request.ip ?? "unknown"}`;
    let count: number;
    let ttl: number;
    try {
      [count, ttl] = (await this.redis.eval(increment, 1, key)) as [
        number,
        number,
      ];
    } catch {
      return true;
    }

    if (count <= this.config.rateLimitPerMinute) return true;

    const response = http.getResponse<Response>();
    response.setHeader(
      "Retry-After",
      String(Math.max(1, Math.ceil(ttl / 1000))),
    );
    response.setHeader("Cache-Control", "no-store");
    throw new HttpException(
      "요청 수 제한을 넘었다",
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
