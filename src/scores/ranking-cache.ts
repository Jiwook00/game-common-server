import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Redis } from "ioredis";
import type { Game } from "../games/game";
import { REDIS } from "../redis/redis.module";
import type { RankingQuery } from "./ranking";

// 플레이어 ID에 느낌표가 들어올 수 없어 같은 Hash에 버전을 저장한다.
const state = `
  local order, players = KEYS[1], KEYS[2]
  local revision = redis.call('HGET', players, '!revision')
  local size = redis.call('ZCARD', order)
  local complete = revision and redis.call('HLEN', players) == size + 1
`;

const update =
  state +
  `
  local previous, member, player, score = ARGV[1], ARGV[2], ARGV[3], tonumber(ARGV[4])
  if not (complete and revision == previous) then
    -- 이전 DB 기록이 없는 게임만 비어 있는 키에 바로 쓸 수 있다.
    if previous ~= '0000000000000000000' or revision or size ~= 0
       or redis.call('HLEN', players) ~= 0 then return end
  end
  local old = redis.call('HGET', players, player)
  local oldScore = old and tonumber(redis.call('ZSCORE', order, old))
  if old and not oldScore then return end
  if not old or score < oldScore or (score == oldScore and member < old) then
    if old then redis.call('ZREM', order, old) end
    redis.call('ZADD', order, score, member)
    redis.call('HSET', players, player, member)
  end
  redis.call('HSET', players, '!revision', member)
`;

const read =
  state +
  `
  if not complete or revision ~= ARGV[1] then return end
  local top = redis.call('ZRANGE', order, 0, tonumber(ARGV[2]) - 1)
  local me = redis.call('HGET', players, ARGV[3])
  local rank = me and redis.call('ZRANK', order, me)
  if me and not rank then return end
  return {top, me or '', rank and rank + 1 or 0}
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

export interface RankingRecord {
  id: string;
  playerId: string;
  score: number;
}

type CachedRanks = [top: string[], me: string, rank: number];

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

  async read(
    gameId: string,
    revision: string,
    query: RankingQuery,
  ): Promise<CachedRanks | null> {
    const result: unknown = await this.redis.eval(
      read,
      2,
      ...keys(gameId),
      member(revision),
      query.limit,
      query.playerId ?? "",
    );
    if (result === null) return null;
    if (
      !Array.isArray(result) ||
      result.length !== 3 ||
      !Array.isArray(result[0]) ||
      !result[0].every(isMember) ||
      !(result[1] === "" || isMember(result[1])) ||
      typeof result[2] !== "number"
    )
      throw new Error("Redis 랭킹 응답 형식이 올바르지 않다");
    return [result[0], result[1], result[2]];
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
