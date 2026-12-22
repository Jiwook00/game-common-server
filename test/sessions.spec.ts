import { randomBytes, randomUUID } from "node:crypto";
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
import { REDIS } from "../src/redis/redis.module";
import { signSessionToken } from "../src/sessions/session-token";
import { redisUrl } from "./support/services";
import { createTestDatabase, type TestDatabase } from "./support/test-database";

const adminToken = randomBytes(32).toString("hex");
const secret = randomBytes(32).toString("hex");
const HOUR = 60 * 60 * 1000;

describe("S 판 시작 토큰", () => {
  let database: TestDatabase | undefined;
  let app: NestExpressApplication | undefined;
  let server: ReturnType<typeof request>;
  let pool: Pool;
  let on: { id: string; key: string };
  let off: { id: string; key: string };

  async function boot(
    env: Record<string, string | undefined> = {},
  ): Promise<void> {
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
            ...env,
          }),
        ),
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    await app.init();
    server = request(app.getHttpServer());
    pool = app.get<Pool>(PG_POOL);
    const suffix = randomBytes(6).toString("hex");
    on = await register(`on-${suffix}`, { sessionMinMs: 60_000 });
    off = await register(`off-${suffix}`, {});
  }

  beforeEach(async ({ task }) => {
    await boot(
      task.name.startsWith("S7 ")
        ? { RATE_LIMIT_PER_MINUTE: "2" }
        : task.name.startsWith("S8 ")
          ? { SESSION_TOKEN_SECRET: undefined }
          : {},
    );
  });

  afterEach(async () => {
    try {
      if (app !== undefined) {
        const redis = app.get<Redis>(REDIS);
        try {
          await redis.del(
            ...[on.id, off.id].flatMap((id) => [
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
      await database?.drop();
      database = undefined;
    }
  });

  async function register(
    id: string,
    extra: Record<string, unknown>,
  ): Promise<{ id: string; key: string }> {
    const response = await server
      .post("/admin/games")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        id,
        name: id,
        scoreOrder: "asc",
        maxScore: 10_000,
        allowedOrigins: ["http://localhost:8080"],
        ...extra,
      })
      .expect(201);
    return { id, key: (response.body as { gameKey: string }).gameKey };
  }

  function start(key: string): request.Test {
    return server.post("/sessions").set("X-Game-Key", key);
  }

  function submit(key: string, body: unknown): request.Test {
    return server
      .post("/scores")
      .set("X-Game-Key", key)
      .send(body as object);
  }

  async function count(): Promise<number> {
    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM scores",
    );
    return rows[0]?.n ?? 0;
  }

  /** 시작한 지 `ageMs`가 지난 토큰을 서명해 만든다. 시간을 기다리지 않고 판 시간을 만든다 */
  function aged(
    gameId: string,
    ageMs: number,
    sessionId: string = randomUUID(),
  ): { sessionToken: string; sessionId: string } {
    return {
      sessionId,
      sessionToken: signSessionToken(secret, {
        gameId,
        sessionId,
        startedAt: Date.now() - ageMs,
      }),
    };
  }

  const play = { playerId: "kim", score: 250 };

  it("S3 켠 게임은 잘못된 요청 ID 형식도 판 ID 불일치로 거절한다", async () => {
    const { sessionToken } = aged(on.id, 61_000);
    await submit(on.key, { ...play, sessionToken, requestId: "!" }).expect(
      400,
      {
        statusCode: 400,
        error: "Bad Request",
        message:
          "requestId는 판 시작 토큰의 판 ID와 같아야 한다. 생략해도 된다",
      },
    );
    await submit(on.key, { ...play, score: -1 }).expect(400, {
      statusCode: 400,
      error: "Bad Request",
      message: "sessionToken이 없거나 이 게임의 올바른 토큰이 아니다",
    });
    expect(await count()).toBe(0);
  });

  it("S1 켠 게임이 판을 시작하고 최소 시간이 지난 뒤 제출하면 판 ID로 기록한다", async () => {
    const started = await start(on.key).expect(201);
    const body = started.body as {
      sessionToken: string;
      sessionId: string;
      startedAt: string;
    };
    expect(body.sessionToken).toEqual(expect.any(String));
    expect(Date.parse(body.startedAt)).toBeGreaterThan(Date.now() - 5000);
    expect(started.headers["cache-control"]).toBe("no-store");

    const { sessionToken, sessionId } = aged(on.id, 61_000);
    const saved = await submit(on.key, { ...play, sessionToken }).expect(201);
    expect(saved.body).toMatchObject({ ...play, requestId: sessionId });
    const { rows } = await pool.query<{ request_id: string; elapsed: number }>(
      `SELECT request_id, EXTRACT(EPOCH FROM created_at - session_started_at)::float AS elapsed
       FROM scores`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.request_id).toBe(sessionId);
    expect(rows[0]?.elapsed).toBeGreaterThan(60);
  });

  it("S2 토큰이 없거나 다른 게임·위조·변조한 토큰이면 400이고 기록하지 않는다", async () => {
    const other = await register(`other-${randomBytes(4).toString("hex")}`, {
      sessionMinMs: 1000,
    });
    const foreign = aged(other.id, 61_000).sessionToken;
    const forged = signSessionToken(randomBytes(32).toString("hex"), {
      gameId: on.id,
      sessionId: randomUUID(),
      startedAt: Date.now() - 61_000,
    });
    const good = aged(on.id, 61_000).sessionToken;
    const [head, payload, signature] = good.split(".");
    const tampered = `${head ?? ""}.${Buffer.from(
      JSON.stringify({ g: on.id, s: "x", t: 0 }),
    ).toString("base64url")}.${signature ?? ""}`;
    expect(payload).toBeDefined();

    for (const sessionToken of [
      undefined,
      "",
      123,
      "not-a-token",
      foreign,
      forged,
      tampered,
      `${good}x`,
    ]) {
      await submit(on.key, { ...play, sessionToken }).expect(400);
    }
    expect(await count()).toBe(0);
  });

  it("S3 같은 토큰을 두 번(동시에도) 제출해도 기록은 하나다", async () => {
    const { sessionToken, sessionId } = aged(on.id, 61_000);
    const responses = await Promise.all(
      [0, 1, 2, 3].map(() => submit(on.key, { ...play, sessionToken })),
    );
    expect(responses.map(({ status }) => status).sort()).toEqual([
      200, 200, 200, 201,
    ]);
    expect(
      new Set(responses.map(({ body }) => JSON.stringify(body))).size,
    ).toBe(1);
    expect(await count()).toBe(1);

    // 판 ID와 다른 requestId를 같이 보내면 거절한다. 같은 값이면 받는다
    await submit(on.key, { ...play, sessionToken, requestId: "mine" }).expect(
      400,
    );
    await submit(on.key, {
      ...play,
      sessionToken,
      requestId: sessionId,
    }).expect(200);
    // 같은 토큰에 다른 내용을 실으면 기존 규칙대로 409이고 처음 기록은 그대로다
    await submit(on.key, { ...play, score: 251, sessionToken }).expect(409);
    expect(await count()).toBe(1);
  });

  it("S4 최소 시간 전 제출은 400이고, 시간이 지난 뒤 같은 토큰은 받는다", async () => {
    const early = aged(on.id, 5000);
    const response = await submit(on.key, {
      ...play,
      sessionToken: early.sessionToken,
    }).expect(400);
    expect(JSON.stringify(response.body)).toContain("너무 빨리");
    expect(await count()).toBe(0);

    // 거절은 토큰을 쓰지 않는다. 같은 판 ID의 시작 시각을 앞당겨 서명한 토큰은 최소 시간 뒤라 받는다
    const later = aged(on.id, 61_000, early.sessionId);
    await submit(on.key, { ...play, sessionToken: later.sessionToken }).expect(
      201,
    );
  });

  it("S4 같은 토큰은 최소 시간 직전까지 400이고 정확히 최소 시간부터 받으며, 시계가 뒤로 가도 400이다", async () => {
    const startedAt = Date.now();
    const sessionToken = signSessionToken(secret, {
      gameId: on.id,
      sessionId: "boundary-min",
      startedAt,
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(startedAt - 1);
      await submit(on.key, { ...play, sessionToken }).expect(400);
      vi.setSystemTime(startedAt + 59_999);
      await submit(on.key, { ...play, sessionToken }).expect(400);
      expect(await count()).toBe(0);
      vi.setSystemTime(startedAt + 60_000);
      await submit(on.key, { ...play, sessionToken }).expect(201);
      // 같은 토큰의 재전송은 최소 시간이 지난 뒤라 처음 기록을 돌려준다
      await submit(on.key, { ...play, sessionToken }).expect(200);
    } finally {
      vi.useRealTimers();
    }
    expect(await count()).toBe(1);
  });

  it("S5 같은 토큰은 정확히 1시간까지 받고(재전송 포함) 그 직후부터 400이다", async () => {
    const startedAt = Date.now();
    const sessionToken = signSessionToken(secret, {
      gameId: on.id,
      sessionId: "boundary-max",
      startedAt,
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(startedAt + HOUR - 1);
      await submit(on.key, { ...play, sessionToken }).expect(201);
      vi.setSystemTime(startedAt + HOUR);
      await submit(on.key, { ...play, sessionToken }).expect(200);
      vi.setSystemTime(startedAt + HOUR + 1);
      await submit(on.key, { ...play, sessionToken }).expect(400);
    } finally {
      vi.useRealTimers();
    }
    expect(await count()).toBe(1);
  });

  it("S5 발급한 지 1시간이 넘은 토큰은 400이고 기록하지 않는다", async () => {
    await submit(on.key, {
      ...play,
      sessionToken: aged(on.id, HOUR + 1000).sessionToken,
    }).expect(400);
    await submit(on.key, {
      ...play,
      sessionToken: aged(on.id, HOUR - 60_000).sessionToken,
    }).expect(201);
    expect(await count()).toBe(1);
  });

  it("S6 끈 게임은 토큰 없이 지금처럼 받고, 시작 요청은 404다", async () => {
    await submit(off.key, { ...play, requestId: "plain-1" }).expect(201);
    await submit(off.key, { ...play, requestId: "plain-1" }).expect(200);
    // 보낸 토큰은 보지 않는다
    await submit(off.key, {
      ...play,
      requestId: "plain-2",
      sessionToken: "garbage",
    }).expect(201);
    // requestId는 여전히 필수다
    await submit(off.key, play).expect(400);
    await start(off.key).expect(404);
    expect(await count()).toBe(2);
  });

  it("S7 시작 요청은 키가 없으면 401, 미등록 출처면 403, 한도를 넘으면 429이고 제출과 따로 센다", async () => {
    await server.post("/sessions").expect(401);
    await start(on.key).set("Origin", "https://evil.example").expect(403);
    await start(on.key).set("Origin", "http://localhost:8080").expect(201);
    await start(on.key).expect(201);
    const limited = await start(on.key).expect(429);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);

    // 시작 한도를 다 써도 제출은 받는다
    await submit(on.key, {
      ...play,
      sessionToken: aged(on.id, 61_000).sessionToken,
    }).expect(201);

    const preflight = await server
      .options("/sessions")
      .set("Origin", "http://localhost:8080")
      .expect(204);
    expect(preflight.headers["access-control-allow-methods"]).toBe("POST");
  });

  it("S8 비밀키가 없는 서버에서 켠 게임은 시작·제출이 503이고 끈 게임은 그대로다", async () => {
    await start(on.key).expect(503);
    await submit(on.key, {
      ...play,
      sessionToken: aged(on.id, 61_000).sessionToken,
    }).expect(503);
    await submit(off.key, { ...play, requestId: "plain" }).expect(201);
    expect(await count()).toBe(1);
  });

  it("S9 sessionMinMs는 1~3,600,000의 정수나 null이고 관리자만 바꾼다", async () => {
    for (const sessionMinMs of [0, -1, 1.5, "5", 3_600_001, true]) {
      await server
        .post("/admin/games")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          id: "bad-min",
          name: "x",
          scoreOrder: "asc",
          maxScore: 10,
          sessionMinMs,
        })
        .expect(400);
    }
    const patch = (body: unknown, auth = true): request.Test => {
      const req = server.patch(`/admin/games/${off.id}/session`);
      return (
        auth ? req.set("Authorization", `Bearer ${adminToken}`) : req
      ).send(body as object);
    };
    await patch({ sessionMinMs: 1000 }, false).expect(401);
    await patch({ sessionMinMs: 0 }).expect(400);
    await patch({}).expect(400);
    await server
      .patch("/admin/games/nope/session")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ sessionMinMs: 1000 })
      .expect(404);

    // 키 확인 캐시를 채운 뒤에도 바로 켜지고 꺼진다
    await submit(off.key, { ...play, requestId: "before" }).expect(201);
    const enabled = await patch({ sessionMinMs: 1000 }).expect(200);
    expect(enabled.body).toMatchObject({ id: off.id, sessionMinMs: 1000 });
    await submit(off.key, { ...play, requestId: "after" }).expect(400);
    await start(off.key).expect(201);
    await patch({ sessionMinMs: null }).expect(200);
    await submit(off.key, { ...play, requestId: "after" }).expect(201);
    await start(off.key).expect(404);
  });
});
