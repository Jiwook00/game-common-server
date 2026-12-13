import { sql } from "drizzle-orm";
import type { Database } from "../db/database.module";
import type { Game } from "../games/game";

export function latestRecordId(gameId: string) {
  return sql`COALESCE((
    SELECT id FROM scores WHERE game_id = ${gameId} ORDER BY id DESC LIMIT 1
  ), 0)::text`;
}

export async function readRankingRevision(
  db: Pick<Database, "execute">,
  gameId: string,
) {
  const {
    rows: [row],
  } = await db.execute<{ revision: string }>(
    sql`SELECT ${latestRecordId(gameId)} AS revision`,
  );
  if (row === undefined) throw new Error("마지막 점수 기록을 확인하지 못했다");
  return row.revision;
}

export function bestRecords(game: Game) {
  const direction = sql.raw(game.scoreOrder === "asc" ? "ASC" : "DESC");
  return sql`
    SELECT DISTINCT ON (player_id) id, player_id, score, metadata
    FROM scores WHERE game_id = ${game.id}
    ORDER BY player_id, score ${direction}, id
  `;
}
