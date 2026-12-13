import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Redis } from "ioredis";
import { REDIS } from "../redis/redis.module";
import type { Game } from "./game";

/** 캐시가 원본과 어긋난 채 남을 수 있는 최대 시간(초). 결정 기록 008 */
export const GAME_KEY_CACHE_TTL = 60;
/** 키를 폐기하거나 설정을 바꾼 뒤 TTL 동안 두는 표시. 이 값이 있으면 채우지 않고 DB로 확인한다 */
const BLOCKED = "-";

/**
 * 게임 키 해시 → 게임 설정 캐시. 원본은 PostgreSQL이고, Redis가 없거나 비어도 DB로 확인한다.
 * 채울 때는 NX(없을 때만)로 써서, 폐기·설정 변경 뒤 늦게 도착한 옛 값이 표시를 덮지 못한다.
 */
@Injectable()
export class GameKeyCache {
  private readonly logger = new Logger(GameKeyCache.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** 캐시에 있으면 게임을, 없거나 표시가 있거나 Redis에 닿지 않으면 undefined를 준다 */
  async read(keyHash: string): Promise<Game | undefined> {
    if (this.redis.status !== "ready") return undefined;
    try {
      const value = await this.redis.get(cacheKey(keyHash));
      if (value === null || value === BLOCKED) return undefined;
      const game: unknown = JSON.parse(value);
      return isGame(game) ? game : undefined;
    } catch {
      return undefined;
    }
  }

  async fill(keyHash: string, game: Game): Promise<void> {
    if (this.redis.status !== "ready") return;
    try {
      await this.redis.set(
        cacheKey(keyHash),
        JSON.stringify(game),
        "EX",
        GAME_KEY_CACHE_TTL,
        "NX",
      );
    } catch {
      // 채우지 못해도 다음 요청이 DB로 확인한다
    }
  }

  /** 원본(DB)을 바꾼 뒤 부른다. 남아 있던 값을 표시로 덮어 다음 요청부터 DB로 확인하게 한다 */
  async block(keyHash: string): Promise<void> {
    try {
      if (this.redis.status !== "ready") throw new Error("Redis 연결 없음");
      await this.redis.set(
        cacheKey(keyHash),
        BLOCKED,
        "EX",
        GAME_KEY_CACHE_TTL,
      );
    } catch {
      this.logger.warn(
        `게임 키 캐시를 막지 못했다. 최대 ${String(GAME_KEY_CACHE_TTL)}초 동안 이전 값이 남을 수 있다`,
      );
    }
  }
}

function cacheKey(keyHash: string): string {
  return `gcs:game-keys:${keyHash}`;
}

function isGame(value: unknown): value is Game {
  if (typeof value !== "object" || value === null) return false;
  const game = value as Record<string, unknown>;
  return (
    typeof game["id"] === "string" &&
    typeof game["name"] === "string" &&
    (game["scoreOrder"] === "asc" || game["scoreOrder"] === "desc") &&
    typeof game["maxScore"] === "number" &&
    Array.isArray(game["allowedOrigins"]) &&
    game["allowedOrigins"].every((origin) => typeof origin === "string")
  );
}
