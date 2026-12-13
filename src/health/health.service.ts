import { Inject, Injectable, Logger } from "@nestjs/common";
import { Redis } from "ioredis";
import { Pool } from "pg";
import { PG_POOL } from "../db/database.module";
import { REDIS } from "../redis/redis.module";

export type CheckResult = "up" | "down";

export interface HealthReport {
  status: "ok" | "error";
  checks: { database: CheckResult; redis: CheckResult };
}

/** 한 번의 확인이 걸릴 수 있는 최대 시간(docs/decisions/003) */
const CHECK_TIMEOUT_MS = 2000;

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async check(): Promise<HealthReport> {
    const [database, redis] = await Promise.all([
      this.run("PostgreSQL", () => this.pool.query("SELECT 1")),
      this.run("Redis", () => this.redis.ping()),
    ]);
    return {
      status: database === "up" && redis === "up" ? "ok" : "error",
      checks: { database, redis },
    };
  }

  private async run(
    name: string,
    probe: () => Promise<unknown>,
  ): Promise<CheckResult> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`${CHECK_TIMEOUT_MS}ms 안에 응답이 없다`));
      }, CHECK_TIMEOUT_MS);
    });
    try {
      await Promise.race([probe(), timeout]);
      return "up";
    } catch (error) {
      // 원인은 로그에만 남기고 응답에는 넣지 않는다
      this.logger.warn(
        `${name} 확인 실패: ${error instanceof Error ? error.message : String(error)}`,
      );
      return "down";
    } finally {
      clearTimeout(timer);
    }
  }
}
