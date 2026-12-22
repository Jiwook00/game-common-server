import { games } from "../db/schema";

export const gameFields = {
  id: games.id,
  name: games.name,
  scoreOrder: games.scoreOrder,
  maxScore: games.maxScore,
  allowedOrigins: games.allowedOrigins,
  sessionMinMs: games.sessionMinMs,
};

export type Game = Pick<typeof games.$inferSelect, keyof typeof gameFields>;

export function isGameId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 64 &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
  );
}

export const SESSION_MIN_MS_MAX = 3_600_000;
