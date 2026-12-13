import { createHash, randomBytes } from "node:crypto";

const KEY_PREFIX = "gcs_";
export const GAME_KEY_PATTERN = /^gcs_[A-Za-z0-9_-]{43}$/;

export function createGameKey(): string {
  return KEY_PREFIX + randomBytes(32).toString("base64url");
}

export function hashCredential(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}
