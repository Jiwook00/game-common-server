import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { Redis } from "ioredis";
import type { AppConfig } from "../config/config";
import { APP_CONFIG } from "../config/tokens";
import { defineRateLimitCommand } from "../rate-limit/rate-limit-command";

export const REDIS = Symbol("REDIS");

@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): Redis => {
        const redis = new Redis(config.redisUrl, {
          // 끊긴 연결에 명령이 무한히 쌓이지 않게 한다
          maxRetriesPerRequest: 1,
          connectTimeout: 2000,
          commandTimeout: 1000,
        });
        // 오류가 날 때마다 쓰지 않고, 끊김과 복구만 한 번씩 남긴다
        const logger = new Logger("Redis");
        let down = false;
        redis.on("error", (error: Error) => {
          if (down) return;
          down = true;
          logger.warn(`연결 오류: ${error.message}`);
        });
        redis.on("ready", () => {
          if (down) logger.log("연결이 복구됐다");
          down = false;
        });
        defineRateLimitCommand(redis);
        return redis;
      },
    },
  ],
  exports: [REDIS],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}
