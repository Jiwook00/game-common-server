import {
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
import { normalizeOrigins } from "./allowed-origins";
import {
  AllowedOriginsDto,
  GameParamsDto,
  RegisterGameDto,
  SessionSettingsDto,
} from "./game.dto";
import { CurrentGame, GameKeyGuard } from "./game-key.guard";
import type { Game } from "./game";
import { GamesService } from "./games.service";

@Controller("admin/games")
@UseGuards(AdminTokenGuard)
export class AdminGamesController {
  constructor(private readonly games: GamesService) {}

  @Post()
  @Header("Cache-Control", "no-store")
  register(@Body() body: RegisterGameDto): Promise<Game & { gameKey: string }> {
    const { id, name, scoreOrder, maxScore, allowedOrigins, sessionMinMs } =
      body;
    return this.games.register({
      id,
      name,
      scoreOrder,
      maxScore,
      allowedOrigins: normalizeOrigins(allowedOrigins),
      sessionMinMs,
    });
  }

  @Get()
  list(): Promise<Game[]> {
    return this.games.list();
  }

  @Patch(":gameId/allowed-origins")
  updateAllowedOrigins(
    @Param() { gameId }: GameParamsDto,
    @Body() body: AllowedOriginsDto,
  ): Promise<Game> {
    return this.games.updateAllowedOrigins(
      gameId,
      normalizeOrigins(body.allowedOrigins),
    );
  }

  /** 판 시작 토큰을 켜고 끈다. `{"sessionMinMs": 3000}`은 켜고 `null`은 끈다 */
  @Patch(":gameId/session")
  updateSession(
    @Param() { gameId }: GameParamsDto,
    @Body() body: SessionSettingsDto,
  ): Promise<Game> {
    return this.games.updateSessionMinMs(gameId, body.sessionMinMs);
  }

  @Post(":gameId/key")
  @Header("Cache-Control", "no-store")
  rotateKey(@Param() { gameId }: GameParamsDto): Promise<{ gameKey: string }> {
    return this.games.rotateKey(gameId);
  }

  @Delete(":gameId/key")
  @HttpCode(204)
  revokeKey(@Param() { gameId }: GameParamsDto): Promise<void> {
    return this.games.revokeKey(gameId);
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
