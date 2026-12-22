import { Transform } from "class-transformer";
import {
  Validate,
  ValidateIf,
  ValidatorConstraint,
  type ValidationArguments,
} from "class-validator";
import { GameParamsDto } from "../games/game.dto";

@ValidatorConstraint()
class ThresholdConstraint {
  validate(value: unknown, { constraints }: ValidationArguments): boolean {
    const [max] = constraints as [number];
    return (
      value === null ||
      (typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 1 &&
        value <= max)
    );
  }

  defaultMessage({
    value,
    constraints,
    property,
  }: ValidationArguments): string {
    const [max] = constraints as [number];
    return value === undefined
      ? "minDurationMs와 maxScorePercent를 보내야 한다"
      : `${property}은 1~${String(max)} 사이의 정수이거나 null이어야 한다`;
  }
}

export class ScoreFlagsDto {
  @Validate(ThresholdConstraint, [3_600_000])
  minDurationMs!: number | null;

  @Validate(ThresholdConstraint, [100])
  maxScorePercent!: number | null;
}

function toScoreId({ value }: { value: unknown }): unknown {
  return typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value)
    ? BigInt(value)
    : value;
}

@ValidatorConstraint()
class ScoreIdConstraint {
  validate(value: unknown): boolean {
    return typeof value === "bigint" && value <= 9_223_372_036_854_775_807n;
  }

  defaultMessage({ value, property }: ValidationArguments): string {
    return property === "before" &&
      typeof value !== "string" &&
      typeof value !== "bigint"
      ? "before는 기록 ID 하나여야 한다"
      : "기록 ID는 양의 bigint여야 한다";
  }
}

export class ScoreParamsDto extends GameParamsDto {
  @Transform(toScoreId)
  @Validate(ScoreIdConstraint)
  scoreId!: bigint;
}

export class FlaggedScoresQueryDto {
  @Transform(toScoreId)
  @ValidateIf((_input, value: unknown) => value !== undefined)
  @Validate(ScoreIdConstraint)
  before?: bigint;
}

@ValidatorConstraint()
class ReasonConstraint {
  validate(value: unknown): boolean {
    return (
      typeof value === "string" &&
      value.length > 0 &&
      value.length <= 500 &&
      !value.includes("\0")
    );
  }

  defaultMessage(): string {
    return "숨김 이유는 1~500자로 보내야 한다";
  }
}

export class HideScoreDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value,
  )
  @Validate(ReasonConstraint)
  reason!: string;
}
