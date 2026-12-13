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
  },
  (table) => [
    check("games_score_order", sql`${table.scoreOrder} in ('asc', 'desc')`),
    check("games_max_score", sql`${table.maxScore} >= 0`),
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
