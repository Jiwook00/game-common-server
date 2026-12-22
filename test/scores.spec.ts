import { randomBytes } from "node:crypto";
import { ExecutionContextHost } from "@nestjs/core/helpers/execution-context-host";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModule } from "../src/app.module";
import { loadConfig } from "../src/config/config";
import { PG_POOL } from "../src/db/database.module";
import { runMigrations } from "../src/db/migrate";
import {
  GameRateLimitGuard,
  RateLimit,
} from "../src/rate-limit/game-rate-limit.guard";
import { REDIS } from "../src/redis/redis.module";
import { RankingCache } from "../src/scores/ranking-cache";
import { ScoresController } from "../src/scores/scores.controller";
import { ScoresService } from "../src/scores/scores.service";
import { redisUrl, unreachable } from "./support/services";
import { startTcpProxy, type TcpProxy } from "./support/tcp-proxy";
import { createTestDatabase, type TestDatabase } from "./support/test-database";

type GameInput = {
  id: string;
  name: string;
  scoreOrder: string;
  maxScore: number;
};
const adminToken = randomBytes(32).toString("hex");

describe("B 점수 제출과 기록", () => {
  let database: TestDatabase | undefined;
  let app: NestExpressApplication | undefined;
  let server: ReturnType<typeof request>;
  let pool: Pool;
  let highKey: string;
  let lowKey: string;
  let highId: string;
  let lowId: string;
  let redisProxy: TcpProxy | undefined;

  beforeEach(async ({ task }) => {
    const stalled = task.name.includes("응답하지 않는 Redis");
    if (stalled) redisProxy = await startTcpProxy(redisUrl);
    database = await createTestDatabase();
    await runMigrations(database.url);
    const module = await Test.createTestingModule({
      imports: [
        AppModule.forRoot(
          loadConfig({
            DATABASE_URL: database.url,
            REDIS_URL:
              redisProxy?.url ??
              (task.name.startsWith("B11")
                ? await unreachable(redisUrl)
                : redisUrl),
            RATE_LIMIT_PER_MINUTE: /^B(?:9|1[012]) /.test(task.name)
              ? "2"
              : undefined,
            ADMIN_TOKEN: adminToken,
          }),
        ),
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    if (task.name.startsWith("B10")) {
      app.set("trust proxy", "127.0.0.1");
    } else if (task.name.startsWith("B12")) {
      app.set("trust proxy", "192.0.2.3");
    }
    await app.init();
    server = request(app.getHttpServer());
    pool = app.get<Pool>(PG_POOL);
    const suffix = randomBytes(8).toString("hex");
    highId = `pizza-${suffix}`;
    lowId = `race-${suffix}`;
    highKey = await register({
      id: highId,
      name: "피자 게임",
      scoreOrder: "desc",
      maxScore: 1000,
    });
    lowKey = await register({
      id: lowId,
      name: "레이스",
      scoreOrder: "asc",
      maxScore: 600,
    });
  });

  afterEach(async () => {
    try {
      if (app !== undefined) {
        const redis = app.get<Redis>(REDIS);
        try {
          if (redisProxy === undefined && redis.status === "ready")
            await redis.del(
              ...[highId, lowId].flatMap((id) => [
                `gcs:rankings:{${id}}:order`,
                `gcs:rankings:{${id}}:players`,
              ]),
            );
        } finally {
          await app.close();
        }
      }
    } finally {
      app = undefined;
      await redisProxy?.close();
      redisProxy = undefined;
      await database?.drop();
      database = undefined;
    }
  });

  async function register(input: GameInput): Promise<string> {
    const response = await server
      .post("/admin/games")
      .set("Authorization", `Bearer ${adminToken}`)
      .send(input)
      .expect(201);
    return (response.body as { gameKey: string }).gameKey;
  }

  function submit(key: string, body: unknown): request.Test {
    return server
      .post("/scores")
      .set("X-Game-Key", key)
      .send(body as object);
  }

  function rankings(key: string, query = ""): request.Test {
    return server.get(`/rankings${query}`).set("X-Game-Key", key);
  }

  async function count(): Promise<number> {
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM scores",
    );
    return rows[0]?.n ?? 0;
  }

  it("B2 서비스가 게임에 설정한 상한을 직접 검사한다", async () => {
    if (app === undefined) throw new Error("테스트 앱이 시작되지 않았다");
    const scores = app.get(ScoresService);
    await expect(
      scores.submit(
        {
          id: highId,
          name: "피자 게임",
          scoreOrder: "desc",
          maxScore: 1000,
          allowedOrigins: [],
          sessionMinMs: null,
        },
        {
          playerId: "player",
          requestId: "above-max",
          score: 1001,
          metadata: null,
          sessionStartedAt: null,
        },
      ),
    ).rejects.toMatchObject({ message: "score는 0~1000 사이의 정수여야 한다" });
    expect(await count()).toBe(0);
  });

  it("B2 점수 형식 오류는 게임별 범위를 문자열로 알리고 추가 필드는 무시한다", async () => {
    const input = { playerId: "player", requestId: "dto-boundary", score: 1 };
    for (const score of [-1, 1.5, "1"]) {
      await submit(highKey, { ...input, score }).expect(400, {
        statusCode: 400,
        error: "Bad Request",
        message: "score는 0~1000 사이의 정수여야 한다",
      });
    }
    await submit(highKey, { ...input, score: 1001, metadata: [] }).expect(400, {
      statusCode: 400,
      error: "Bad Request",
      message: "score는 0~1000 사이의 정수여야 한다",
    });
    await submit(highKey, { ...input, requestId: "!" }).expect(400, {
      statusCode: 400,
      error: "Bad Request",
      message:
        "requestId는 1~128자이고 영문, 숫자, _ . : @ - 로 이루어져야 한다",
    });
    expect(await count()).toBe(0);
    await submit(highKey, { ...input, extra: true }).expect(201);
    await rankings(highKey, "?utm=1&limit=1").expect(200);
  });

  it("B6 메타데이터의 임의 JSON 키를 검증하고 그대로 보존한다", async () => {
    const payload = `{"playerId":"player","requestId":"opaque","score":1,
      "metadata":{"constructor":1,"prototype":{"__proto__":"value"}}}`;
    const result = await server
      .post("/scores")
      .set("X-Game-Key", highKey)
      .type("json")
      .send(payload)
      .expect(201);
    expect(
      JSON.stringify((result.body as { metadata: unknown }).metadata),
    ).toContain(`"prototype":{"__proto__":"value"}`);
    expect(
      (result.body as { metadata: Record<string, unknown> }).metadata[
        "constructor"
      ],
    ).toBe(1);

    const invalid = payload
      .replace("opaque", "invalid")
      .replace('"constructor":1', '"constructor":1e400');
    await server
      .post("/scores")
      .set("X-Game-Key", highKey)
      .type("json")
      .send(invalid)
      .expect(400, {
        statusCode: 400,
        error: "Bad Request",
        message: "metadata의 숫자가 표현할 수 있는 범위를 넘는다",
      });
    expect(await count()).toBe(1);
  });

  let sequence = 0;
  function entry(playerId: string, score: number, extra = {}) {
    sequence += 1;
    return { playerId, score, requestId: `req-${String(sequence)}`, ...extra };
  }

  it("B9 동시에 보내도 한도까지만 기록하고 창이 끝나면 다시 받는다", async () => {
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => submit(highKey, entry("limited", 100))),
    );
    expect(responses.map(({ status }) => status).sort()).toEqual([
      201, 201, 429, 429,
    ]);
    expect(await count()).toBe(2);
    const redis = app?.get<Redis>(REDIS);
    const keys = await redis?.keys(`gcs:rate-limit:scores:${highId}:*`);
    expect(keys).toHaveLength(1);
    const key = keys?.[0];
    if (redis === undefined || key === undefined)
      throw new Error("제한 키가 없다");
    expect(await redis.ttl(key)).toBeGreaterThan(0);
    for (const response of responses.filter(({ status }) => status === 429)) {
      const seconds = Number(response.get("Retry-After"));
      expect(Number.isInteger(seconds)).toBe(true);
      expect(seconds).toBeGreaterThan(0);
      expect(seconds).toBeLessThanOrEqual(60);
    }
    await redis.pexpire(key, 3000);
    const denied = await submit(highKey, entry("limited", 100)).expect(429);
    expect(Number(denied.get("Retry-After"))).toBeLessThanOrEqual(3);
    await redis.pexpire(key, 1);
    await vi.waitFor(async () => {
      expect(await redis.exists(key)).toBe(0);
    });
    await submit(highKey, entry("next-window", 100)).expect(201);
  });

  it("B9 요청 종류마다 명시한 한도와 창을 쓴다", async () => {
    class StartRoute {
      @RateLimit({ name: "start", limit: 1, windowSeconds: 7 })
      start(): void {}
    }
    if (app === undefined) throw new Error("테스트 서버가 없다");
    const redis = app.get<Redis>(REDIS);
    expect(await redis.ping()).toBe("PONG");
    const setHeader = vi.fn();
    const context = new ExecutionContextHost(
      [{ game: { id: highId }, ip: "192.0.2.1" }, { setHeader }],
      StartRoute,
      // 호출 없이 메서드에 붙은 메타데이터를 읽는다.
      // eslint-disable-next-line @typescript-eslint/unbound-method
      StartRoute.prototype.start,
    );
    const guard = app.get(GameRateLimitGuard);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 429,
    });
    expect(setHeader).toHaveBeenCalledWith("Retry-After", "7");
    await submit(highKey, entry("separate-bucket", 100)).expect(201);
  });

  it("B10 다른 접속 IP와 다른 게임에는 각각 한도가 있다", async () => {
    const from = (key: string, ip: string) =>
      submit(key, entry("limited", 100)).set("X-Forwarded-For", ip);
    const firstIp = "192.0.2.1";
    await from(highKey, firstIp).expect(201);
    await from(highKey, firstIp).expect(201);
    await from(highKey, firstIp).expect(429);
    await from(highKey, "192.0.2.2").expect(201);
    await from(lowKey, firstIp).expect(201);
  });

  it("B11 Redis에 연결할 수 없어도 점수를 PostgreSQL에 저장한다", async () => {
    for (let index = 0; index < 3; index += 1) {
      await submit(highKey, entry("redis-down", 100)).expect(201);
    }
    expect(await count()).toBe(3);
  });

  it("B11 연결된 채 응답하지 않는 Redis에서는 제한 확인만 빠르게 통과한다", async () => {
    if (app === undefined || redisProxy === undefined)
      throw new Error("테스트 서버가 없다");
    const redis = app.get<Redis>(REDIS);
    expect(await redis.ping()).toBe("PONG");
    expect(redis.status).toBe("ready");
    const context = new ExecutionContextHost(
      [{ game: { id: highId }, ip: "192.0.2.1" }],
      ScoresController,
      // 호출 없이 메서드에 붙은 메타데이터를 읽는다.
      // eslint-disable-next-line @typescript-eslint/unbound-method
      ScoresController.prototype.submit,
    );

    const guard = app.get(GameRateLimitGuard);
    redisProxy.stallReplies();
    const start = performance.now();
    try {
      await expect(guard.canActivate(context)).resolves.toBe(true);
      const elapsed = performance.now() - start;
      expect(elapsed).toBeGreaterThanOrEqual(75);
      expect(elapsed).toBeLessThan(750);
      expect(redis.status).toBe("ready");
    } finally {
      // 응답을 버린 연결은 다시 쓰지 않는다.
      redisProxy.cut();
    }
  });

  it("B12 직접 접속에서는 전달 IP 헤더를 신뢰하지 않는다", async () => {
    await submit(highKey, entry("direct", 100)).expect(201);
    await submit(highKey, entry("direct", 100)).expect(201);
    await submit(highKey, entry("direct", 100))
      .set("X-Forwarded-For", "192.0.2.2")
      .expect(429);
  });

  it("E13 게임 행 잠금 대기가 길면 503을 받고 같은 요청을 다시 보낼 수 있다", async () => {
    const blocker = await pool.connect();
    const body = entry("waiting", 100);
    try {
      await blocker.query("BEGIN");
      await blocker.query(
        "SELECT id FROM games WHERE id = $1 FOR NO KEY UPDATE",
        [highId],
      );
      await submit(highKey, body)
        .timeout(1800)
        .expect("Retry-After", "1")
        .expect(503);
      expect(await count()).toBe(0);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    await submit(highKey, body).expect(201);
    await submit(highKey, body).expect(200);
    expect(await count()).toBe(1);
  });

  it("E13 풀이 포화되면 게임 키 DB 조회부터 제출과 조회 모두 503으로 응답한다", async () => {
    const clients = await Promise.all(
      Array.from({ length: 10 }, () => pool.connect()),
    );
    try {
      // 첫 요청이라 키가 Redis에 없고 가드에서 DB 연결을 기다린다.
      await Promise.all([
        submit(highKey, entry("waiting", 100))
          .expect("Retry-After", "1")
          .expect(503),
        rankings(highKey).expect("Retry-After", "1").expect(503),
      ]);
    } finally {
      for (const client of clients) client.release();
    }
  });

  it("E16 기존 기록에서 이어 쓰고 경합 중 마지막 기록 ID를 한 건씩 전진시킨다", async () => {
    if (app === undefined) throw new Error("테스트 서버가 없다");
    const legacy = entry("legacy", 1000);
    const {
      rows: [old],
    } = await pool.query<{ id: string }>(
      `INSERT INTO scores (game_id, player_id, request_id, score)
       VALUES ($1, $2, $3, $4) RETURNING id::text`,
      [highId, legacy.playerId, legacy.requestId, legacy.score],
    );
    if (old === undefined) throw new Error("이전 점수 기록이 없다");
    const initial = await rankings(highKey).expect(200);
    expect(initial.body).toMatchObject({
      rankings: [{ playerId: legacy.playerId }],
    });
    await submit(highKey, legacy).expect(200);

    const submissions = Array.from({ length: 20 }, (_, index) =>
      entry(`new-${String(index)}`, index),
    );
    const update = vi.spyOn(app.get(RankingCache), "update");
    try {
      await Promise.all(
        submissions.map((body) => submit(highKey, body).expect(201)),
      );
      const updates = update.mock.calls
        .map(([, previous, record]) => ({ previous, id: record.id }))
        .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
      expect(updates).toHaveLength(submissions.length);
      expect(updates.map(({ previous }) => previous)).toEqual([
        old.id,
        ...updates.slice(0, -1).map(({ id }) => id),
      ]);

      const last = async () =>
        (
          await pool.query<{ id: string }>(
            "SELECT last_score_id::text AS id FROM games WHERE id = $1",
            [highId],
          )
        ).rows[0]?.id;
      expect(await last()).toBe(updates.at(-1)?.id);
      await submit(highKey, legacy).expect(200);
      await submit(highKey, { ...legacy, score: 1 }).expect(409);
      expect(await last()).toBe(updates.at(-1)?.id);
      expect(update).toHaveBeenCalledTimes(submissions.length);
    } finally {
      update.mockRestore();
    }
  });

  it("B1 같은 요청 ID를 다시 보내면 처음 결과를 돌려주고 기록은 1개다", async () => {
    const body = entry("p1", 70, { metadata: { level: 3 } });
    const first = await submit(highKey, body).expect(201);
    expect(first.headers).toHaveProperty("cache-control", "no-store");
    expect(first.body).toMatchObject({
      playerId: "p1",
      score: 70,
      requestId: body.requestId,
      metadata: { level: 3 },
    });
    expect(first.body).toHaveProperty("createdAt");

    const again = await submit(highKey, body).expect(200);
    expect(again.body).toEqual(first.body);
    expect(await count()).toBe(1);
  });

  it("B1 메타데이터에 -0이 있어도 같은 원문을 다시 보내면 처음 결과를 돌려준다", async () => {
    const raw = JSON.stringify({
      playerId: "p1",
      requestId: "negative-zero",
      score: 70,
    }).replace(/}$/, ',"metadata":{"offset":-0,"nested":[-0.0,{"v":-0}]}}');
    const send = () =>
      submit(highKey, raw).set("Content-Type", "application/json");
    const first = await send().expect(201);
    const again = await send().expect(200);
    expect(again.body).toEqual(first.body);
    expect(await count()).toBe(1);
  });

  it("B1 같은 요청 ID가 동시에 와도 기록은 1개이고 응답은 모두 같다", async () => {
    const body = entry("p1", 70);
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => submit(highKey, body)),
    );
    const statuses = responses
      .map((response) => response.status)
      .sort((a, b) => b - a);
    expect(statuses).toEqual([201, ...Array<number>(19).fill(200)]);
    for (const response of responses) {
      expect(response.body).toEqual(responses[0]?.body);
    }
    expect(await count()).toBe(1);
  });

  it("B2 음수, 정수가 아닌 값, 최대치를 넘는 점수를 거절한다", async () => {
    for (const score of [-1, 1.5, 1001, "70", null, true, [70], {}]) {
      await submit(highKey, entry("p1", score as number)).expect(400);
    }
    await submit(highKey, { playerId: "p1", requestId: "no-score" }).expect(
      400,
    );
    await submit(highKey, '{"playerId":"p1","requestId":"big","score":1e999}')
      .set("Content-Type", "application/json")
      .expect(400);
    expect(await count()).toBe(0);

    await submit(highKey, entry("p1", 0)).expect(201);
    await submit(highKey, entry("p1", 1000)).expect(201);
    expect(await count()).toBe(2);
  });

  it("B2 최대치는 게임 설정을 따르고, 잘못된 ID와 본문을 거절한다", async () => {
    await submit(lowKey, entry("p1", 601)).expect(400);
    await submit(lowKey, entry("p1", 600)).expect(201);

    for (const body of [
      entry("", 1),
      entry("a".repeat(65), 1),
      entry("p 1", 1),
      entry("p\u0000", 1),
      { ...entry("p1", 1), playerId: 7 },
      { ...entry("p1", 1), requestId: "" },
      { ...entry("p1", 1), requestId: "r".repeat(129) },
      { playerId: "p1", score: 1 },
      [],
      null,
    ]) {
      await submit(highKey, body).expect(400);
    }
    await submit(highKey, entry("a".repeat(64), 1)).expect(201);
    expect(await count()).toBe(2);
  });

  it("B3 게임마다 기록과 랭킹이 섞이지 않는다", async () => {
    const body = entry("p1", 500);
    await submit(highKey, body).expect(201);
    // 같은 요청 ID와 플레이어여도 다른 게임이므로 새 기록이다
    await submit(lowKey, { ...body, score: 100 }).expect(201);
    await submit(lowKey, entry("p2", 200)).expect(201);

    const pizza = await rankings(highKey).expect(200);
    expect(pizza.body).toMatchObject({
      rankings: [{ rank: 1, playerId: "p1", score: 500 }],
    });
    const race = await rankings(lowKey).expect(200);
    expect(race.body).toMatchObject({
      rankings: [
        { rank: 1, playerId: "p1", score: 100 },
        { rank: 2, playerId: "p2", score: 200 },
      ],
    });
    const { rows } = await pool.query<{ game_id: string }>(
      "SELECT game_id FROM scores ORDER BY id",
    );
    expect(rows.map((row) => row.game_id)).toEqual([highId, lowId, lowId]);
  });

  it("B4 플레이어별 최고점 하나만 올라가고 desc 게임은 높은 점수가 앞선다", async () => {
    await submit(highKey, entry("a", 100)).expect(201);
    await submit(highKey, entry("a", 300)).expect(201);
    await submit(highKey, entry("a", 200)).expect(201);
    await submit(highKey, entry("b", 250)).expect(201);

    const response = await rankings(highKey).expect(200);
    expect(response.body).toMatchObject({
      rankings: [
        { rank: 1, playerId: "a", score: 300 },
        { rank: 2, playerId: "b", score: 250 },
      ],
    });
  });

  it("B4 asc 게임은 낮은 점수가 최고점이다", async () => {
    await submit(lowKey, entry("a", 90)).expect(201);
    await submit(lowKey, entry("a", 60)).expect(201);
    await submit(lowKey, entry("a", 75)).expect(201);
    await submit(lowKey, entry("b", 70)).expect(201);

    const response = await rankings(lowKey).expect(200);
    expect(response.body).toMatchObject({
      rankings: [
        { rank: 1, playerId: "a", score: 60 },
        { rank: 2, playerId: "b", score: 70 },
      ],
    });
  });

  it("B4 동점이면 먼저 달성한 쪽이 앞서고 순위는 겹치지 않는다", async () => {
    await submit(highKey, entry("late", 100)).expect(201);
    await submit(highKey, entry("early", 200)).expect(201);
    await submit(highKey, entry("late", 200)).expect(201);
    await submit(highKey, entry("early", 200)).expect(201);

    const response = await rankings(highKey).expect(200);
    expect(response.body).toMatchObject({
      rankings: [
        { rank: 1, playerId: "early", score: 200 },
        { rank: 2, playerId: "late", score: 200 },
      ],
    });
  });

  it("B5 limit만큼만 주고 Top N 밖의 플레이어도 내 순위를 준다", async () => {
    for (const [index, player] of ["a", "b", "c", "d"].entries()) {
      await submit(highKey, entry(player, 400 - index * 100)).expect(201);
    }

    const top = await rankings(highKey, "?limit=2&playerId=d").expect(200);
    expect(top.body).toMatchObject({
      rankings: [
        { rank: 1, playerId: "a", score: 400 },
        { rank: 2, playerId: "b", score: 300 },
      ],
      me: { rank: 4, playerId: "d", score: 100 },
    });
    expect((top.body as { rankings: unknown[] }).rankings).toHaveLength(2);

    const inside = await rankings(highKey, "?limit=2&playerId=a").expect(200);
    expect(inside.body).toMatchObject({ me: { rank: 1, playerId: "a" } });

    const unknown = await rankings(highKey, "?playerId=nobody").expect(200);
    expect(unknown.body).toHaveProperty("me", null);
    const without = await rankings(highKey).expect(200);
    expect(without.body).not.toHaveProperty("me");
    expect((without.body as { rankings: unknown[] }).rankings).toHaveLength(4);
  });

  it("B5 limit과 playerId 형식을 검증한다", async () => {
    for (const query of [
      "?limit=0",
      "?limit=101",
      "?limit=1.5",
      "?limit=abc",
      "?limit=",
      "?playerId=",
      "?playerId=a%20b",
    ]) {
      await rankings(highKey, query).expect(400);
    }
    await rankings(highKey, "?limit=100").expect(200);
    await rankings(highKey, "?limit=1").expect(200);
  });

  it("B6 메타데이터를 저장하고 제출과 랭킹에서 그대로 돌려준다", async () => {
    const metadata = {
      character: "바리스타",
      stage: 3,
      flags: [true, null],
      nested: { time: 12.5 },
    };
    await submit(highKey, entry("a", 100, { metadata })).expect(201);
    await submit(highKey, entry("b", 50)).expect(201);

    const response = await rankings(highKey).expect(200);
    expect(response.body).toMatchObject({
      rankings: [
        { playerId: "a", metadata },
        { playerId: "b", metadata: null },
      ],
    });
    const { rows } = await pool.query<{ metadata: unknown }>(
      "SELECT metadata FROM scores WHERE player_id = 'a'",
    );
    expect(rows[0]?.metadata).toEqual(metadata);
  });

  it("B6 객체가 아니거나 1024바이트를 넘거나 \\u0000을 담은 메타데이터를 거절한다", async () => {
    for (const metadata of [
      [1],
      "text",
      7,
      true,
      null,
      { text: "x".repeat(1100) },
      { text: "가".repeat(400) },
      { text: "a\u0000b" },
      { "a\u0000b": 1 },
      { text: "\ud800" },
    ]) {
      await submit(highKey, entry("a", 1, { metadata })).expect(400);
    }
    // 깊이 중첩된 본문도 서버 오류가 아니라 400이다
    await submit(
      highKey,
      `{"playerId":"a","requestId":"deep","score":1,"metadata":{"a":${"[".repeat(20000)}${"]".repeat(20000)}}}`,
    )
      .set("Content-Type", "application/json")
      .expect(400);
    expect(await count()).toBe(0);

    const exact = {
      text: "x".repeat(1024 - JSON.stringify({ text: "" }).length),
    };
    expect(Buffer.byteLength(JSON.stringify(exact))).toBe(1024);
    await submit(highKey, entry("a", 1, { metadata: exact })).expect(201);
    await submit(highKey, entry("a", 1, { metadata: {} })).expect(201);
  });

  it("B6 JS 숫자 범위를 넘는 메타데이터 숫자는 중첩돼 있어도 400이고, null로 기록한 요청 ID에 다시 보내도 같게 보지 않는다", async () => {
    const raw = (requestId: string, value: string) =>
      submit(
        highKey,
        `{"playerId":"a","requestId":"${requestId}","score":1,"metadata":{"v":${value}}}`,
      ).set("Content-Type", "application/json");
    for (const value of [
      "1e999",
      "-1e999",
      '[1,{"x":1e400}]',
      '{"y":[-1e309]}',
    ]) {
      await raw(`huge-${String(value.length)}`, value).expect(400);
    }
    expect(await count()).toBe(0);

    await raw("was-null", "null").expect(201);
    await raw("was-null", "1e999").expect(400);
    await raw("was-null", "null").expect(200);
    expect(await count()).toBe(1);
  });

  it("B7 같은 요청 ID를 다른 내용으로 쓰면 409이고 처음 기록은 그대로다", async () => {
    const body = entry("a", 100, { metadata: { level: 1 } });
    await submit(highKey, body).expect(201);

    await submit(highKey, { ...body, score: 101 }).expect(409);
    await submit(highKey, { ...body, playerId: "b" }).expect(409);
    await submit(highKey, { ...body, metadata: { level: 2 } }).expect(409);
    await submit(highKey, { ...body, metadata: undefined }).expect(409);

    await submit(highKey, body).expect(200);
    expect(await count()).toBe(1);
    const response = await rankings(highKey).expect(200);
    expect(response.body).toMatchObject({
      rankings: [{ playerId: "a", score: 100, metadata: { level: 1 } }],
    });
  });

  it("B8 게임 키가 없거나 잘못되면 점수 제출과 랭킹 조회는 401이다", async () => {
    const body = entry("a", 1);
    await server.post("/scores").send(body).expect(401);
    await submit("invalid", body).expect(401);
    await submit(`gcs_${randomBytes(32).toString("base64url")}`, body).expect(
      401,
    );
    await server.get("/rankings").expect(401);
    await rankings("invalid").expect(401);
    expect(await count()).toBe(0);

    // 폐기한 키도 바로 거절한다
    await server
      .delete(`/admin/games/${highId}/key`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(204);
    await submit(highKey, body).expect(401);
    await rankings(highKey).expect(401);
  });
});
