import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import { AdminTokenGuard } from "../games/admin-token.guard";
import { ScoreModerationService } from "./score-moderation.service";

function scoreId(value: string): bigint {
  if (!/^[1-9][0-9]{0,18}$/.test(value))
    throw new BadRequestException("기록 ID는 양의 bigint여야 한다");
  const id = BigInt(value);
  if (id > 9_223_372_036_854_775_807n)
    throw new BadRequestException("기록 ID는 양의 bigint여야 한다");
  return id;
}

function threshold(value: unknown, max: number, name: string): number | null {
  if (value === null) return null;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > max
  )
    throw new BadRequestException(
      `${name}은 1~${String(max)} 사이의 정수이거나 null이어야 한다`,
    );
  return value;
}

@Controller("admin/games/:gameId")
@UseGuards(AdminTokenGuard)
export class ScoreModerationController {
  constructor(private readonly moderation: ScoreModerationService) {}

  @Put("score-flags")
  @Header("Cache-Control", "no-store")
  @HttpCode(200)
  configure(@Param("gameId") gameId: string, @Body() body: unknown) {
    if (
      typeof body !== "object" ||
      body === null ||
      !("minDurationMs" in body) ||
      !("maxScorePercent" in body)
    )
      throw new BadRequestException(
        "minDurationMs와 maxScorePercent를 보내야 한다",
      );
    return this.moderation.configure(
      gameId,
      threshold(body.minDurationMs, 3_600_000, "minDurationMs"),
      threshold(body.maxScorePercent, 100, "maxScorePercent"),
    );
  }

  @Get("flagged-scores")
  @Header("Cache-Control", "no-store")
  list(@Param("gameId") gameId: string, @Query("before") before: unknown) {
    if (before !== undefined && typeof before !== "string")
      throw new BadRequestException("before는 기록 ID 하나여야 한다");
    return this.moderation.list(
      gameId,
      before === undefined ? null : scoreId(before),
    );
  }

  @Put("hidden-scores/:scoreId")
  @HttpCode(204)
  hide(
    @Param("gameId") gameId: string,
    @Param("scoreId") id: string,
    @Body() body: unknown,
  ) {
    const reason =
      typeof body === "object" &&
      body !== null &&
      "reason" in body &&
      typeof body.reason === "string"
        ? body.reason.trim()
        : "";
    if (reason.length === 0 || reason.length > 500 || reason.includes("\0"))
      throw new BadRequestException("숨김 이유는 1~500자로 보내야 한다");
    return this.moderation.setHidden(gameId, scoreId(id), reason);
  }

  @Delete("hidden-scores/:scoreId")
  @HttpCode(204)
  restore(@Param("gameId") gameId: string, @Param("scoreId") id: string) {
    return this.moderation.setHidden(gameId, scoreId(id), null);
  }
}
