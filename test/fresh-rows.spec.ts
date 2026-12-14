import { describe, expect, it } from "vitest";
import { freshRows } from "../web/assets/fresh-rows.js";

const row = (playerId: string, score: number) => ({ playerId, score });

describe("P8 첫 화면의 새 기록 줄 강조", () => {
  it("P8 처음 읽을 때는 칠하지 않는다", () => {
    expect(freshRows(undefined, [row("quickfox", 187)])).toEqual(new Set());
  });

  it("P8 새로 들어온 줄과 점수가 바뀐 줄만 칠한다", () => {
    const before = [row("quickfox", 187), row("noodle.k", 219)];
    const after = [
      row("quickfox", 187),
      row("pine", 195),
      row("noodle.k", 210),
    ];
    expect(freshRows(before, after)).toEqual(new Set([1, 2]));
  });

  it("P8 가린 이름이 겹쳐도 바뀌지 않은 응답은 칠하지 않는다", () => {
    const rows = [row("ab***", 12_480), row("ab***", 11_905)];
    expect(freshRows(rows, [...rows])).toEqual(new Set());
  });

  it("P8 가린 이름이 겹치면 새로 들어온 줄만 칠한다", () => {
    const before = [row("ab***", 12_480), row("cr***", 9_000)];
    const after = [
      row("ab***", 12_480),
      row("ab***", 11_905),
      row("cr***", 9_000),
    ];
    expect(freshRows(before, after)).toEqual(new Set([1]));
  });
});
