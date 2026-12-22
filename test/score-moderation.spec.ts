import { randomBytes, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { DrizzleQueryError } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import request from "supertest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppModule } from "../src/app.module";
import { loadConfig } from "../src/config/config";
import { PG_POOL } from "../src/db/database.module";
import { runMigrations } from "../src/db/migrate";
import { REDIS } from "../src/redis/redis.module";
import { RankingsService } from "../src/scores/rankings.service";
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

function runningApp(): INestApplication {
  if (!app) throw new Error("앱을 시작하지 못했다");
  return app;
}

async function recordId(score: number): Promise<string> {
  const result = await runningApp()
    .get<Pool>(PG_POOL)
    .query<{ id: string }>(
      "SELECT id::text FROM scores WHERE game_id = $1 AND score = $2",
      [id, score],
    );
  const record = result.rows[0];
  if (!record) throw new Error("점수 기록이 없다");
  return record.id;
}

function hide(path: string, reason = "관리자 확인") {
  return admin(server.put(path)).send({ reason });
}

it("M5 작을수록 좋은 게임은 0에 가까운 점수를 표시하고 느린 점수는 표시하지 않는다", async () => {
  const ascId = `${id}-asc`;
  const registered = await admin(server.post("/admin/games"))
    .send({ id: ascId, name: ascId, scoreOrder: "asc", maxScore: 100 })
    .expect(201);
  const ascKey = (registered.body as { gameKey: string }).gameKey;
  try {
    await admin(server.put(`/admin/games/${ascId}/score-flags`))
      .send({ minDurationMs: null, maxScorePercent: 90 })
      .expect(200);
    for (const [playerId, score] of [
      ["fast", 5],
      ["edge", 10],
      ["normal", 11],
      ["slow", 95],
    ] as const) {
      await server
        .post("/scores")
        .set("X-Game-Key", ascKey)
        .send({ playerId, score, requestId: randomUUID() })
        .expect(201);
    }
    const listed = await admin(
      server.get(`/admin/games/${ascId}/flagged-scores`),
    ).expect(200);
    expect(listed.body).toMatchObject([
      { playerId: "edge", highScore: true },
      { playerId: "fast", highScore: true },
    ]);
    expect(listed.body).toHaveLength(2);
  } finally {
    await clearRankingKeys(ascId);
  }
});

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

it.each(["빈", "뒤처진"])(
  "M2 %s Redis에서 최고점을 숨기면 같은 플레이어의 다음 점수로 재구성한다",
  async (state) => {
    const redis = runningApp().get<Redis>(REDIS);
    const prefix = `gcs:rankings:{${id}}`;
    await submit("other", 15);
    const olderRevision = await redis.hget(`${prefix}:players`, "!revision");
    if (olderRevision === null) throw new Error("Redis 버전이 없다");
    await submit("top", 20);
    if (state === "빈") await clearRankingKeys(id);
    else await redis.hset(`${prefix}:players`, "!revision", olderRevision);
    await submit("top", 10);
    const next = await recordId(10);
    await hide(`${base}/hidden-scores/${await recordId(20)}`).expect(204);
    expect(await redis.hget(`${prefix}:players`, "top")).toBe(
      next.padStart(19, "0"),
    );
    expect((await ranks().expect(200)).body).toMatchObject({
      rankings: [
        { playerId: "other", score: 15 },
        { playerId: "top", score: 10 },
      ],
      me: { rank: 2, score: 10 },
    });
  },
);

it("M2 M3 다른 게임과 없는 기록은 404이고 숨김 재시도는 최초 이유를 유지한다", async () => {
  await admin(server.post("/admin/games"))
    .send({
      id: `other-${id}`,
      name: "다른 게임",
      scoreOrder: "desc",
      maxScore: 100,
    })
    .expect(201);
  await admin(server.put(`${base}/score-flags`))
    .send({ minDurationMs: null, maxScorePercent: 90 })
    .expect(200);
  await submit("top", 99);
  const score = await recordId(99);
  for (const path of [
    `/admin/games/other-${id}/hidden-scores/${score}`,
    `${base}/hidden-scores/9223372036854775807`,
  ]) {
    await hide(path).expect(404);
    await admin(server.delete(path)).expect(404);
  }
  expect((await ranks().expect(200)).body).toMatchObject({ me: { score: 99 } });
  const path = `${base}/hidden-scores/${score}`;
  await hide(path, "첫 이유").expect(204);
  await hide(path, "재시도 이유").expect(204);
  expect(
    (await admin(server.get(`${base}/flagged-scores`)).expect(200)).body,
  ).toMatchObject([{ id: score, hiddenReason: "첫 이유" }]);
});

it("M1 표시 목록은 100건씩 마지막 기록 ID 다음부터 읽는다", async () => {
  await admin(server.put(`${base}/score-flags`))
    .send({ minDurationMs: null, maxScorePercent: 90 })
    .expect(200);
  const { rows } = await runningApp()
    .get<Pool>(PG_POOL)
    .query<{ id: string }>(
      `INSERT INTO scores (game_id, player_id, request_id, score)
     SELECT $1, 'top', n::text, 95 FROM generate_series(1, 101) n RETURNING id::text`,
      [id],
    );
  const expected = rows.map(({ id }) => id).reverse();
  const path = `${base}/flagged-scores`;
  const first = (await admin(server.get(path)).expect(200)).body as {
    id: string;
  }[];
  expect(first.map(({ id }) => id)).toEqual(expected.slice(0, 100));
  const second = (
    await admin(server.get(path))
      .query({ before: first.at(-1)?.id })
      .expect(200)
  ).body as { id: string }[];
  expect(second.map(({ id }) => id)).toEqual(expected.slice(100));
});

it("M2 제출과 숨김이 겹쳐도 Redis 순서는 PostgreSQL과 같다", async () => {
  await submit("top", 95);
  await submit("other", 15);
  const path = `${base}/hidden-scores/${await recordId(95)}`;
  await Promise.all([
    hide(path).expect(204),
    submit("top", 35),
    submit("new", 50),
  ]);
  const { rows } = await runningApp()
    .get<Pool>(PG_POOL)
    .query<{ member: string; playerId: string; score: number }>(
      `SELECT lpad(id::text, 19, '0') AS member, player_id AS "playerId", score
     FROM scores WHERE game_id = $1 AND id NOT IN (SELECT score_id FROM hidden_scores)
     ORDER BY score DESC, id`,
      [id],
    );
  expect((await ranks().expect(200)).body).toMatchObject({
    rankings: rows.map(({ playerId, score }, index) => ({
      rank: index + 1,
      playerId,
      score,
    })),
    me: { rank: 2, score: 35 },
  });
  const redis = runningApp().get<Redis>(REDIS);
  expect(await redis.zrange(`gcs:rankings:{${id}}:order`, 0, -1)).toEqual(
    rows.map(({ member }) => member),
  );
});

it("M2 숨김 커밋 뒤 재구성 쿼리가 실패해도 204로 답하고 다음 조회에서 복구한다", async () => {
  await submit("top", 95);
  const path = `${base}/hidden-scores/${await recordId(95)}`;
  const rankings = runningApp().get(RankingsService);
  const rebuild = vi
    .spyOn(rankings, "rebuild")
    .mockRejectedValueOnce(new DrizzleQueryError("SELECT 랭킹 스냅샷", []));
  try {
    await hide(path).expect(204);
    expect(rebuild).toHaveBeenCalledOnce();
    expect((await ranks().expect(200)).body).toEqual({
      rankings: [],
      me: null,
    });
  } finally {
    rebuild.mockRestore();
  }
});
