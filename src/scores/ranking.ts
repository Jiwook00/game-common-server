import { BadRequestException } from "@nestjs/common";
import { isPlayerId } from "./score";

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 100;

export interface RankingQuery {
  limit: number;
  playerId: string | undefined;
}

export function parseRankingQuery(query: unknown): RankingQuery {
  const { limit, playerId } = (query ?? {}) as Record<string, unknown>;
  return {
    limit: limit === undefined ? DEFAULT_LIMIT : parseLimit(limit),
    playerId: playerId === undefined ? undefined : parsePlayerId(playerId),
  };
}

function parseLimit(value: unknown): number {
  const limit =
    typeof value === "string" && /^\d{1,4}$/.test(value) ? Number(value) : 0;
  if (limit < 1 || limit > MAX_LIMIT) {
    throw new BadRequestException(
      `limit은 1~${String(MAX_LIMIT)} 사이의 정수여야 한다`,
    );
  }
  return limit;
}

function parsePlayerId(value: unknown): string {
  if (!isPlayerId(value)) {
    throw new BadRequestException("playerId 형식이 올바르지 않다");
  }
  return value;
}
