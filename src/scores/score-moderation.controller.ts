import {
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

import { GameParamsDto } from "../games/game.dto";
import {
  FlaggedScoresQueryDto,
  HideScoreDto,
  ScoreFlagsDto,
  ScoreParamsDto,
} from "./score-moderation.dto";

@Controller("admin/games/:gameId")
@UseGuards(AdminTokenGuard)
export class ScoreModerationController {
  constructor(private readonly moderation: ScoreModerationService) {}

  @Put("score-flags")
  @Header("Cache-Control", "no-store")
  @HttpCode(200)
  configure(@Param() { gameId }: GameParamsDto, @Body() body: ScoreFlagsDto) {
    return this.moderation.configure(
      gameId,
      body.minDurationMs,
      body.maxScorePercent,
    );
  }

  @Get("flagged-scores")
  @Header("Cache-Control", "no-store")
  list(
    @Param() { gameId }: GameParamsDto,
    @Query() query: FlaggedScoresQueryDto,
  ) {
    return this.moderation.list(gameId, query.before ?? null);
  }

  @Put("hidden-scores/:scoreId")
  @HttpCode(204)
  hide(
    @Param() { gameId, scoreId }: ScoreParamsDto,
    @Body() body: HideScoreDto,
  ) {
    return this.moderation.setHidden(gameId, scoreId, body.reason);
  }

  @Delete("hidden-scores/:scoreId")
  @HttpCode(204)
  restore(@Param() { gameId, scoreId }: ScoreParamsDto) {
    return this.moderation.setHidden(gameId, scoreId, null);
  }
}
