// 마이그레이션 실행기. 컨테이너가 시작할 때 서버보다 먼저 돈다(docs/decisions/001).
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { loadConfig } from "../config/config";

export async function runMigrations(databaseUrl: string): Promise<void> {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: join(__dirname, "migrations"),
    });
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  runMigrations(loadConfig(process.env).databaseUrl).then(
    () => {
      console.log("마이그레이션을 적용했다");
    },
    (error: unknown) => {
      console.error("마이그레이션에 실패했다", error);
      process.exit(1);
    },
  );
}
