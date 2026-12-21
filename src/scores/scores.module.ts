import { Module } from "@nestjs/common";
import { GamesModule } from "../games/games.module";
import { SessionsModule } from "../sessions/sessions.module";
import { RankingCache } from "./ranking-cache";
import { RankingsController } from "./rankings.controller";
import { RankingsService } from "./rankings.service";
import { ScoresController } from "./scores.controller";
import { ScoresService } from "./scores.service";

@Module({
  imports: [GamesModule, SessionsModule],
  controllers: [ScoresController, RankingsController],
  providers: [ScoresService, RankingsService, RankingCache],
  exports: [RankingsService],
})
export class ScoresModule {}
