import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import { AdminTokenGuard } from "./admin-token.guard";
import { parseAllowedOriginsUpdate } from "./allowed-origins";
import { CurrentGame, GameKeyGuard } from "./game-key.guard";
import { parseGame, parseSessionMinMs, type Game } from "./game";
import { GamesService } from "./games.service";

@Controller("admin/games")
@UseGuards(AdminTokenGuard)
export class AdminGamesController {
  constructor(private readonly games: GamesService) {}

  @Post()
  @Header("Cache-Control", "no-store")
  register(@Body() body: unknown): Promise<Game & { gameKey: string }> {
    return this.games.register(parseGame(body));
  }

  @Get()
  list(): Promise<Game[]> {
    return this.games.list();
  }

  @Patch(":gameId/allowed-origins")
  updateAllowedOrigins(
    @Param("gameId") id: string,
    @Body() body: unknown,
  ): Promise<Game> {
    return this.games.updateAllowedOrigins(id, parseAllowedOriginsUpdate(body));
  }

  /** 판 시작 토큰을 켜고 끈다. `{"sessionMinMs": 3000}`은 켜고 `null`은 끈다 */
  @Patch(":gameId/session")
  updateSession(
    @Param("gameId") id: string,
    @Body() body: unknown,
  ): Promise<Game> {
    if (
      typeof body !== "object" ||
      body === null ||
      !("sessionMinMs" in body)
    ) {
      throw new BadRequestException("sessionMinMs를 보내야 한다");
    }
    return this.games.updateSessionMinMs(
      id,
      parseSessionMinMs(body.sessionMinMs),
    );
  }

  @Post(":gameId/key")
  @Header("Cache-Control", "no-store")
  rotateKey(@Param("gameId") id: string): Promise<{ gameKey: string }> {
    return this.games.rotateKey(id);
  }

  @Delete(":gameId/key")
  @HttpCode(204)
  revokeKey(@Param("gameId") id: string): Promise<void> {
    return this.games.revokeKey(id);
  }
}

@Controller("games")
@UseGuards(GameKeyGuard)
export class GamesController {
  @Get(":gameId")
  @Header("Cache-Control", "no-store")
  get(@CurrentGame() game: Game): Game {
    return game;
  }
}
