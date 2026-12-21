import { randomBytes, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import request from "supertest";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { loadConfig } from "../src/config/config";
import { PG_POOL } from "../src/db/database.module";
import { runMigrations } from "../src/db/migrate";
import { REDIS } from "../src/redis/redis.module";
import { signSessionToken } from "../src/sessions/session-token";
import { clearRankingKeys, redisUrl } from "./support/services";
import { createTestDatabase, type TestDatabase } from "./support/test-database";

const adminToken = randomBytes(32).toString("hex");
const secret = randomBytes(32).toString("hex");
let app: INestApplication | undefined;
let database: TestDatabase | undefined;
let server: ReturnType<typeof request>;
let id: string;
let key: string;
let base: string;

beforeEach(async () => {
  database = await createTestDatabase();
  await runMigrations(database.url);
  const module = await Test.createTestingModule({
    imports: [
      AppModule.forRoot(
        loadConfig({
          DATABASE_URL: database.url,
          REDIS_URL: redisUrl,
          ADMIN_TOKEN: adminToken,
          SESSION_TOKEN_SECRET: secret,
        }),
      ),
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
  server = request(app.getHttpServer() as Server);
  id = `moderation-${randomBytes(6).toString("hex")}`;
  base = `/admin/games/${id}`;
  const registered = await admin(server.post("/admin/games"))
    .send({ id, name: id, scoreOrder: "desc", maxScore: 100 })
    .expect(201);
  key = (registered.body as { gameKey: string }).gameKey;
});

afterEach(async () => {
  try {
    await app?.close();
    if (id) await clearRankingKeys(id);
  } finally {
    await database?.drop();
  }
});

function admin(action: request.Test) {
  return action.set("Authorization", `Bearer ${adminToken}`);
}

async function submit(playerId: string, score: number, elapsed?: number) {
  const requestId = randomUUID();
  const sessionToken =
    elapsed === undefined
      ? undefined
      : signSessionToken(secret, {
          gameId: id,
          sessionId: requestId,
          startedAt: Date.now() - elapsed,
        });
  await server
    .post("/scores")
    .set("X-Game-Key", key)
    .send({ playerId, score, requestId, sessionToken })
    .expect(201);
}

function ranks() {
  return server.get("/rankings?playerId=top").set("X-Game-Key", key);
}

it("M1 짧은 판과 상한 비율의 점수는 표시만 하고 토큰을 끄면 시간 조건을 적용하지 않는다", async () => {
  await admin(server.patch(`${base}/session`))
    .send({ sessionMinMs: 1 })
    .expect(200);
  await admin(server.put(`${base}/score-flags`))
    .send({ minDurationMs: 10_000, maxScorePercent: 90 })
    .expect(200);
  await submit("short", 10, 1000);
  await submit("high", 90, 20_000);
  await submit("both", 95, 1000);
  await submit("normal", 89, 20_000);
  const listed = await admin(server.get(`${base}/flagged-scores`)).expect(200);
  expect(listed.body).toMatchObject([
    { playerId: "both", shortDuration: true, highScore: true },
    { playerId: "high", shortDuration: false, highScore: true },
    { playerId: "short", shortDuration: true, highScore: false },
  ]);
  expect((await ranks().expect(200)).body).toMatchObject({
    rankings: [
      { playerId: "both" },
      { playerId: "high" },
      { playerId: "normal" },
      { playerId: "short" },
    ],
  });
  await admin(server.patch(`${base}/session`))
    .send({ sessionMinMs: null })
    .expect(200);
  await submit("no-token", 89);
  expect(
    (await admin(server.get(`${base}/flagged-scores`)).expect(200)).body,
  ).toMatchObject([
    { playerId: "both", shortDuration: false, highScore: true },
    { playerId: "high", shortDuration: false, highScore: true },
  ]);
});

it("M2 M3 잠금 중 DB로 답하고 Redis를 다시 채워도 숨김과 복원이 반영된다", async () => {
  if (!app) throw new Error("앱을 시작하지 못했다");
  const pool = app.get<Pool>(PG_POOL);
  const redis = app.get<Redis>(REDIS);
  const prefix = `gcs:rankings:{${id}}`;
  await submit("other", 10);
  await submit("top", 20);
  await admin(server.put(`${base}/public-rankings`))
    .send({ playerIds: "full" })
    .expect(200);
  const {
    rows: [record],
  } = await pool.query<{ id: string }>(
    "SELECT id::text FROM scores WHERE game_id = $1 AND player_id = 'top'",
    [id],
  );
  if (!record) throw new Error("점수 기록이 없다");
  const hiddenPath = `${base}/hidden-scores/${record.id}`;
  await redis.set(`${prefix}:rebuild`, "test", "PX", 10_000);
  await admin(server.put(hiddenPath))
    .send({ reason: "관리자 확인" })
    .expect(204);
  const visible = {
    rankings: [{ rank: 1, playerId: "other", score: 10 }],
    me: null,
  };
  expect((await ranks().expect(200)).body).toMatchObject(visible);
  expect(
    (await server.get(`/public/games/${id}/rankings`).expect(200)).body,
  ).toMatchObject({ rankings: visible.rankings });
  expect(
    (await pool.query("SELECT score FROM scores WHERE id = $1", [record.id]))
      .rows,
  ).toEqual([{ score: 20 }]);
  await redis.del(`${prefix}:rebuild`);
  expect((await ranks().expect(200)).body).toMatchObject(visible);
  expect(await redis.zcard(`${prefix}:order`)).toBe(1);
  await admin(server.delete(hiddenPath)).expect(204);
  expect(await redis.zcard(`${prefix}:order`)).toBe(2);
  expect((await ranks().expect(200)).body).toMatchObject({
    me: { rank: 1, score: 20 },
  });
  expect(
    (await server.get(`/public/games/${id}/rankings`).expect(200)).body,
  ).toMatchObject({ rankings: [{ playerId: "top" }, { playerId: "other" }] });
});

it("M4 게임 키나 인증 없는 요청으로 관리자 작업을 할 수 없다", async () => {
  await server.get(`${base}/flagged-scores`).set("X-Game-Key", key).expect(401);
  await server.put(`${base}/score-flags`).expect(401);
  await server.put(`${base}/hidden-scores/1`).expect(401);
  await server.delete(`${base}/hidden-scores/1`).expect(401);
});
