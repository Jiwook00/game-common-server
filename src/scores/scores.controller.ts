import {
  BadRequestException,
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
import { SessionTokens } from "../sessions/session-tokens.service";
import { GamePreflight } from "./game-preflight";
import { parseScoreSubmission, type ScoreSubmission } from "./score";
import { ScoresService, type StoredScore } from "./scores.service";

@Controller("scores")
export class ScoresController {
  constructor(
    private readonly scores: ScoresService,
    private readonly sessions: SessionTokens,
  ) {}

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
    const submission = this.parse(body, game);
    const { score, created } = await this.scores.submit(game, submission);
    response.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return score;
  }

  /**
   * 토큰을 켠 게임은 토큰의 판 ID를 requestId로 쓴다. 클라이언트가 requestId를 함께 보내면
   * 판 ID와 같아야 한다. 끈 게임은 body의 sessionToken을 보지 않는다
   */
  private parse(body: unknown, game: Game): ScoreSubmission {
    if (game.sessionMinMs === null) return parseScoreSubmission(body, game);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new BadRequestException("점수를 JSON 객체로 보내야 한다");
    }
    const { sessionToken, requestId, ...rest } = body as Record<
      string,
      unknown
    >;
    const session = this.sessions.verify(game, game.sessionMinMs, sessionToken);
    if (requestId !== undefined && requestId !== session.sessionId) {
      throw new BadRequestException(
        "requestId는 판 시작 토큰의 판 ID와 같아야 한다. 생략해도 된다",
      );
    }
    return {
      ...parseScoreSubmission({ ...rest, requestId: session.sessionId }, game),
      sessionStartedAt: session.startedAt,
    };
  }
}
