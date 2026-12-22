import {
  Controller,
  Header,
  HttpStatus,
  Post,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { GameKeyGuard, GameOriginGuard } from "../games/game-key.guard";
import {
  GameRateLimitGuard,
  RateLimit,
} from "../rate-limit/game-rate-limit.guard";
import { GamePreflight } from "./game-preflight";
import {
  ScoreBody,
  ScoreSubmissionPipe,
  type ValidatedScoreInput,
} from "./score-submission.pipe";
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
    @ScoreBody(ScoreSubmissionPipe) { game, submission }: ValidatedScoreInput,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StoredScore> {
    const { score, created } = await this.scores.submit(game, submission);
    response.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return score;
  }
}
