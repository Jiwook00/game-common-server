import { sql, type SQL } from "drizzle-orm";
import type { Database } from "../db/database.module";
import type { Game } from "../games/game";

export function latestRecordId(gameId: string) {
  // 복합 인덱스의 게임 경계부터 한 행을 읽고, 다른 게임이면 0으로 처리한다.
  return sql`COALESCE((
    SELECT CASE WHEN game_id = ${gameId} THEN id END
    FROM (
      SELECT game_id, id FROM scores WHERE game_id <= ${gameId}
      ORDER BY game_id DESC, id DESC LIMIT 1
    ) latest
  ), 0)::text`;
}

export function rankingRevision(gameId: string) {
  return sql`COALESCE((
    SELECT ${revisionFrom(gameId, sql`last_score_id`, sql`moderation_revision`)}
    FROM games WHERE id = ${gameId}
  ), '0')`;
}

export function revisionFrom(
  gameId: string,
  lastScoreId: SQL,
  moderation: SQL,
) {
  return sql`GREATEST(COALESCE(${lastScoreId}, ${latestRecordId(gameId)}::bigint), ${moderation})::text`;
}

export function visibleRecord(id: SQL) {
  return sql`NOT EXISTS (SELECT 1 FROM hidden_scores WHERE score_id = ${id})`;
}

export async function readRankingRevision(
  db: Pick<Database, "execute">,
  gameId: string,
) {
  const {
    rows: [row],
  } = await db.execute<{ revision: string }>(
    sql`SELECT ${rankingRevision(gameId)} AS revision`,
  );
  if (row === undefined) throw new Error("마지막 점수 기록을 확인하지 못했다");
  return row.revision;
}

/** 게임의 `from` 뒤 기록을 `to`까지 기록 ID 순으로 읽는다. 복합 인덱스를 쓴다 */
export function recordsAfter(
  gameId: string,
  from: string,
  to: SQL,
  limit: number,
) {
  return sql`
    SELECT id, player_id, score FROM scores
    WHERE game_id = ${gameId} AND id > ${from}::bigint AND id <= ${to}
    ORDER BY game_id, id LIMIT ${limit}
  `;
}

export function bestRecords(game: Game) {
  const direction = sql.raw(game.scoreOrder === "asc" ? "ASC" : "DESC");
  return sql`
    SELECT DISTINCT ON (player_id) id, player_id, score, metadata
    FROM scores WHERE game_id = ${game.id} AND ${visibleRecord(sql`scores.id`)}
    ORDER BY player_id, score ${direction}, id
  `;
}

export function rankedRecordEntries(gameId: string, ids: string[]) {
  // 먼저 기본 키로 한 건씩 읽고, 게임 필터가 안쪽으로 내려가지 않게 한다.
  return sql`
    SELECT lpad(record.id::text, 19, '0') AS member,
           record.player_id, record.score, record.metadata
    FROM unnest(ARRAY[${sql.join(
      ids.map((id) => sql`${id}::bigint`),
      sql`, `,
    )}]) wanted(id)
    CROSS JOIN LATERAL (
      SELECT id, game_id, player_id, score, metadata
      FROM scores WHERE id = wanted.id OFFSET 0
    ) record
    WHERE record.game_id = ${gameId} AND ${visibleRecord(sql`record.id`)}
  `;
}
