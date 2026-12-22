import { Module } from "@nestjs/common";
import { GamesModule } from "../games/games.module";
import { SessionsModule } from "../sessions/sessions.module";
import { RankingCache } from "./ranking-cache";
import { RankingsController } from "./rankings.controller";
import { RankingsService } from "./rankings.service";
import { ScoreModerationController } from "./score-moderation.controller";
import { ScoreModerationService } from "./score-moderation.service";
import { ScoreSubmissionPipe } from "./score-submission.pipe";
import { ScoresController } from "./scores.controller";
import { ScoresService } from "./scores.service";

@Module({
  imports: [GamesModule, SessionsModule],
  controllers: [
    ScoresController,
    RankingsController,
    ScoreModerationController,
  ],
  providers: [
    ScoresService,
    RankingsService,
    RankingCache,
    ScoreModerationService,
    ScoreSubmissionPipe,
  ],
  exports: [RankingsService],
})
export class ScoresModule {}
