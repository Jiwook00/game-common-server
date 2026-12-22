import { IsIn, IsOptional, Matches, Max, Min } from "class-validator";
import { DecimalLimit } from "../query-limit";
import {
  DEFAULT_PUBLIC_LIMIT,
  MAX_PUBLIC_LIMIT,
  type PlayerIdDisplay,
} from "./public-ranking";

const limit = {
  message: `limit은 1~${String(MAX_PUBLIC_LIMIT)} 사이의 정수여야 한다`,
};

export class PublicRankingQueryDto {
  @DecimalLimit(/^\d{1,2}$/)
  @Min(1, limit)
  @Max(MAX_PUBLIC_LIMIT, limit)
  limit = DEFAULT_PUBLIC_LIMIT;
}

export class PublicRankingSettingsDto {
  @IsIn(["full", "masked"], {
    message: "playerIds는 full 또는 masked여야 한다",
  })
  playerIds!: PlayerIdDisplay;

  @IsOptional()
  @Matches(/^[A-Za-z0-9_]{1,64}$/, {
    message: "nameKey는 영문·숫자·밑줄 1~64자이거나 null이어야 한다",
  })
  nameKey: string | null = null;
}
