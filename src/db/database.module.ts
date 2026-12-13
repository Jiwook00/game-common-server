import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { AppConfig } from "../config/config";
import { APP_CONFIG } from "../config/tokens";

import { DatabaseUnavailableFilter } from "./database-unavailable.filter";

export const PG_POOL = Symbol("PG_POOL");
export const DATABASE = Symbol("DATABASE");
export type Database = NodePgDatabase;

@Global()
@Module({
  providers: [
    { provide: APP_FILTER, useClass: DatabaseUnavailableFilter },
    {
      provide: PG_POOL,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): Pool => {
        const pool = new Pool({
          connectionString: config.databaseUrl,
          max: config.dbPoolMax,
          lock_timeout: 1000,
          // 연결이 안 될 때 요청이 오래 매달리지 않게 한다
          connectionTimeoutMillis: 2000,
        });
        // 유휴 연결이 끊겨도 프로세스가 죽지 않게 한다. 다음 요청이 새 연결을 만든다
        const logger = new Logger("PostgreSQL");
        pool.on("error", (error) => {
          logger.warn(`유휴 연결 오류: ${error.message}`);
        });
        return pool;
      },
    },
    {
      provide: DATABASE,
      inject: [PG_POOL],
      useFactory: (pool: Pool): Database => drizzle(pool),
    },
  ],
  exports: [PG_POOL, DATABASE],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
