import { Matches, Max, Min, ValidateIf } from "class-validator";
import { DecimalLimit } from "../query-limit";
import type { RankingQuery } from "./ranking";
import { PLAYER_ID } from "./score";

const limit = { message: "limit은 1~100 사이의 정수여야 한다" };

export class RankingQueryDto implements RankingQuery {
  @DecimalLimit(/^\d{1,4}$/)
  @Min(1, limit)
  @Max(100, limit)
  limit = 10;

  @ValidateIf((_input, value: unknown) => value !== undefined)
  @Matches(PLAYER_ID, { message: "playerId 형식이 올바르지 않다" })
  playerId: string | undefined;
}
