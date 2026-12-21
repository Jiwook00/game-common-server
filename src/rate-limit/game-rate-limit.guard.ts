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

interface RateLimitOptions {
  name: string;
  limit?: number;
  windowSeconds: number;
}

const rateLimitMetadata = Reflector.createDecorator<
  RateLimitOptions | undefined
>();

/** GameKeyGuard가 먼저 실행되어 요청에 게임을 넣어야 한다. */
export function RateLimit(options: RateLimitOptions): MethodDecorator {
  const { limit, windowSeconds } = options;
  if (!Number.isSafeInteger(windowSeconds) || windowSeconds < 1) {
    throw new Error("요청 제한 창은 양의 정수 초여야 한다");
  }
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new Error("요청 한도는 양의 정수여야 한다");
  }
  return rateLimitMetadata(options);
}

const REDIS_RATE_LIMIT_TIMEOUT_MS = 100;

@Injectable()
export class GameRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options = this.reflector.get(rateLimitMetadata, context.getHandler());
    if (options === undefined) return true;
    const {
      name,
      windowSeconds,
      limit = this.config.rateLimitPerMinute,
    } = options;

    const http = context.switchToHttp();
    const request = http.getRequest<GameRequest>();
    if (request.game === undefined) throw new UnauthorizedException();
    if (this.redis.status !== "ready") return true;

    const key = `gcs:rate-limit:${name}:${request.game.id}:${request.ip ?? "unknown"}`;
    let count: number;
    let ttl: number;
    let timer: NodeJS.Timeout | undefined;
    try {
      const increment = this.redis.incrementGameRateLimit(key, windowSeconds);
      // 제한 확인만 먼저 포기하고 공유 Redis 연결과 다른 명령은 그대로 둔다.
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Redis 요청 제한 확인 시간 초과"));
        }, REDIS_RATE_LIMIT_TIMEOUT_MS);
      });
      [count, ttl] = await Promise.race([increment, timeout]);
    } catch {
      return true;
    } finally {
      clearTimeout(timer);
    }

    if (count <= limit) return true;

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
