import { BadRequestException } from "@nestjs/common";
import type { Game } from "../games/game";

export const METADATA_MAX_BYTES = 1024;

const PLAYER_ID = /^[A-Za-z0-9_.:@-]{1,64}$/;
const REQUEST_ID = /^[A-Za-z0-9_.:@-]{1,128}$/;
const ID_RULE = "영문, 숫자, _ . : @ - 로 이루어져야 한다";

export function isPlayerId(value: unknown): value is string {
  return typeof value === "string" && PLAYER_ID.test(value);
}

export interface ScoreSubmission {
  playerId: string;
  requestId: string;
  score: number;
  /** 게임이 붙이는 부가 정보. 내용은 해석하지 않는다 */
  metadata: Record<string, unknown> | null;
  /** 판 시작 토큰을 쓴 제출이면 판을 시작시킨 시각 */
  sessionStartedAt: Date | null;
}

export function parseScoreSubmission(
  body: unknown,
  game: Game,
): ScoreSubmission {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new BadRequestException("점수를 JSON 객체로 보내야 한다");
  }
  const { playerId, requestId, score, metadata } = body as Record<
    string,
    unknown
  >;
  if (!isPlayerId(playerId)) {
    throw new BadRequestException(`playerId는 1~64자이고 ${ID_RULE}`);
  }
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) {
    throw new BadRequestException(`requestId는 1~128자이고 ${ID_RULE}`);
  }
  if (
    typeof score !== "number" ||
    !Number.isInteger(score) ||
    score < 0 ||
    score > game.maxScore
  ) {
    throw new BadRequestException(
      `score는 0~${String(game.maxScore)} 사이의 정수여야 한다`,
    );
  }
  return {
    playerId,
    requestId,
    score,
    metadata: metadata === undefined ? null : parseMetadata(metadata),
    sessionStartedAt: null,
  };
}

function parseMetadata(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BadRequestException("metadata는 JSON 객체여야 한다");
  }
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(value));
  } catch {
    // 지나치게 깊게 중첩되면 직렬화가 실패한다
    throw new BadRequestException("metadata를 읽을 수 없다");
  }
  if (size > METADATA_MAX_BYTES) {
    throw new BadRequestException(
      `metadata는 JSON으로 ${String(METADATA_MAX_BYTES)}바이트 이하여야 한다`,
    );
  }
  if (hasNonFiniteNumber(value)) {
    // JSON 숫자가 JS 범위를 넘으면 Infinity가 되고, 저장할 때 null로 바뀐다
    throw new BadRequestException(
      "metadata의 숫자가 표현할 수 있는 범위를 넘는다",
    );
  }
  if (hasUnstorableText(value)) {
    throw new BadRequestException("metadata에 저장할 수 없는 문자가 있다");
  }
  return value as Record<string, unknown>;
}

function hasNonFiniteNumber(value: unknown): boolean {
  if (typeof value === "number") return !Number.isFinite(value);
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some(hasNonFiniteNumber);
}

/** jsonb는 `\u0000`과 짝이 맞지 않는 서로게이트를 저장하지 못한다 */
function hasUnstorableText(value: unknown): boolean {
  if (typeof value === "string") {
    return value.includes("\0") || /\p{Cs}/u.test(value);
  }
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(
    ([key, child]) => hasUnstorableText(key) || hasUnstorableText(child),
  );
}
