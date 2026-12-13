import { Module } from "@nestjs/common";
import { AdminTokenGuard } from "./admin-token.guard";
import { GameKeyGuard } from "./game-key.guard";
import { AdminGamesController, GamesController } from "./games.controller";
import { GamesService } from "./games.service";

@Module({
  controllers: [AdminGamesController, GamesController],
  providers: [AdminTokenGuard, GameKeyGuard, GamesService],
  exports: [GameKeyGuard, GamesService],
})
export class GamesModule {}
