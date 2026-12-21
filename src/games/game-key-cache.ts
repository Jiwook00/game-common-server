import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import type { Redis } from "ioredis";
import { REDIS } from "../redis/redis.module";
import type { Game } from "./game";

/** 캐시 항목이 Redis에 남는 최대 시간(초). 결정 기록 008 */
export const GAME_KEY_CACHE_TTL = 60;
/** 캐시 세대. 바꾸면 이전 세대로 채운 항목은 모두 무효가 된다 */
const EPOCH_KEY = "gcs:game-key-epoch";
/** 세대를 바꾸지 못한 뒤 다시 시도하는 간격 */
const RETRY_MS = 1000;
/** 세대가 아직 같을 때만 항목을 쓴다. 확인과 쓰기 사이에 세대가 바뀌지 않게 한 번에 한다 */
const FILL = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  redis.call("SET", KEYS[2], ARGV[2], "EX", ARGV[3])
  return 1
end
return 0`;

/** 캐시를 읽은 결과. `epoch`는 이 읽기가 본 세대이고, DB를 읽고 채울 때 그대로 넘긴다 */
export interface CacheLookup {
  game: Game | undefined;
  epoch: string | undefined;
}

const MISS: CacheLookup = { game: undefined, epoch: undefined };

/**
 * 게임 키 해시 → 게임 설정 캐시. 원본은 PostgreSQL이고, Redis가 없거나 비어도 DB로 확인한다.
 *
 * 항목에는 채우기 전에 읽은 세대를 적고, 읽을 때 현재 세대와 같아야 믿는다. 폐기·설정 변경은
 * 세대를 바꿔 이전 항목을 한 번에 무효로 만든다. 세대를 바꾸는 데 실패했거나 Redis와 연결이
 * 끊긴 적이 있으면 이 서버는 세대를 다시 바꿀 때까지 캐시를 믿지 않고 DB로 확인한다.
 */
@Injectable()
export class GameKeyCache implements OnModuleInit {
  private readonly logger = new Logger(GameKeyCache.name);
  /** 이 서버가 현재 세대를 직접 확인했다(시작 또는 마지막 끊김·무효화 실패 이후) */
  private trusted = false;
  /** 믿음을 거둘 때마다 늘린다. 그 전에 보낸 읽기의 결과는 쓰지 않는다 */
  private generation = 0;
  private retryAt = 0;
  private renewing: Promise<boolean> | undefined;

  constructor(@Inject(REDIS) private readonly redis: Redis) {
    // 끊긴 사이 Redis가 다른 상태(이전 스냅샷 등)로 돌아올 수 있다
    redis.on("close", () => {
      this.distrust();
    });
  }

  async onModuleInit(): Promise<void> {
    await this.renew();
  }

  /** 믿을 수 있는 항목이 있으면 게임을 준다. Redis에 닿지 않거나 믿을 수 없으면 둘 다 undefined다 */
  async read(keyHash: string): Promise<CacheLookup> {
    if (this.redis.status !== "ready") return MISS;
    if (!this.trusted && !(await this.retry())) return MISS;
    const generation = this.generation;
    try {
      const [epoch, value] = await this.redis.mget(
        EPOCH_KEY,
        cacheKey(keyHash),
      );
      if (generation !== this.generation) return MISS;
      if (epoch === null || epoch === undefined) {
        // 세대 키가 사라졌다(비워졌거나 밀려남). 새 세대를 정할 때까지 믿지 않는다
        this.distrust();
        return MISS;
      }
      if (value === null || value === undefined)
        return { game: undefined, epoch };
      const entry: unknown = JSON.parse(value);
      return isEntry(entry) && entry.epoch === epoch
        ? { game: entry.game, epoch }
        : { game: undefined, epoch };
    } catch {
      return MISS;
    }
  }

  /**
   * DB에서 읽은 게임을 채운다. `epoch`는 DB를 읽기 전에 `read()`가 준 세대다.
   * 세대가 그새 바뀌었으면 쓰지 않아, 늦은 옛 세대 쓰기가 현재 항목을 덮지 못한다
   */
  async fill(keyHash: string, game: Game, epoch: string): Promise<void> {
    if (this.redis.status !== "ready" || !this.trusted) return;
    try {
      await this.redis.eval(
        FILL,
        2,
        EPOCH_KEY,
        cacheKey(keyHash),
        epoch,
        JSON.stringify({ epoch, game }),
        GAME_KEY_CACHE_TTL,
      );
    } catch {
      // 채우지 못해도 다음 요청이 DB로 확인한다
    }
  }

  /** 원본(DB)을 바꾼 뒤 부른다. 세대를 바꿔 다음 요청부터 DB로 확인하게 한다 */
  async invalidate(): Promise<void> {
    if (await this.bump()) return;
    this.distrust();
    this.logger.warn(
      "게임 키 캐시를 무효화하지 못했다. Redis에 다시 쓸 수 있을 때까지 이 서버는 키를 DB로 확인한다",
    );
  }

  private distrust(): void {
    this.trusted = false;
    this.generation += 1;
  }

  /**
   * 믿지 않는 동안 일정 간격으로 세대를 새로 정해 본다. 동시에 온 요청은 진행 중인
   * 시도 하나를 함께 기다려, 복구 때 세대를 요청 수만큼 바꾸지 않는다
   */
  private retry(): Promise<boolean> {
    if (this.renewing !== undefined) return this.renewing;
    if (Date.now() < this.retryAt) return Promise.resolve(false);
    this.renewing = this.renew()
      .then((renewed) => {
        if (!renewed) this.retryAt = Date.now() + RETRY_MS;
        return renewed;
      })
      .finally(() => {
        this.renewing = undefined;
      });
    return this.renewing;
  }

  /** 새 세대를 정하고, 그 사이 끊기지 않았으면 캐시를 다시 믿는다 */
  private async renew(): Promise<boolean> {
    const generation = this.generation;
    if (!(await this.bump())) return false;
    if (generation !== this.generation) return false;
    this.trusted = true;
    return true;
  }

  private async bump(): Promise<boolean> {
    try {
      await this.redis.set(EPOCH_KEY, randomUUID());
      return true;
    } catch {
      return false;
    }
  }
}

function cacheKey(keyHash: string): string {
  return `gcs:game-keys:${keyHash}`;
}

function isEntry(value: unknown): value is { epoch: string; game: Game } {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry["epoch"] === "string" && isGame(entry["game"]);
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
    game["allowedOrigins"].every((origin) => typeof origin === "string") &&
    (game["sessionMinMs"] === null || typeof game["sessionMinMs"] === "number")
  );
}
