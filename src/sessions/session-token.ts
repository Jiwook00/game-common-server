import { createHmac, timingSafeEqual } from "node:crypto";

/** 판 시작 토큰 안에 서명해 넣는 값 */
export interface SessionPayload {
  gameId: string;
  /** 판 ID. 점수 제출의 requestId로 쓴다(결정 기록 015) */
  sessionId: string;
  /** 서버가 판을 시작시킨 시각(epoch ms) */
  startedAt: number;
}

const VERSION = "v1";
const TOKEN_MAX_LENGTH = 512;

/** `v1.<페이로드>.<서명>`. 페이로드는 JSON의 base64url, 서명은 앞부분 전체의 HMAC-SHA256이다 */
export function signSessionToken(
  secret: string,
  { gameId, sessionId, startedAt }: SessionPayload,
): string {
  const body = Buffer.from(
    JSON.stringify({ g: gameId, s: sessionId, t: startedAt }),
  ).toString("base64url");
  return `${VERSION}.${body}.${sign(secret, `${VERSION}.${body}`)}`;
}

/** 서명이 맞는 토큰의 값을 돌려준다. 모양이 틀렸거나 서명이 안 맞으면 undefined다 */
export function verifySessionToken(
  secret: string,
  token: unknown,
): SessionPayload | undefined {
  if (typeof token !== "string" || token.length > TOKEN_MAX_LENGTH) return;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== VERSION) return;
  const [, body = "", signature = ""] = parts;

  const expected = Buffer.from(sign(secret, `${VERSION}.${body}`));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return;
  }

  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const { g, s, t } = value as Record<string, unknown>;
  if (
    typeof g !== "string" ||
    typeof s !== "string" ||
    typeof t !== "number" ||
    !Number.isSafeInteger(t)
  ) {
    return;
  }
  return { gameId: g, sessionId: s, startedAt: t };
}

function sign(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}
