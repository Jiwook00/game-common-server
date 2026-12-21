import {
  Body,
  Controller,
  Header,
  HttpStatus,
  Post,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import type { Game } from "../games/game";
import {
  CurrentGame,
  GameKeyGuard,
  GameOriginGuard,
} from "../games/game-key.guard";
import {
  GameRateLimitGuard,
  RateLimit,
} from "../rate-limit/game-rate-limit.guard";
import { GamePreflight } from "./game-preflight";
import { parseScoreSubmission, type ScoreSubmission } from "./score";
import { ScoresService, type StoredScore } from "./scores.service";

@Controller("scores")
export class ScoresController {
  constructor(private readonly scores: ScoresService) {}

  @GamePreflight("POST")
  options(): void {}

  /** 새 기록은 201, 같은 요청 ID의 재전송은 처음 기록을 200으로 돌려준다 */
  @Post()
  @UseGuards(GameKeyGuard, GameOriginGuard, GameRateLimitGuard)
  @RateLimit({ name: "scores", windowSeconds: 60 })
  @Header("Cache-Control", "no-store")
  async submit(
    @CurrentGame() game: Game,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StoredScore> {
    const submission: ScoreSubmission = parseScoreSubmission(body, game);
    const { score, created } = await this.scores.submit(game, submission);
    response.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return score;
  }
}
