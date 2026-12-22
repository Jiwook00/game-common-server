import { ValidatorConstraint, type ValidationArguments } from "class-validator";

export const METADATA_MAX_BYTES = 1024;

export const PLAYER_ID = /^[A-Za-z0-9_.:@-]{1,64}$/;
export const REQUEST_ID = /^[A-Za-z0-9_.:@-]{1,128}$/;

export interface ScoreSubmission {
  playerId: string;
  requestId: string;
  score: number;
  metadata: Record<string, unknown> | null;
  sessionStartedAt: Date | null;
}

export function scoreRangeMessage(maxScore: number): string {
  return `score는 0~${String(maxScore)} 사이의 정수여야 한다`;
}

@ValidatorConstraint()
export class MetadataConstraint {
  validate(value: unknown): boolean {
    return metadataError(value) === undefined;
  }

  defaultMessage({ value }: ValidationArguments): string {
    return metadataError(value) ?? "metadata가 올바르지 않다";
  }
}

function metadataError(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "metadata는 JSON 객체여야 한다";
  }
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(value));
  } catch {
    return "metadata를 읽을 수 없다";
  }
  if (size > METADATA_MAX_BYTES) {
    return `metadata는 JSON으로 ${String(METADATA_MAX_BYTES)}바이트 이하여야 한다`;
  }
  if (hasNonFiniteNumber(value)) {
    return "metadata의 숫자가 표현할 수 있는 범위를 넘는다";
  }
  if (hasUnstorableText(value)) {
    return "metadata에 저장할 수 없는 문자가 있다";
  }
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
