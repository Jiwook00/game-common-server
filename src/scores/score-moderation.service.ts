import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module";
import { games, hiddenScores, scores } from "../db/schema";
import { gameFields, isGameId } from "../games/game";
import { RankingsService } from "./rankings.service";

@Injectable()
export class ScoreModerationService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly rankings: RankingsService,
  ) {}

  async configure(
    gameId: string,
    minDurationMs: number | null,
    maxScorePercent: number | null,
  ) {
    assertGameId(gameId);
    const [game] = await this.db
      .update(games)
      .set({
        flagMinDurationMs: minDurationMs,
        flagMaxScorePercent: maxScorePercent,
      })
      .where(eq(games.id, gameId))
      .returning({
        minDurationMs: games.flagMinDurationMs,
        maxScorePercent: games.flagMaxScorePercent,
      });
    if (!game) throw new NotFoundException("등록된 게임이 없다");
    return game;
  }

  async list(gameId: string, before: bigint | null) {
    assertGameId(gameId);
    const [game] = await this.db
      .select({ id: games.id })
      .from(games)
      .where(eq(games.id, gameId));
    if (!game) throw new NotFoundException("등록된 게임이 없다");

    const elapsed = sql`extract(epoch from (${scores.createdAt} - ${scores.sessionStartedAt})) * 1000`;
    const shortDuration = sql<boolean>`COALESCE(
      ${games.sessionMinMs} IS NOT NULL AND ${elapsed} < ${games.flagMinDurationMs}, false
    )`;
    const highScore = sql<boolean>`COALESCE(
      CASE WHEN ${games.scoreOrder} = 'asc'
        THEN ${scores.score}::bigint * 100 <= ${games.maxScore}::bigint * (100 - ${games.flagMaxScorePercent})
        ELSE ${scores.score}::bigint * 100 >= ${games.maxScore}::bigint * ${games.flagMaxScorePercent}
      END, false
    )`;
    return this.db
      .select({
        id: sql<string>`${scores.id}::text`,
        playerId: scores.playerId,
        score: scores.score,
        createdAt: scores.createdAt,
        elapsedMs: sql<number | null>`(${elapsed})::double precision`,
        shortDuration,
        highScore,
        hiddenAt: hiddenScores.hiddenAt,
        hiddenReason: hiddenScores.reason,
      })
      .from(scores)
      .innerJoin(games, eq(games.id, scores.gameId))
      .leftJoin(hiddenScores, eq(hiddenScores.scoreId, sql`${scores.id}`))
      .where(
        and(
          eq(scores.gameId, gameId),
          before === null ? undefined : lt(scores.id, sql`${before}::bigint`),
          or(shortDuration, highScore),
        ),
      )
      .orderBy(desc(scores.id))
      .limit(100);
  }

  async setHidden(
    gameId: string,
    scoreId: bigint,
    reason: string | null,
  ): Promise<void> {
    assertGameId(gameId);
    const game = await this.db.transaction(async (tx) => {
      // 제출과 같은 게임 행 잠금 안에서 같은 시퀀스에서 버전을 얻는다.
      const [game] = await tx
        .select(gameFields)
        .from(games)
        .where(eq(games.id, gameId))
        .for("no key update");
      if (!game) throw new NotFoundException("등록된 게임이 없다");
      const [record] = await tx
        .select({ id: sql<string>`${scores.id}::text` })
        .from(scores)
        .where(
          and(
            eq(scores.gameId, gameId),
            eq(scores.id, sql`${scoreId}::bigint`),
          ),
        );
      if (!record) throw new NotFoundException("게임의 점수 기록이 없다");

      const [changed] =
        reason === null
          ? await tx
              .delete(hiddenScores)
              .where(eq(hiddenScores.scoreId, scoreId))
              .returning({ id: hiddenScores.scoreId })
          : await tx
              .insert(hiddenScores)
              .values({ scoreId, reason })
              .onConflictDoNothing()
              .returning({ id: hiddenScores.scoreId });
      if (changed) {
        await tx
          .update(games)
          .set({
            moderationRevision: sql`nextval(pg_get_serial_sequence('scores', 'id'))`,
          })
          .where(eq(games.id, gameId));
      }
      return game;
    });
    await this.rankings.refreshAfterModeration(game);
  }
}

function assertGameId(gameId: string): void {
  if (!isGameId(gameId)) throw new NotFoundException("등록된 게임이 없다");
}
