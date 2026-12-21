import { Module } from "@nestjs/common";
import { GamesModule } from "../games/games.module";
import { SessionTokens } from "./session-tokens.service";
import { SessionsController } from "./sessions.controller";

@Module({
  imports: [GamesModule],
  controllers: [SessionsController],
  providers: [SessionTokens],
  exports: [SessionTokens],
})
export class SessionsModule {}
