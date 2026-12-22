import { Transform } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsString,
  Max,
  Min,
  Validate,
  ValidatorConstraint,
  type ValidationArguments,
} from "class-validator";
import { AllowedOriginsConstraint } from "./allowed-origins";
import { isGameId, SESSION_MIN_MS_MAX, type Game } from "./game";

@ValidatorConstraint()
class GameIdConstraint {
  validate = isGameId;

  defaultMessage(): string {
    return "id는 영문 소문자와 숫자, 사이에 들어가는 하이픈을 포함해 1~64자여야 한다";
  }
}

@ValidatorConstraint()
class GameNameConstraint {
  validate(value: unknown): boolean {
    return (
      typeof value === "string" &&
      value.length > 0 &&
      value.length <= 100 &&
      !value.includes("\0")
    );
  }

  defaultMessage(): string {
    return "name은 공백을 제외하고 1~100자여야 한다";
  }
}

@ValidatorConstraint()
class SessionMinMsConstraint {
  validate(value: unknown): boolean {
    return (
      value === null ||
      (typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 1 &&
        value <= SESSION_MIN_MS_MAX)
    );
  }

  defaultMessage({ value }: ValidationArguments): string {
    return value === undefined
      ? "sessionMinMs를 보내야 한다"
      : `sessionMinMs는 1~${String(SESSION_MIN_MS_MAX)} 사이의 정수이거나 null이어야 한다`;
  }
}

const maxScore = { message: "maxScore는 0~2147483647 사이의 정수여야 한다" };

export class RegisterGameDto implements Game {
  @Validate(GameIdConstraint)
  id!: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value,
  )
  @Validate(GameNameConstraint)
  name!: string;

  @IsIn(["asc", "desc"], { message: "scoreOrder는 asc 또는 desc여야 한다" })
  scoreOrder!: Game["scoreOrder"];

  @IsInt(maxScore)
  @Min(0, maxScore)
  @Max(2_147_483_647, maxScore)
  maxScore!: number;

  @Validate(AllowedOriginsConstraint)
  allowedOrigins: string[] = [];

  @Validate(SessionMinMsConstraint)
  sessionMinMs: number | null = null;
}

export class AllowedOriginsDto {
  @Validate(AllowedOriginsConstraint)
  allowedOrigins!: string[];
}

export class SessionSettingsDto {
  @Validate(SessionMinMsConstraint)
  sessionMinMs!: number | null;
}

export class GameParamsDto {
  @IsString()
  gameId!: string;
}
