import { Inject, Injectable, Logger } from "@nestjs/common";
import { DrizzleQueryError, sql } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module";
import { DatabaseUnavailableException } from "../db/database-unavailable.filter";
import type { Game } from "../games/game";
import type { RankingQuery } from "./ranking";
import { RankingCache } from "./ranking-cache";
import {
  bestRecords,
  rankingRevision,
  readRankingRevision,
  rankedRecordEntries,
  recordsAfter,
} from "./ranking-records";

export interface RankingEntry {
  rank: number;
  playerId: string;
  score: number;
  metadata: unknown;
}

export interface Rankings {
  rankings: RankingEntry[];
  /** `playerId`를 물었을 때만 있다. 기록이 없으면 null */
  me?: RankingEntry | null;
}

/** 이보다 많이 뒤처졌으면 빠진 기록을 나눠 읽지 않고 전체를 다시 채운다 */
const CATCH_UP_LIMIT = 1000;
/** 한 조회가 따라잡기를 기다리는 최대 횟수 */
const MAX_REFRESH = 2;

type Row = {
  rank: number;
  player_id: string;
  score: number;
  metadata: unknown;
};

@Injectable()
export class RankingsService {
  private readonly logger = new Logger(RankingsService.name);
  private readonly refreshing = new Map<string, Promise<boolean>>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly cache: RankingCache,
  ) {}

  async get(game: Game, query: RankingQuery): Promise<Rankings> {
    try {
      if (!this.cache.ready) return await this.getFromDatabase(game, query);
      const revision = await readRankingRevision(this.db, game.id);
      for (let attempt = 0; ; attempt += 1) {
        const cached = await this.readRedis(game.id, () =>
          this.cache.read(game.id, revision, query),
        );
        if (cached === undefined) break;
        if (cached.status === "hit") {
          const ranks = await this.rankedEntries(game.id, query, cached.ranks);
          if (ranks !== undefined) return ranks;
          break;
        }
        // 따라잡기 도중 더 최신 기록이 커밋됐을 수 있어 한 번 더 따라잡는다.
        if (attempt === MAX_REFRESH) break;
        const refreshed = await this.readRedis(game.id, () =>
          this.refresh(game),
        );
        // 다른 서버가 재구성 중이면 그동안 DB 기준으로 응답한다.
        if (refreshed !== true) break;
      }
      return await this.getFromDatabase(game, query);
    } catch (error) {
      if (error instanceof DrizzleQueryError) {
        this.logger.warn(`PostgreSQL 랭킹 조회 실패 (${game.id})`);
        throw new DatabaseUnavailableException();
      }
      throw error;
    }
  }

  async refreshAfterModeration(game: Game): Promise<void> {
    if (!this.cache.ready) return;
    try {
      // 이미 시작한 작업은 숨김 변경 전의 스냅샷을 읽었을 수 있다.
      await this.refreshing.get(game.id);
      await this.refresh(game);
    } catch {
      // 숨김 변경은 이미 커밋됐다. 다음 조회에서 버전 차이를 보고 다시 갱신한다.
      this.logger.warn(`숨김 변경 후 Redis 랭킹 갱신 실패 (${game.id})`);
    }
  }

  private async readRedis<T>(
    gameId: string,
    read: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof DrizzleQueryError) throw error;
      this.logger.warn(
        `Redis 랭킹 명령 실패로 PostgreSQL에서 랭킹을 계산한다 (${gameId})`,
      );
      return undefined;
    }
  }

  /**
   * 뒤처지거나 비어 있는 Redis 랭킹을 DB에 맞춘다. 같은 게임에 동시에 온 조회는
   * 이 서버 안에서 진행 중인 작업 하나를 함께 기다린다.
   * 다른 서버가 전체 재구성 잠금을 쥐고 있으면 false
   */
  private refresh(game: Game): Promise<boolean> {
    const running = this.refreshing.get(game.id);
    if (running !== undefined) return running;
    const task = this.runRefresh(game).finally(() => {
      this.refreshing.delete(game.id);
    });
    this.refreshing.set(game.id, task);
    return task;
  }

  private async runRefresh(game: Game): Promise<boolean> {
    const from = await this.cache.revision(game.id);
    if (from !== null) {
      const gap = await this.readGap(game, from);
      if (
        !gap.requiresRebuild &&
        gap.records.length <= CATCH_UP_LIMIT &&
        (await this.cache.catchUp(game, from, gap.revision, gap.records))
      )
        return true;
    }
    const token = await this.cache.lock(game.id);
    if (token === null) return false;
    try {
      // 잠그기 전에 다른 서버가 재구성·따라잡기를 마치고 잠금을 풀었을 수 있다.
      // Redis가 그새 바뀌었으면 전체를 다시 읽지 않고, 호출한 쪽이 다시 읽어 본다
      if ((await this.cache.revision(game.id)) !== from) return true;
      await this.rebuild(game);
      return true;
    } finally {
      await this.cache.unlock(game.id, token);
    }
  }

  /** Redis가 반영한 `from` 뒤의 기록을 같은 스냅샷의 마지막 기록 ID까지 읽는다 */
  private async readGap(game: Game, from: string) {
    const { rows } = await this.db.execute<{
      revision: string;
      requiresRebuild: boolean;
      id: string | null;
      playerId: string;
      score: number;
    }>(sql`
      SELECT revision, "requiresRebuild", gap.id::text, gap.player_id AS "playerId", gap.score
      FROM (
        SELECT ${rankingRevision(game.id)} AS revision,
               COALESCE(moderation_revision > ${from}::bigint, false) AS "requiresRebuild"
        FROM games WHERE id = ${game.id}
      ) version
      LEFT JOIN LATERAL (
        SELECT * FROM (${recordsAfter(game.id, from, sql`version.revision::bigint`, CATCH_UP_LIMIT + 1)}) pending
        WHERE NOT version."requiresRebuild"
      ) gap ON true
    `);
    return { ...toSnapshot(rows), requiresRebuild: rows[0]?.requiresRebuild };
  }

  async rebuild(game: Game): Promise<string> {
    const { revision, records } = await this.readSnapshot(game);
    await this.cache.replace(game, revision, records);
    return revision;
  }

  private async readSnapshot(game: Game) {
    const { rows } = await this.db.execute<{
      revision: string;
      id: string | null;
      playerId: string;
      score: number;
    }>(sql`
      SELECT revision, id::text, player_id AS "playerId", score
      FROM (SELECT ${rankingRevision(game.id)} AS revision) version
      LEFT JOIN (${bestRecords(game)}) best ON true
    `);
    return toSnapshot(rows);
  }

  private async rankedEntries(
    gameId: string,
    query: RankingQuery,
    [top, me, rank]: [string[], string, number],
  ): Promise<Rankings | undefined> {
    const ids = [...new Set(me ? [...top, me] : top)];
    const entries = await this.readEntries(gameId, ids);
    // Redis를 읽은 뒤 숨김이 커밋된 경우 DB에서 순위 전체를 다시 읽는다.
    if (entries.size !== ids.length) return undefined;
    const rankings = top.map((id, index) => ranked(id, index + 1));
    return query.playerId === undefined
      ? { rankings }
      : { rankings, me: me ? ranked(me, rank) : null };

    function ranked(id: string, position: number): RankingEntry {
      const entry = entries.get(id);
      if (entry === undefined) throw new Error("랭킹 기록을 찾지 못했다");
      return { ...entry, rank: position };
    }
  }

  private async readEntries(gameId: string, ids: string[]) {
    if (ids.length === 0) return new Map<string, Omit<RankingEntry, "rank">>();
    const { rows } = await this.db.execute<
      Omit<Row, "rank"> & { member: string }
    >(rankedRecordEntries(gameId, ids));
    return new Map(
      rows.map(({ member, player_id, score, metadata }) => [
        member,
        { playerId: player_id, score, metadata },
      ]),
    );
  }

  /**
   * 플레이어별 최고점(게임의 `scoreOrder`에서 가장 앞선 기록)으로 순위를 매긴다.
   * 동점이면 먼저 기록한 쪽이 앞서고, 순위는 겹치지 않는다.
   * Top N과 내 순위를 한 SQL로 읽어 서로 어긋나지 않게 한다
   */
  private async getFromDatabase(
    game: Game,
    query: RankingQuery,
  ): Promise<Rankings> {
    // scoreOrder는 DB 제약이 asc·desc로 제한한 값이다
    const direction = sql.raw(game.scoreOrder === "asc" ? "ASC" : "DESC");
    const wanted =
      query.playerId === undefined
        ? sql`rank <= ${query.limit}`
        : sql`rank <= ${query.limit} OR player_id = ${query.playerId}`;
    const { rows } = await this.db.execute<Row>(sql`
      WITH best AS (${bestRecords(game)}), ranked AS (
        SELECT player_id, score, metadata,
               (row_number() OVER (ORDER BY score ${direction}, id))::int AS rank
        FROM best
      )
      SELECT rank, player_id, score, metadata FROM ranked
      WHERE ${wanted}
      ORDER BY rank
    `);
    const entries = rows.map((row): RankingEntry => ({
      rank: row.rank,
      playerId: row.player_id,
      score: row.score,
      metadata: row.metadata,
    }));
    const rankings = entries.filter((entry) => entry.rank <= query.limit);
    if (query.playerId === undefined) return { rankings };
    return {
      rankings,
      me: entries.find((entry) => entry.playerId === query.playerId) ?? null,
    };
  }
}

function toSnapshot(
  rows: {
    revision: string;
    id: string | null;
    playerId: string;
    score: number;
  }[],
) {
  const first = rows[0];
  if (first === undefined) throw new Error("랭킹 상태를 DB에서 읽지 못했다");
  const records = rows.flatMap(({ id, playerId, score }) =>
    id === null ? [] : [{ id, playerId, score }],
  );
  return { revision: first.revision, records };
}
