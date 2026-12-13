import { Inject, Injectable, Logger } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module";
import type { Game } from "../games/game";
import type { RankingQuery } from "./ranking";
import { RankingCache } from "./ranking-cache";
import {
  bestRecords,
  latestRecordId,
  readRankingRevision,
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
    if (this.cache.ready) {
      try {
        const revision = await readRankingRevision(this.db, game.id);
        const cached = await this.cache.read(game.id, revision, query);
        const ranks =
          cached ??
          (await this.cache.read(game.id, await this.rebuild(game), query));
        if (ranks !== null)
          return await this.rankedEntries(game.id, query, ranks);
      } catch {
        this.logger.warn(
          `Redis 랭킹을 읽을 수 없어 PostgreSQL로 조회한다 (${game.id})`,
        );
      }
    }
    return this.getFromDatabase(game, query);
  }

  async rebuild(game: Game): Promise<string> {
    const { rows } = await this.db.execute<{
      revision: string;
      id: string | null;
      playerId: string;
      score: number;
    }>(sql`
      SELECT revision, id::text, player_id AS "playerId", score
      FROM (SELECT ${latestRecordId(game.id)} AS revision) version
      LEFT JOIN (${bestRecords(game)}) best ON true
    `);
    const first = rows[0];
    if (first === undefined)
      throw new Error("재구성할 랭킹 상태를 읽지 못했다");
    const records = rows.flatMap(({ id, playerId, score }) =>
      id === null ? [] : [{ id, playerId, score }],
    );
    await this.cache.replace(game, first.revision, records);
    return first.revision;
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
    >(sql`
      SELECT lpad(id::text, 19, '0') AS member, player_id, score, metadata
      FROM scores WHERE game_id = ${gameId}
        AND id IN (${sql.join(
          ids.map((id) => sql`${id}::bigint`),
          sql`, `,
        )})
    `);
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
