import { Module, type DynamicModule } from "@nestjs/common";
import { APP_PIPE } from "@nestjs/core";
import type { AppConfig } from "./config/config";
import { ConfigModule } from "./config/config.module";
import { DatabaseModule } from "./db/database.module";
import { GamesModule } from "./games/games.module";
import { HttpValidationPipe } from "./http-validation";
import { HealthModule } from "./health/health.module";
import { PublicRankingsModule } from "./public-rankings/public-rankings.module";
import { RedisModule } from "./redis/redis.module";
import { ScoresModule } from "./scores/scores.module";
import { SessionsModule } from "./sessions/sessions.module";

@Module({})
export class AppModule {
  /** 설정을 밖에서 받는다. 서버는 환경 변수로, 테스트는 값을 직접 넘겨 만든다 */
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      providers: [{ provide: APP_PIPE, useClass: HttpValidationPipe }],
      imports: [
        ConfigModule.forRoot(config),
        DatabaseModule,
        RedisModule,
        HealthModule,
        GamesModule,
        ScoresModule,
        SessionsModule,
        PublicRankingsModule,
      ],
    };
  }
}
