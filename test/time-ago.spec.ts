import { describe, expect, it } from "vitest";
import { formatAgo } from "../web/assets/time-ago.js";

describe("P7 첫 화면의 마지막 기록 시각", () => {
  it.each([
    [-5, "방금"],
    [0, "방금"],
    [9, "방금"],
    [10, "10초 전"],
    [59, "59초 전"],
    [60, "1분 전"],
    [850, "14분 전"],
    [3599, "59분 전"],
    [3600, "1시간 전"],
    [86_399, "23시간 전"],
    [86_400, "1일 전"],
    [10 * 86_400 + 5, "10일 전"],
  ])("P7 %d초 전은 '%s'로 보인다", (seconds, text) => {
    expect(formatAgo(seconds)).toBe(text);
  });
});
