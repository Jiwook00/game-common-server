import { BadRequestException } from "@nestjs/common";
import { games } from "../db/schema";
import { parseAllowedOrigins } from "./allowed-origins";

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

/** 최소 판 시간(ms). 1~3,600,000의 정수이거나 null(토큰을 쓰지 않음)이다 */
export function parseSessionMinMs(value: unknown): number | null {
  if (value === null) return null;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > SESSION_MIN_MS_MAX
  ) {
    throw new BadRequestException(
      `sessionMinMs는 1~${String(SESSION_MIN_MS_MAX)} 사이의 정수이거나 null이어야 한다`,
    );
  }
  return value;
}

export function parseGame(body: unknown): Game {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new BadRequestException("게임 정보를 JSON 객체로 보내야 한다");
  }
  const { id, name, scoreOrder, maxScore, allowedOrigins, sessionMinMs } =
    body as Record<string, unknown>;
  if (!isGameId(id)) {
    throw new BadRequestException(
      "id는 영문 소문자와 숫자, 사이에 들어가는 하이픈을 포함해 1~64자여야 한다",
    );
  }
  if (
    typeof name !== "string" ||
    name.trim().length === 0 ||
    name.trim().length > 100 ||
    name.includes("\0")
  ) {
    throw new BadRequestException("name은 공백을 제외하고 1~100자여야 한다");
  }
  if (scoreOrder !== "asc" && scoreOrder !== "desc") {
    throw new BadRequestException("scoreOrder는 asc 또는 desc여야 한다");
  }
  if (
    typeof maxScore !== "number" ||
    !Number.isInteger(maxScore) ||
    maxScore < 0 ||
    maxScore > 2_147_483_647
  ) {
    throw new BadRequestException(
      "maxScore는 0~2147483647 사이의 정수여야 한다",
    );
  }
  return {
    id,
    name: name.trim(),
    scoreOrder,
    maxScore,
    allowedOrigins:
      allowedOrigins === undefined ? [] : parseAllowedOrigins(allowedOrigins),
    sessionMinMs:
      sessionMinMs === undefined ? null : parseSessionMinMs(sessionMinMs),
  };
}
