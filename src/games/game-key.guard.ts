import {
  createParamDecorator,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import type { Request } from "express";
import { GAME_KEY_PATTERN } from "./game-key";
import type { Game } from "./game";
import { GamesService } from "./games.service";

interface GameRequest extends Request {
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

export const CurrentGame = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Game => {
    const game = context.switchToHttp().getRequest<GameRequest>().game;
    if (game === undefined) throw new UnauthorizedException();
    return game;
  },
);
