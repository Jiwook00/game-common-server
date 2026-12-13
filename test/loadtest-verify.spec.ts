import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Test } from "@nestjs/testing";
import { expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { loadConfig } from "../src/config/config";
import { runMigrations } from "../src/db/migrate";
import { clearRankingKeys, redisUrl } from "./support/services";
import { createTestDatabase } from "./support/test-database";

const run = promisify(execFile);

it("E11 DB에 기록이 있어도 최종 응답의 증거가 빠지면 검증에 실패한다", async () => {
  const out = await mkdtemp(join(tmpdir(), "gcs-verify-"));
  const database = await createTestDatabase();
  const gameId = `verify-${randomBytes(8).toString("hex")}`;
  const adminToken = randomBytes(32).toString("hex");
  const module = await Test.createTestingModule({
    imports: [
      AppModule.forRoot(
        loadConfig({
          DATABASE_URL: database.url,
          REDIS_URL: redisUrl,
          ADMIN_TOKEN: adminToken,
        }),
      ),
    ],
  }).compile();
  const app = module.createNestApplication();
  try {
    await runMigrations(database.url);
    await app.listen(0, "127.0.0.1");
    const baseUrl = await app.getUrl();
    const game = await fetch(`${baseUrl}/admin/games`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: gameId,
        name: gameId,
        scoreOrder: "desc",
        maxScore: 1_000_000,
      }),
    });
    expect(game.status).toBe(201);
    const { gameKey } = (await game.json()) as { gameKey: string };
    const requestId = `${gameId}-v1-i0`;
    const score = await fetch(`${baseUrl}/scores`, {
      method: "POST",
      headers: { "X-Game-Key": gameKey, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId, playerId: "p1", score: 7919 }),
    });
    expect(score.status).toBe(201);

    const verify = () =>
      run(process.execPath, ["loadtest/verify.mjs", "check"], {
        env: {
          OUT: out,
          RUN_ID: gameId,
          GAME_ID: gameId,
          GAME_KEY: gameKey,
          BASE_URL: baseUrl,
          DATABASE_URL: database.url,
          REDIS_URL: redisUrl,
          SCENARIO: "stress",
          VUS: "1",
          ITERATIONS: "1",
          RETRIES: "5",
        },
      });
    const summary = join(out, "summary.json");
    const log = join(out, "k6-console.log");
    const complete = { unique_submits: { count: 1 }, iterations: { count: 1 } };

    await writeFile(summary, JSON.stringify({ metrics: complete }));
    await expect(verify()).rejects.toMatchObject({ code: 1 });
    await writeFile(log, "");
    await expect(verify()).resolves.toMatchObject({ stderr: "" });

    await rm(summary);
    await expect(verify()).rejects.toMatchObject({ code: 1 });
    await writeFile(
      summary,
      JSON.stringify({ metrics: { ...complete, iterations: { count: 0 } } }),
    );
    await expect(verify()).rejects.toMatchObject({ code: 1 });
    await writeFile(
      summary,
      JSON.stringify({ metrics: { ...complete, gave_up: { count: 1 } } }),
    );
    await expect(verify()).rejects.toMatchObject({ code: 1 });
    await writeFile(
      log,
      `level=info msg="GAVE_UP ${requestId}" source=console\n`,
    );
    await expect(verify()).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining(
        "| E10·E11 끝내 200/201을 받지 못한 요청(오류 응답이나 응답 없음) | 0 | 1 | ❌ |",
      ) as unknown,
    });
  } finally {
    await app.close();
    await clearRankingKeys(gameId);
    await database.drop();
    await rm(out, { recursive: true, force: true });
  }
});
