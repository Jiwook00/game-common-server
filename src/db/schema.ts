import { sql } from "drizzle-orm";
import { check, integer, pgTable, text } from "drizzle-orm/pg-core";

export const games = pgTable(
  "games",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    scoreOrder: text("score_order", { enum: ["asc", "desc"] }).notNull(),
    maxScore: integer("max_score").notNull(),
    keyHash: text("key_hash").unique(),
  },
  (table) => [
    check("games_score_order", sql`${table.scoreOrder} in ('asc', 'desc')`),
    check("games_max_score", sql`${table.maxScore} >= 0`),
  ],
);
