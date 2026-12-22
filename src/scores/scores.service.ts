import { isDeepStrictEqual } from "node:util";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
} from "@nestjs/common";
import { and, eq, sql } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module";
import { scores } from "../db/schema";
import type { Game } from "../games/game";
import { SessionTokens } from "../sessions/session-tokens.service";
import { RankingCache } from "./ranking-cache";
import { revisionFrom } from "./ranking-records";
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
    private readonly sessions: SessionTokens,
  ) {}

  /**
   * 점수를 기록한다. 같은 (게임, 요청 ID)는 DB 고유 제약이 한 번만 받아 주고,
   * 두 번째부터는 처음 기록을 돌려준다. 동시에 와도 한쪽만 삽입된다
   */
  async submit(
    game: Game,
    submission: ScoreSubmission,
  ): Promise<{ score: StoredScore; created: boolean }> {
    const session =
      game.sessionMinMs === null
        ? null
        : this.sessions.verify(
            game,
            game.sessionMinMs,
            submission.sessionToken,
          );
    const requestId = session?.sessionId ?? submission.requestId;
    if (
      session !== null &&
      submission.requestId !== undefined &&
      submission.requestId !== requestId
    ) {
      throw new BadRequestException(
        "requestId는 판 시작 토큰의 판 ID와 같아야 한다. 생략해도 된다",
      );
    }
    if (requestId === undefined) {
      throw new BadRequestException(
        "requestId는 1~128자이고 영문, 숫자, _ . : @ - 로 이루어져야 한다",
      );
    }
    if (submission.score > game.maxScore) {
      throw new BadRequestException(
        `score는 0~${String(game.maxScore)} 사이의 정수여야 한다`,
      );
    }
    // 저장과 재전송 비교에 같은 직렬화를 쓴다. JSON.stringify는 -0을 0으로 쓴다
    const metadata =
      submission.metadata === undefined
        ? null
        : JSON.stringify(submission.metadata);
    const storedMetadata: unknown =
      metadata === null ? null : JSON.parse(metadata);
    // 잠긴 행을 읽은 다음에만 점수 ID를 발급한다. 중복이면 saved가 비어
    // 마지막 ID도 그대로 남는다. Redis 갱신은 이 문장이 커밋된 다음이다.
    const {
      rows: [saved],
    } = await this.db.execute<
      Omit<StoredScore, "createdAt"> & {
        id: string;
        previous: string;
        createdAt: string;
      }
    >(sql`
      WITH locked AS (
        SELECT id, last_score_id, moderation_revision FROM games WHERE id = ${game.id} FOR NO KEY UPDATE
      ), recorded AS (
        INSERT INTO scores (game_id, player_id, request_id, score, metadata, session_started_at)
        SELECT id, ${submission.playerId}, ${requestId}, ${submission.score}, ${metadata}::jsonb,
               ${session?.startedAt.toISOString() ?? null}::timestamptz
        FROM locked
        ON CONFLICT (game_id, request_id) DO NOTHING
        RETURNING id, player_id, request_id, score, metadata, created_at
      )
      UPDATE games
      SET last_score_id = recorded.id
      FROM locked, recorded
      WHERE games.id = locked.id
      RETURNING ${revisionFrom(game.id, sql`locked.last_score_id`, sql`locked.moderation_revision`)} AS previous,
                recorded.id::text, recorded.player_id AS "playerId",
                recorded.request_id AS "requestId", recorded.score,
                recorded.metadata, recorded.created_at AS "createdAt"
    `);
    if (saved !== undefined) {
      const { id, previous, createdAt, ...fields } = saved;
      const score = {
        ...fields,
        createdAt: new Date(createdAt),
      };
      await this.rankings.update(game, previous, { id, ...score });
      return { score, created: true };
    }

    // 충돌했다면 처음 기록은 이미 커밋되어 있다
    const [existing] = await this.db
      .select(scoreFields)
      .from(scores)
      .where(and(eq(scores.gameId, game.id), eq(scores.requestId, requestId)));
    if (existing === undefined) {
      throw new Error("충돌한 점수 기록을 찾지 못했다");
    }
    if (
      existing.playerId !== submission.playerId ||
      existing.score !== submission.score ||
      !isDeepStrictEqual(existing.metadata, storedMetadata)
    ) {
      throw new ConflictException(
        "같은 requestId가 다른 내용으로 이미 기록되었다",
      );
    }
    return { score: existing, created: false };
  }
}
