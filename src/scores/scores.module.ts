import { Module } from "@nestjs/common";
import { GamesModule } from "../games/games.module";
import { ScoresController } from "./scores.controller";
import { ScoresService } from "./scores.service";

@Module({
  imports: [GamesModule],
  controllers: [ScoresController],
  providers: [ScoresService],
})
export class ScoresModule {}
