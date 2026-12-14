import { describe, expect, it } from "vitest";
import {
  displayName,
  MISSING_NAME,
} from "../src/public-rankings/public-ranking";

const id = "00000000-0000-4000-8000-000000000001";
const byNickname = { nameKey: "nickname" } as const;

describe("P9 공개 응답의 표시 이름", () => {
  it.each([
    ["👍🏻", "***"],
    ["가👍🏻", "가***"],
    ["👨‍👩‍👧", "***"],
    ["한", "***"],
    ["한글", "한***"],
    ["가나다", "가나***"],
    ["éa", "é***"],
  ])("P9 가림은 화면에 보이는 글자 단위로 센다: %s → %s", (name, shown) => {
    expect(
      displayName(
        id,
        { nickname: name },
        { ...byNickname, playerIds: "masked" },
      ),
    ).toBe(shown);
  });

  it("P9 nameKey가 있으면 full이어도 표시 이름만 내고, 이름에 playerId 원문이 들어 있으면 이름 없음이다", () => {
    for (const playerIds of ["full", "masked"] as const) {
      const settings = { ...byNickname, playerIds };
      expect(displayName(id, { nickname: id }, settings)).toBe(MISSING_NAME);
      expect(displayName(id, { nickname: `pro-${id}-x` }, settings)).toBe(
        MISSING_NAME,
      );
      expect(displayName(id, { nickname: id.toUpperCase() }, settings)).toBe(
        MISSING_NAME,
      );
    }
    expect(
      displayName(
        id,
        { nickname: "dough-master" },
        {
          ...byNickname,
          playerIds: "full",
        },
      ),
    ).toBe("dough-master");
  });

  it("P9 표시 이름이 객체·배열·숫자·빈 문자열이면 이름 없음이다", () => {
    for (const nickname of [{ first: "a" }, ["a"], 42, "", null, true]) {
      expect(
        displayName(id, { nickname }, { ...byNickname, playerIds: "full" }),
      ).toBe(MISSING_NAME);
    }
    expect(
      displayName(id, ["nickname"], { ...byNickname, playerIds: "full" }),
    ).toBe(MISSING_NAME);
  });

  it("P9 nameKey가 없으면 playerId가 곧 이름이다(이름을 직접 입력하는 게임용)", () => {
    expect(
      displayName("quickfox", null, { nameKey: null, playerIds: "full" }),
    ).toBe("quickfox");
    expect(
      displayName("quickfox", null, { nameKey: null, playerIds: "masked" }),
    ).toBe("qu***");
  });
});
