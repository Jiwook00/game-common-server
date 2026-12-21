import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Redis } from "ioredis";
import type { Game } from "../games/game";
import { REDIS } from "../redis/redis.module";
import type { RankingQuery } from "./ranking";

// 플레이어 ID에 느낌표가 들어올 수 없어 같은 Hash에 버전을 저장한다.
// revision은 Redis가 빠짐없이 반영한 마지막 점수 제출 또는 숨김 변경 버전이다.
const state = `
  local order, players = KEYS[1], KEYS[2]
  local revision = redis.call('HGET', players, '!revision')
  local size = redis.call('ZCARD', order)
  local complete = revision and redis.call('HLEN', players) == size + 1
  -- 기록 하나를 플레이어 최고 기록과 비교해 반영한다. 반영할 수 없으면 false
  local function apply(member, player, score)
    local old = redis.call('HGET', players, player)
    local oldScore = old and tonumber(redis.call('ZSCORE', order, old))
    if old and not oldScore then return false end
    if not old or score < oldScore or (score == oldScore and member < old) then
      if old then redis.call('ZREM', order, old) end
      redis.call('ZADD', order, score, member)
      redis.call('HSET', players, player, member)
    end
    return true
  end
`;

const update =
  state +
  `
  local previous = ARGV[1]
  if not (complete and revision == previous) then
    -- 이전 DB 기록이 없는 게임만 비어 있는 키에 바로 쓸 수 있다.
    if previous ~= '0000000000000000000' or revision or size ~= 0
       or redis.call('HLEN', players) ~= 0 then return end
  end
  if apply(ARGV[2], ARGV[3], tonumber(ARGV[4])) then
    redis.call('HSET', players, '!revision', ARGV[2])
  end
`;

const read =
  state +
  `
  if not complete then return 'missing' end
  -- 조회가 DB에서 읽은 기록까지 반영했다면 그 뒤 기록이 더 있어도 맞다.
  if revision < ARGV[1] then return revision end
  local top = redis.call('ZRANGE', order, 0, tonumber(ARGV[2]) - 1)
  local me = redis.call('HGET', players, ARGV[3])
  local rank = me and redis.call('ZRANK', order, me)
  if me and not rank then return 'missing' end
  return {top, me or '', rank and rank + 1 or 0}
`;

const catchUp =
  state +
  `
  -- ARGV[1] 뒤부터 ARGV[2]까지의 기록을 모두 받았다. 그 사이에 다른 갱신이
  -- 먼저 반영됐다면 revision 뒤의 기록만 더한다.
  if not complete or revision < ARGV[1] then return 0 end
  if revision >= ARGV[2] then return 1 end
  for i = 3, #ARGV, 3 do
    if ARGV[i] > revision and not apply(ARGV[i], ARGV[i + 1], tonumber(ARGV[i + 2])) then
      return 0
    end
  end
  redis.call('HSET', players, '!revision', ARGV[2])
  return 1
`;

const replace =
  state +
  `
  -- 재구성을 읽는 동안 Redis에 더 최신 기록이 도착했을 수 있다.
  if revision and revision > ARGV[1] then return end
  redis.call('DEL', order, players)
  for i = 2, #ARGV, 3 do
    redis.call('ZADD', order, ARGV[i + 2], ARGV[i])
    redis.call('HSET', players, ARGV[i + 1], ARGV[i])
  end
  redis.call('HSET', players, '!revision', ARGV[1])
`;

// 재구성 횟수(DEL)와 따로 셀 수 있게 잠금은 UNLINK로 푼다.
const unlock = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('UNLINK', KEYS[1])
  end
  return 0
`;

/** 전체 재구성 잠금의 수명. 재구성이 죽어도 이 시간 뒤에는 다른 서버가 이어받는다 */
export const REBUILD_LOCK_MS = 5000;

export interface RankingRecord {
  id: string;
  playerId: string;
  score: number;
}

export type CachedRanks = [top: string[], me: string, rank: number];

/** 조회 결과. 뒤처졌으면 Redis가 반영한 마지막 기록 ID, 키가 온전하지 않으면 missing */
export type CachedRead =
  | { status: "hit"; ranks: CachedRanks }
  | { status: "behind"; revision: string }
  | { status: "missing" };

@Injectable()
export class RankingCache {
  private readonly logger = new Logger(RankingCache.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  get ready(): boolean {
    return this.redis.status === "ready";
  }

  async update(
    game: Game,
    previous: string,
    record: RankingRecord,
  ): Promise<void> {
    if (!this.ready) return;
    try {
      await this.redis.eval(
        update,
        2,
        ...keys(game.id),
        member(previous),
        ...encode(game, record),
      );
    } catch {
      this.logger.warn(`랭킹 갱신 실패 (${game.id})`);
    }
  }

  /** Redis 랭킹이 온전하면 반영한 마지막 기록 ID, 아니면 null */
  async revision(gameId: string): Promise<string | null> {
    const result: unknown = await this.redis.eval(
      state + "if complete then return revision end",
      2,
      ...keys(gameId),
    );
    return isMember(result) ? result : null;
  }

  async read(
    gameId: string,
    revision: string,
    query: RankingQuery,
  ): Promise<CachedRead> {
    const result: unknown = await this.redis.eval(
      read,
      2,
      ...keys(gameId),
      member(revision),
      query.limit,
      query.playerId ?? "",
    );
    if (result === "missing") return { status: "missing" };
    if (isMember(result)) return { status: "behind", revision: result };
    if (
      !Array.isArray(result) ||
      result.length !== 3 ||
      !Array.isArray(result[0]) ||
      !result[0].every(isMember) ||
      !(result[1] === "" || isMember(result[1])) ||
      typeof result[2] !== "number"
    )
      throw new Error("Redis 랭킹 응답 형식이 올바르지 않다");
    return { status: "hit", ranks: [result[0], result[1], result[2]] };
  }

  /**
   * `from` 뒤부터 `to`까지의 기록을 더해 Redis를 DB의 `to`까지 따라잡게 한다.
   * Redis가 `from`보다 뒤처졌거나 키가 온전하지 않으면 false
   */
  async catchUp(
    game: Game,
    from: string,
    to: string,
    records: RankingRecord[],
  ): Promise<boolean> {
    const result: unknown = await this.redis.eval(catchUp, 2, [
      ...keys(game.id),
      member(from),
      member(to),
      ...records.flatMap((record) => encode(game, record)),
    ]);
    return result === 1;
  }

  /** 서버 여러 대 중 한 곳만 전체 재구성을 하도록 짧은 잠금을 얻는다. 못 얻으면 null */
  async lock(gameId: string): Promise<string | null> {
    const token = randomUUID();
    const result = await this.redis.set(
      lockKey(gameId),
      token,
      "PX",
      REBUILD_LOCK_MS,
      "NX",
    );
    return result === "OK" ? token : null;
  }

  async unlock(gameId: string, token: string): Promise<void> {
    await this.redis.eval(unlock, 1, lockKey(gameId), token);
  }

  async replace(
    game: Game,
    revision: string,
    records: RankingRecord[],
  ): Promise<void> {
    await this.redis.eval(replace, 2, [
      ...keys(game.id),
      member(revision),
      ...records.flatMap((record) => encode(game, record)),
    ]);
  }
}

function keys(gameId: string) {
  const prefix = `gcs:rankings:{${gameId}}`;
  return [`${prefix}:order`, `${prefix}:players`] as const;
}

function lockKey(gameId: string) {
  return `gcs:rankings:{${gameId}}:rebuild`;
}

function member(id: string): string {
  // PostgreSQL bigint 양수는 최대 19자리다. JS Number로 변환하지 않는다.
  return id.padStart(19, "0");
}

function isMember(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]{19}$/.test(value);
}

function encode(game: Game, record: RankingRecord): [string, string, string] {
  return [
    member(record.id),
    record.playerId,
    String(game.scoreOrder === "asc" ? record.score : -record.score),
  ];
}
