import { Inject, Injectable } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module";
import type { Game } from "../games/game";
import type { RankingQuery } from "./ranking";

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
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /**
   * 플레이어별 최고점(게임의 `scoreOrder`에서 가장 앞선 기록)으로 순위를 매긴다.
   * 동점이면 먼저 기록한 쪽이 앞서고, 순위는 겹치지 않는다.
   * Top N과 내 순위를 한 SQL로 읽어 서로 어긋나지 않게 한다
   */
  async get(game: Game, query: RankingQuery): Promise<Rankings> {
    // scoreOrder는 DB 제약이 asc·desc로 제한한 값이다
    const direction = sql.raw(game.scoreOrder === "asc" ? "ASC" : "DESC");
    const wanted =
      query.playerId === undefined
        ? sql`rank <= ${query.limit}`
        : sql`rank <= ${query.limit} OR player_id = ${query.playerId}`;
    const { rows } = await this.db.execute<Row>(sql`
      WITH best AS (
        SELECT DISTINCT ON (player_id) id, player_id, score, metadata
        FROM scores
        WHERE game_id = ${game.id}
        ORDER BY player_id, score ${direction}, id
      ), ranked AS (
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
