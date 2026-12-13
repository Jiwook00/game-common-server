import { afterEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { runMigrations } from "../src/db/migrate";
import { createTestDatabase, type TestDatabase } from "./support/test-database";

describe("H5 마이그레이션", () => {
  let database: TestDatabase | undefined;

  afterEach(async () => {
    await database?.drop();
    database = undefined;
  });

  it("H5 빈 데이터베이스에 적용되고, 한 번 더 적용해도 오류가 없다", async () => {
    database = await createTestDatabase();

    await runMigrations(database.url);
    await runMigrations(database.url);

    const pool = new Pool({ connectionString: database.url });
    try {
      const applied = await pool.query<{ count: string }>(
        "SELECT count(*) FROM drizzle.__drizzle_migrations",
      );
      expect(Number(applied.rows[0]?.count)).toBeGreaterThanOrEqual(1);
    } finally {
      await pool.end();
    }
  });
});
