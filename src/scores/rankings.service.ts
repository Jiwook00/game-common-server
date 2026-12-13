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

type Row = {
  rank: number;
  player_id: string;
  score: number;
  metadata: unknown;
};

@Injectable()
export class RankingsService {
  private readonly logger = new Logger(RankingsService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly cache: RankingCache,
  ) {}

  async get(game: Game, query: RankingQuery): Promise<Rankings> {
    try {
      if (!this.cache.ready) return await this.getFromDatabase(game, query);
      const revision = await readRankingRevision(this.db, game.id);
      const cached = await this.readRedis(game.id, () =>
        this.cache.read(game.id, revision, query),
      );
      if (cached === undefined) return await this.getFromDatabase(game, query);
      if (cached !== null)
        return await this.rankedEntries(game.id, query, cached);

      const snapshot = await this.readSnapshot(game);
      const rebuilt = await this.readRedis(game.id, async () => {
        await this.cache.replace(game, snapshot.revision, snapshot.records);
        const ranks = await this.cache.read(game.id, snapshot.revision, query);
        // 재구성 도중 갱신·유실되어 이 버전의 캐시를 읽을 수 없을 수 있다.
        if (ranks === null) return undefined;
        return ranks;
      });
      return rebuilt === undefined
        ? await this.getFromDatabase(game, query)
        : await this.rankedEntries(game.id, query, rebuilt);
    } catch (error) {
      if (error instanceof DrizzleQueryError) {
        this.logger.warn(`PostgreSQL 랭킹 조회 실패 (${game.id})`);
        throw new DatabaseUnavailableException();
      }
      throw error;
    }
  }

  private async readRedis<T>(
    gameId: string,
    read: () => Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await read();
    } catch {
      this.logger.warn(
        `Redis 랭킹 명령 실패로 PostgreSQL에서 랭킹을 계산한다 (${gameId})`,
      );
      return undefined;
    }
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
    const first = rows[0];
    if (first === undefined)
      throw new Error("재구성할 랭킹 상태를 읽지 못했다");
    const records = rows.flatMap(({ id, playerId, score }) =>
      id === null ? [] : [{ id, playerId, score }],
    );
    return { revision: first.revision, records };
  }

  private async rankedEntries(
    gameId: string,
    query: RankingQuery,
    [top, me, rank]: [string[], string, number],
  ): Promise<Rankings> {
    const ids = [...new Set(me ? [...top, me] : top)];
    const entries = await this.readEntries(gameId, ids);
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
