import { isDeepStrictEqual } from "node:util";
import { ConflictException, Inject, Injectable } from "@nestjs/common";
import { and, eq, sql } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module";
import { scores } from "../db/schema";
import type { Game } from "../games/game";
import { RankingCache } from "./ranking-cache";
import { readRankingRevision } from "./ranking-records";
import type { ScoreSubmission } from "./score";

const scoreFields = {
  playerId: scores.playerId,
  requestId: scores.requestId,
  score: scores.score,
  metadata: scores.metadata,
  createdAt: scores.createdAt,
};

export type StoredScore = {
  playerId: string;
  requestId: string;
  score: number;
  metadata: unknown;
  createdAt: Date;
};

@Injectable()
export class ScoresService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly rankings: RankingCache,
  ) {}

  /**
   * 점수를 기록한다. 같은 (게임, 요청 ID)는 DB 고유 제약이 한 번만 받아 주고,
   * 두 번째부터는 처음 기록을 돌려준다. 동시에 와도 한쪽만 삽입된다
   */
  async submit(
    game: Game,
    submission: ScoreSubmission,
  ): Promise<{ score: StoredScore; created: boolean }> {
    const saved = await this.db.transaction(async (tx) => {
      // 먼저 잠근 뒤 ID를 발급해야 게임별 기록 ID가 커밋 순서대로 증가한다.
      await tx.execute(
        sql`SELECT id FROM games WHERE id = ${game.id} FOR NO KEY UPDATE`,
      );
      const previous = await readRankingRevision(tx, game.id);
      const [record] = await tx
        .insert(scores)
        .values({ gameId: game.id, ...submission })
        .onConflictDoNothing({ target: [scores.gameId, scores.requestId] })
        .returning({ ...scoreFields, id: sql<string>`${scores.id}::text` });
      return record === undefined ? undefined : { record, previous };
    });
    if (saved !== undefined) {
      const { id, ...score } = saved.record;
      await this.rankings.update(game, saved.previous, { id, ...score });
      return { score, created: true };
    }

    // 충돌했다면 처음 기록은 이미 커밋되어 있다
    const [existing] = await this.db
      .select(scoreFields)
      .from(scores)
      .where(
        and(
          eq(scores.gameId, game.id),
          eq(scores.requestId, submission.requestId),
        ),
      );
    if (existing === undefined) {
      throw new Error("충돌한 점수 기록을 찾지 못했다");
    }
    if (
      existing.playerId !== submission.playerId ||
      existing.score !== submission.score ||
      !isDeepStrictEqual(existing.metadata, submission.metadata)
    ) {
      throw new ConflictException(
        "같은 requestId가 다른 내용으로 이미 기록되었다",
      );
    }
    return { score: existing, created: false };
  }
}
