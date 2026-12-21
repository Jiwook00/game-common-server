import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

export const games = pgTable(
  "games",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    scoreOrder: text("score_order", { enum: ["asc", "desc"] }).notNull(),
    maxScore: integer("max_score").notNull(),
    allowedOrigins: text("allowed_origins")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    keyHash: text("key_hash").unique(),
    lastScoreId: bigint("last_score_id", { mode: "bigint" }),
    moderationRevision: bigint("moderation_revision", { mode: "bigint" }),
    flagMinDurationMs: integer("flag_min_duration_ms"),
    flagMaxScorePercent: integer("flag_max_score_percent"),
    // 판 시작 토큰을 쓰는 게임의 최소 판 시간(ms). null이면 토큰을 쓰지 않는다. 결정 기록 015
    sessionMinMs: integer("session_min_ms"),
  },
  (table) => [
    check(
      "games_session_min_ms",
      sql`${table.sessionMinMs} is null or ${table.sessionMinMs} between 1 and 3600000`,
    ),
    check("games_score_order", sql`${table.scoreOrder} in ('asc', 'desc')`),
    check("games_max_score", sql`${table.maxScore} >= 0`),
  ],
);

/**
 * 첫 화면의 공개 랭킹에 나와도 된다고 동의한 게임. 행이 있으면 공개, 없으면 비공개다.
 * `player_ids`는 공개 경로에서 닉네임을 보여 주는 방식(전체, 앞 2글자만), `name_key`는
 * 표시 이름을 읽을 metadata 키다(없으면 playerId). 결정 기록 013
 */
export const gamePublicRankings = pgTable(
  "game_public_rankings",
  {
    gameId: text("game_id")
      .primaryKey()
      .references(() => games.id),
    playerIds: text("player_ids", { enum: ["full", "masked"] }).notNull(),
    // 표시 이름을 읽을 기록 metadata의 키. null이면 playerId를 표시 이름으로 쓴다
    nameKey: text("name_key"),
  },
  (table) => [
    check(
      "game_public_rankings_player_ids",
      sql`${table.playerIds} in ('full', 'masked')`,
    ),
  ],
);

/** 제출된 점수 원본. 지우거나 고치지 않고 쌓는다 */
export const scores = pgTable(
  "scores",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id),
    playerId: text("player_id").notNull(),
    requestId: text("request_id").notNull(),
    score: integer().notNull(),
    // 게임이 붙이는 부가 정보. 서버는 내용을 해석하지 않는다
    metadata: jsonb(),
    // 판 시작 토큰을 쓴 제출이면 서버가 판을 시작시킨 시각. 걸린 시간은 created_at - 이 값이다
    sessionStartedAt: timestamp("session_started_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // 같은 요청 ID의 재전송(동시 포함)이 기록을 두 번 만들지 못하게 하는 제약
    unique("scores_game_request_unique").on(table.gameId, table.requestId),
    index("scores_game_player_idx").on(table.gameId, table.playerId),
    index("scores_game_id_idx").on(table.gameId, table.id),
    check("scores_score", sql`${table.score} >= 0`),
  ],
);

export const hiddenScores = pgTable("hidden_scores", {
  scoreId: bigint("score_id", { mode: "bigint" })
    .primaryKey()
    .references(() => scores.id),
  reason: text().notNull(),
  hiddenAt: timestamp("hidden_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
