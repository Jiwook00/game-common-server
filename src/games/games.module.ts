import { Module } from "@nestjs/common";
import { AdminTokenGuard } from "./admin-token.guard";
import { GameKeyCache } from "./game-key-cache";
import { GameKeyGuard } from "./game-key.guard";
import { AdminGamesController, GamesController } from "./games.controller";
import { GamesService } from "./games.service";

@Module({
  controllers: [AdminGamesController, GamesController],
  providers: [AdminTokenGuard, GameKeyCache, GameKeyGuard, GamesService],
  exports: [AdminTokenGuard, GameKeyGuard, GamesService],
})
export class GamesModule {}
