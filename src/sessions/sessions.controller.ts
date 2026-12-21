import {
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Post,
  UseGuards,
} from "@nestjs/common";
import type { Game } from "../games/game";
import {
  CurrentGame,
  GameKeyGuard,
  GameOriginGuard,
} from "../games/game-key.guard";
import { GamePreflight } from "../scores/game-preflight";
import {
  GameRateLimitGuard,
  RateLimit,
} from "../rate-limit/game-rate-limit.guard";
import { SessionTokens, type StartedSession } from "./session-tokens.service";

@Controller("sessions")
export class SessionsController {
  constructor(private readonly tokens: SessionTokens) {}

  @GamePreflight("POST")
  options(): void {}

  /** 판을 시작시키고 서명한 토큰을 준다. 토큰을 켠 게임만 쓴다 */
  @Post()
  @UseGuards(GameKeyGuard, GameOriginGuard, GameRateLimitGuard)
  @RateLimit({ name: "sessions", windowSeconds: 60 })
  @HttpCode(HttpStatus.CREATED)
  @Header("Cache-Control", "no-store")
  start(@CurrentGame() game: Game): StartedSession {
    if (game.sessionMinMs === null) {
      throw new NotFoundException("이 게임은 판 시작 토큰을 쓰지 않는다");
    }
    return this.tokens.start(game);
  }
}
