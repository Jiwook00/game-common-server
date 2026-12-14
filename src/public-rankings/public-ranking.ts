import { BadRequestException } from "@nestjs/common";

/** 공개 경로에서 닉네임을 보여 주는 방식. `masked`는 앞 2글자 뒤를 가린다 */
export type PlayerIdDisplay = "full" | "masked";

export interface PublicRankingSettings {
  gameId: string;
  playerIds: PlayerIdDisplay;
  /** 표시 이름을 읽을 기록 metadata의 키. null이면 playerId를 쓴다 */
  nameKey: string | null;
}

export const DEFAULT_PUBLIC_LIMIT = 5;
export const MAX_PUBLIC_LIMIT = 10;
/** 표시 이름을 읽어야 하는데 없거나 문자열이 아닐 때 쓴다. playerId로 대신하지 않는다 */
export const MISSING_NAME = "이름 없음";
const NAME_KEY = /^[A-Za-z0-9_]{1,64}$/;

export function parsePublicRankingSettings(
  body: unknown,
): Omit<PublicRankingSettings, "gameId"> {
  const { playerIds, nameKey } =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : {};
  if (playerIds !== "full" && playerIds !== "masked") {
    throw new BadRequestException("playerIds는 full 또는 masked여야 한다");
  }
  if (
    nameKey !== undefined &&
    nameKey !== null &&
    (typeof nameKey !== "string" || !NAME_KEY.test(nameKey))
  ) {
    throw new BadRequestException(
      "nameKey는 영문·숫자·밑줄 1~64자이거나 null이어야 한다",
    );
  }
  return { playerIds, nameKey: nameKey ?? null };
}

/**
 * 공개 응답에 보일 이름. `nameKey`가 있으면 그 기록의 metadata 값을 읽고, 없거나 빈 문자열이거나
 * 문자열이 아니면 고정 문구를 준다. metadata의 다른 값은 읽지 않는다
 */
export function displayName(
  playerId: string,
  metadata: unknown,
  settings: Pick<PublicRankingSettings, "playerIds" | "nameKey">,
): string {
  if (settings.nameKey === null) {
    return displayPlayerId(playerId, settings.playerIds);
  }
  const value =
    typeof metadata === "object" &&
    metadata !== null &&
    !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)[settings.nameKey]
      : undefined;
  if (typeof value !== "string" || value.length === 0) return MISSING_NAME;
  return displayPlayerId(value, settings.playerIds);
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
