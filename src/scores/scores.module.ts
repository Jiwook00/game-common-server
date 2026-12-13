import { Module } from "@nestjs/common";
import { GamesModule } from "../games/games.module";
import { RankingsController } from "./rankings.controller";
import { RankingsService } from "./rankings.service";
import { ScoresController } from "./scores.controller";
import { ScoresService } from "./scores.service";

@Module({
  imports: [GamesModule],
  controllers: [ScoresController, RankingsController],
  providers: [ScoresService, RankingsService],
})
export class ScoresModule {}
