import { Module } from "@nestjs/common";
import { GamesModule } from "../games/games.module";
import { ScoresModule } from "../scores/scores.module";
import {
  AdminPublicRankingsController,
  PublicRankingsController,
} from "./public-rankings.controller";
import { PublicRankingsService } from "./public-rankings.service";

@Module({
  imports: [GamesModule, ScoresModule],
  controllers: [PublicRankingsController, AdminPublicRankingsController],
  providers: [PublicRankingsService],
})
export class PublicRankingsModule {}
