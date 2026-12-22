import { Transform } from "class-transformer";
import {
  Allow,
  IsInt,
  Matches,
  Min,
  Validate,
  ValidateIf,
} from "class-validator";
import {
  MetadataConstraint,
  PLAYER_ID,
  REQUEST_ID,
  type ScoreSubmission,
} from "./score";

const ID_RULE = "영문, 숫자, _ . : @ - 로 이루어져야 한다";

function unwrap({ value }: { value: unknown }): unknown {
  return typeof value === "function" ? (value as () => unknown)() : value;
}

export class ScoreSubmissionDto implements ScoreSubmission {
  @Matches(PLAYER_ID, { message: `playerId는 1~64자이고 ${ID_RULE}` })
  playerId!: string;

  @ValidateIf((_input, value: unknown) => value !== undefined)
  @Matches(REQUEST_ID, { message: `requestId는 1~128자이고 ${ID_RULE}` })
  requestId?: string;

  @IsInt({ message: "score는 0 이상의 정수여야 한다" })
  @Min(0, { message: "score는 0 이상의 정수여야 한다" })
  score!: number;

  @Transform(unwrap)
  @ValidateIf((_input, value: unknown) => value !== undefined)
  @Validate(MetadataConstraint)
  metadata?: Record<string, unknown>;

  @Transform(unwrap)
  @Allow()
  sessionToken?: unknown;
}
