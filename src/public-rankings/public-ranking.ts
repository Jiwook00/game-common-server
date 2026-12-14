import { BadRequestException } from "@nestjs/common";

/** 공개 경로에서 닉네임을 보여 주는 방식. `masked`는 앞 2글자 뒤를 가린다 */
export type PlayerIdDisplay = "full" | "masked";

export interface PublicRankingSettings {
  gameId: string;
  playerIds: PlayerIdDisplay;
}

export const DEFAULT_PUBLIC_LIMIT = 5;
export const MAX_PUBLIC_LIMIT = 10;

export function parsePublicRankingSettings(body: unknown): PlayerIdDisplay {
  const value =
    typeof body === "object" && body !== null && "playerIds" in body
      ? body.playerIds
      : undefined;
  if (value !== "full" && value !== "masked") {
    throw new BadRequestException("playerIds는 full 또는 masked여야 한다");
  }
  return value;
}

export function parsePublicLimit(query: unknown): number {
  const { limit } = (query ?? {}) as Record<string, unknown>;
  if (limit === undefined) return DEFAULT_PUBLIC_LIMIT;
  const parsed =
    typeof limit === "string" && /^\d{1,2}$/.test(limit) ? Number(limit) : 0;
  if (parsed < 1 || parsed > MAX_PUBLIC_LIMIT) {
    throw new BadRequestException(
      `limit은 1~${String(MAX_PUBLIC_LIMIT)} 사이의 정수여야 한다`,
    );
  }
  return parsed;
}

export function displayPlayerId(
  playerId: string,
  display: PlayerIdDisplay,
): string {
  if (display === "full") return playerId;
  return `${Array.from(playerId).slice(0, 2).join("")}***`;
}
