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
import { redisUrl } from "./support/services";
import { createTestDatabase, type TestDatabase } from "./support/test-database";

const game = {
  id: "pizza",
  name: "피자 게임",
  scoreOrder: "desc",
  maxScore: 100,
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

describe("A 게임 등록과 키 발급", () => {
  let database: TestDatabase | undefined;
  let app: INestApplication | undefined;
  let server: ReturnType<typeof request>;
  let pool: Pool;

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
});
