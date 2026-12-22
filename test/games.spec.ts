import { createHash, randomBytes } from "node:crypto";
import type { Server } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { Pool } from "pg";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { loadConfig } from "../src/config/config";
import { PG_POOL } from "../src/db/database.module";
import { runMigrations } from "../src/db/migrate";
import { clearRankingKeys, redisUrl } from "./support/services";
import { createTestDatabase, type TestDatabase } from "./support/test-database";

const game = {
  id: "pizza",
  name: "피자 게임",
  scoreOrder: "desc",
  maxScore: 100,
  allowedOrigins: [],
  sessionMinMs: null,
};
const other = { ...game, id: "race", name: "레이스", scoreOrder: "asc" };
const adminPath = "/admin/games";
const keyPath = `${adminPath}/${game.id}/key`;
const adminToken = randomBytes(32).toString("hex");

function readKey(body: unknown): string {
  if (
    typeof body !== "object" ||
    body === null ||
    !("gameKey" in body) ||
    typeof body.gameKey !== "string"
  ) {
    throw new Error("응답에 게임 키가 없다");
  }
  expect(body.gameKey).toMatch(/^gcs_[A-Za-z0-9_-]{43}$/);
  return body.gameKey;
}

describe("게임 등록과 키 발급, 브라우저 연결", () => {
  let database: TestDatabase | undefined;
  let app: INestApplication | undefined;
  let server: ReturnType<typeof request>;
  let pool: Pool;

  beforeEach(async () => {
    await clearRankingKeys(game.id, other.id);
    database = await createTestDatabase();
    await runMigrations(database.url);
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
    app = module.createNestApplication();
    await app.init();
    server = request(app.getHttpServer() as Server);
    pool = app.get<Pool>(PG_POOL);
  });

  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      app = undefined;
      await database?.drop();
      database = undefined;
    }
  });

  function admin(action: request.Test): request.Test {
    return action.set("Authorization", `Bearer ${adminToken}`);
  }

  async function register(input = game): Promise<string> {
    const response = await admin(server.post(adminPath))
      .send(input)
      .expect(201);
    expect(response.headers).toHaveProperty("cache-control", "no-store");
    const gameKey = readKey(response.body);
    expect(response.body).toEqual({ ...input, gameKey });
    return gameKey;
  }

  function getGame(id: string, key?: string): request.Test {
    const action = server.get(`/games/${id}`);
    return key === undefined ? action : action.set("X-Game-Key", key);
  }

  it("A6 등록은 배열이나 없는 본문을 기존 오류로 거절하고 추가 필드는 무시한다", async () => {
    const error = {
      statusCode: 400,
      error: "Bad Request",
      message: "게임 정보를 JSON 객체로 보내야 한다",
    };
    await admin(server.post(adminPath)).send([game]).expect(400, error);
    await admin(server.post(adminPath)).send([]).expect(400, error);
    await admin(server.post(adminPath)).expect(400, error);
    await admin(server.post(adminPath)).type("json").send("null").expect(400);
    const response = await admin(server.post(adminPath))
      .send({ ...game, extra: true })
      .expect(201);
    expect(response.body).not.toHaveProperty("extra");
  });

  it("A1 등록과 재발급 응답에만 원문을 주고 DB에는 최신 해시만 남긴다", async () => {
    const first = await register();
    const assertStored = async (key: string) => {
      const { rows } = await pool.query("SELECT * FROM games");
      expect(rows).toEqual([
        {
          id: game.id,
          name: game.name,
          score_order: game.scoreOrder,
          max_score: game.maxScore,
          allowed_origins: [],
          last_score_id: null,
          session_min_ms: null,
          moderation_revision: null,
          flag_min_duration_ms: null,
          flag_max_score_percent: null,
          key_hash: createHash("sha256").update(key).digest("hex"),
        },
      ]);
    };
    await assertStored(first);

    const rotated = await admin(server.post(keyPath)).expect(201);
    expect(rotated.headers).toHaveProperty("cache-control", "no-store");
    const second = readKey(rotated.body);
    expect(second).not.toBe(first);
    await assertStored(second);
    await admin(server.get(adminPath)).expect(200, [game]);
    await getGame(game.id, second).expect(200, game);
  });

  it("A2 키 누락·잘못된 형식·등록되지 않은 키는 401이다", async () => {
    const key = await register();
    await getGame(game.id).expect(401);
    await getGame(game.id, "invalid").expect(401);
    await getGame(
      game.id,
      `gcs_${randomBytes(32).toString("base64url")}`,
    ).expect(401);
    await getGame(game.id, key).expect(200, game);
  });

  it("A3 재발급과 폐기는 이전에 인증했던 키도 바로 거절한다", async () => {
    const original = await register();
    await getGame(game.id, original).expect(200);

    const rotated = await admin(server.post(keyPath)).expect(201);
    const current = readKey(rotated.body);
    await getGame(game.id, original).expect(401);
    await getGame(game.id, current).expect(200);

    await admin(server.delete(keyPath)).expect(204);
    await getGame(game.id, current).expect(401);
    await admin(server.delete(keyPath)).expect(204);

    const restored = await admin(server.post(keyPath)).expect(201);
    await getGame(game.id, readKey(restored.body)).expect(200, game);
    await getGame(game.id, current).expect(401);
  });

  it("A4 게임 A의 키로 게임 B의 설정을 읽거나 키를 변경할 수 없다", async () => {
    const a = await register();
    const b = await register(other);
    const bKeyPath = `${adminPath}/${other.id}/key`;

    await getGame(other.id, a).expect(403);
    await server
      .post(bKeyPath)
      .set("X-Game-Key", a)
      .set("Authorization", `Bearer ${a}`)
      .expect(401);
    await server
      .delete(bKeyPath)
      .set("X-Game-Key", a)
      .set("Authorization", `Bearer ${a}`)
      .expect(401);
    await getGame(other.id, b).expect(200, other);
    await getGame(game.id, a).expect(200, game);
  });

  it("A5 관리자 토큰이 없거나 잘못되면 모든 관리자 API가 401이다", async () => {
    const wrong = `Bearer ${randomBytes(32).toString("hex")}`;
    await server.post(adminPath).send(game).expect(401);
    await server.get(adminPath).expect(401);
    await server.post(keyPath).expect(401);
    await server.delete(keyPath).expect(401);
    await server.get(adminPath).set("Authorization", wrong).expect(401);
    await admin(server.get(adminPath)).expect(200, []);
  });

  it("A6 랭킹 설정을 검증하고 등록한 게임의 설정을 보존한다", async () => {
    for (const input of [
      { ...game, scoreOrder: "sideways" },
      { ...game, maxScore: -1 },
      { ...game, maxScore: 1.5 },
      { ...game, maxScore: "100" },
      { ...game, maxScore: 2 ** 31 },
      { id: game.id, name: game.name },
    ]) {
      await admin(server.post(adminPath)).send(input).expect(400);
    }
    const key = await register(other);
    await admin(server.post(adminPath)).send(other).expect(409);
    await getGame(other.id, key).expect(200, other);
  });

  it.each([
    ["/scores", "POST"],
    ["/rankings", "GET"],
  ])("D4 %s 사전 요청은 임의 출처와 키 없이 통과한다", async (path, method) => {
    const response = await server
      .options(path)
      .set("Origin", "https://unregistered.example")
      .set("Access-Control-Request-Method", method)
      .set("Access-Control-Request-Headers", "content-type,x-game-key")
      .expect(204)
      .expect("Access-Control-Allow-Origin", "*")
      .expect("Access-Control-Allow-Methods", method)
      .expect("Access-Control-Allow-Headers", "Content-Type, X-Game-Key");
    expect(response.headers).not.toHaveProperty(
      "access-control-allow-credentials",
    );
  });

  it("D5 키의 게임에 등록된 출처만 점수 제출과 랭킹 조회를 허용한다", async () => {
    const allowed = "https://pizza.example";
    const pizza = readKey(
      (
        await admin(server.post(adminPath))
          .send({ ...game, allowedOrigins: [allowed] })
          .expect(201)
      ).body,
    );
    const raceResponse = await admin(server.post(adminPath))
      .send({
        id: other.id,
        name: other.name,
        scoreOrder: other.scoreOrder,
        maxScore: other.maxScore,
      })
      .expect(201);
    const race = readKey(raceResponse.body);
    expect(raceResponse.body).toEqual({ ...other, gameKey: race });
    const score = { playerId: "player-1", requestId: "first", score: 10 };
    const submit = (key: string, origin: string) =>
      server
        .post("/scores")
        .set("X-Game-Key", key)
        .set("Origin", origin)
        .send(score);
    const rankings = (key: string, origin: string) =>
      server.get("/rankings").set("X-Game-Key", key).set("Origin", origin);

    for (const origin of [
      "https://race.example",
      "https://pizza.example:8443",
      "null",
    ]) {
      const denied = await submit(pizza, origin).expect(403);
      expect(denied.headers).not.toHaveProperty("access-control-allow-origin");
      await rankings(pizza, origin).expect(403);
    }
    await submit(race, allowed).expect(403);
    await rankings(race, allowed).expect(403);
    await server.get("/rankings").set("Origin", allowed).expect(401);

    // 거절된 제출이 기록되지 않았으므로 같은 요청 ID로 처음 저장된다.
    await submit(pizza, allowed)
      .expect(201)
      .expect("Access-Control-Allow-Origin", allowed)
      .expect("Vary", /\bOrigin\b/i);
    const response = await rankings(pizza, allowed)
      .expect(200)
      .expect("Access-Control-Allow-Origin", allowed);
    expect(response.headers).not.toHaveProperty(
      "access-control-allow-credentials",
    );
    const cli = await server
      .get("/rankings")
      .set("X-Game-Key", race)
      .expect(200);
    expect(cli.headers).not.toHaveProperty("access-control-allow-origin");
  });

  it("D6 관리자 API로 출처를 교체하거나 비우면 같은 키의 다음 요청에 반영된다", async () => {
    const before = "https://pizza.example";
    const after = "http://localhost:5173";
    const settingsPath = `${adminPath}/${game.id}/allowed-origins`;
    const registered = await admin(server.post(adminPath))
      .send({ ...game, allowedOrigins: ["https://PIZZA.example:443"] })
      .expect(201);
    const key = readKey(registered.body);
    expect(registered.body).toEqual({
      ...game,
      allowedOrigins: [before],
      gameKey: key,
    });
    const rankings = (origin: string) =>
      server.get("/rankings").set("X-Game-Key", key).set("Origin", origin);

    await rankings(before).expect(200);
    await rankings(after).expect(403);
    await server
      .patch(settingsPath)
      .send({ allowedOrigins: [after] })
      .expect(401);
    await admin(server.patch(`${adminPath}/missing/allowed-origins`))
      .send({ allowedOrigins: [after] })
      .expect(404);
    await admin(server.patch(settingsPath))
      .send({ allowedOrigins: [after] })
      .expect(200, { ...game, allowedOrigins: [after] });
    await admin(server.get(adminPath)).expect(200, [
      { ...game, allowedOrigins: [after] },
    ]);
    await rankings(before).expect(403);
    await rankings(after)
      .expect(200)
      .expect("Access-Control-Allow-Origin", after);
    await admin(server.patch(settingsPath))
      .send({ allowedOrigins: [] })
      .expect(200);
    await rankings(after).expect(403);
  });

  it("D6 등록·수정에서 HTTP(S) 출처 목록 형식이 틀리면 400이다", async () => {
    const key = await register();
    for (const allowedOrigins of [
      "https://pizza.example",
      null,
      [1],
      ["null"],
      ["pizza.example"],
      ["ftp://pizza.example"],
      ["https://pizza.example/"],
      ["https://pizza.example/path"],
      ["https://pizza.example?search"],
      ["https://pizza.example#fragment"],
      ["https://user@pizza.example"],
      ["https://*.example"],
      ["https://＊.example"],
      ["https://pizza.example:65536"],
      ["https://pizza.example:"],
    ]) {
      await admin(server.post(adminPath))
        .send({ ...other, allowedOrigins })
        .expect(400);
      await admin(server.patch(`${adminPath}/${game.id}/allowed-origins`))
        .send({ allowedOrigins })
        .expect(400);
    }
    await admin(server.patch(`${adminPath}/${game.id}/allowed-origins`))
      .send({})
      .expect(400);
    await getGame(game.id, key).expect(200, game);
  });

  it("D7 관리자 API의 사전 요청과 실제 응답에는 CORS 헤더가 없다", async () => {
    const origin = "https://pizza.example";
    const path = `${adminPath}/${game.id}/allowed-origins`;
    for (const [route, method] of [
      [adminPath, "POST"],
      [path, "PATCH"],
    ] as const) {
      const preflight = await server
        .options(route)
        .set("Origin", origin)
        .set("Access-Control-Request-Method", method)
        .set("Access-Control-Request-Headers", "authorization,content-type");
      expect(
        Object.keys(preflight.headers).filter((name) =>
          name.startsWith("access-control-"),
        ),
      ).toEqual([]);
    }
    const registered = await admin(server.post(adminPath))
      .set("Origin", origin)
      .send({ ...game, allowedOrigins: [origin] })
      .expect(201);
    const updated = await admin(server.patch(path))
      .set("Origin", origin)
      .send({ allowedOrigins: [origin] })
      .expect(200);
    for (const response of [registered, updated]) {
      expect(
        Object.keys(response.headers).filter((name) =>
          name.startsWith("access-control-"),
        ),
      ).toEqual([]);
    }
  });
});
