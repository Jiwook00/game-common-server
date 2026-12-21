import {
  createParamDecorator,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { GAME_KEY_PATTERN } from "./game-key";
import type { Game } from "./game";
import { GamesService } from "./games.service";

export interface GameRequest extends Request {
  game?: Game;
}

@Injectable()
export class GameKeyGuard implements CanActivate {
  constructor(private readonly games: GamesService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<GameRequest>();
    const key = request.headers["x-game-key"];
    if (typeof key !== "string" || !GAME_KEY_PATTERN.test(key)) {
      throw new UnauthorizedException();
    }
    const game = await this.games.findByKey(key);
    if (game === undefined) throw new UnauthorizedException();

    const target = request.params["gameId"];
    if (target !== undefined && target !== game.id) {
      throw new ForbiddenException();
    }
    request.game = game;
    return true;
  }
}

@Injectable()
export class GameOriginGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const request = http.getRequest<GameRequest>();
    const response = http.getResponse<Response>();
    response.vary("Origin");

    const origin = request.headers.origin;
    if (origin === undefined) return true;
    if (!request.game?.allowedOrigins.includes(origin)) {
      throw new ForbiddenException("게임에 등록되지 않은 출처다");
    }
    response.setHeader("Access-Control-Allow-Origin", origin);
    // 429와 503의 Retry-After를 브라우저 코드가 읽을 수 있게 한다
    response.setHeader("Access-Control-Expose-Headers", "Retry-After");
    return true;
  }
}

export const CurrentGame = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Game => {
    const game = context.switchToHttp().getRequest<GameRequest>().game;
    if (game === undefined) throw new UnauthorizedException();
    return game;
  },
);
