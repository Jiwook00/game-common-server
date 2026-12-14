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

/**
 * `masked`는 앞 2글자만 남기되, 짧은 닉네임도 적어도 한 글자는 가린다.
 * 1자는 모두 가리고(`***`), 2자는 첫 글자만 남긴다(`a***`). 글자는 코드 포인트로 센다
 */
export function displayPlayerId(
  playerId: string,
  display: PlayerIdDisplay,
): string {
  if (display === "full") return playerId;
  const characters = Array.from(playerId);
  const visible = Math.min(2, characters.length - 1);
  return `${characters.slice(0, Math.max(0, visible)).join("")}***`;
}
