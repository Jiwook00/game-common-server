import { createHash, randomBytes } from "node:crypto";
import type { Server } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Redis } from "ioredis";
import type { Pool } from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { loadConfig } from "../src/config/config";
import { PG_POOL } from "../src/db/database.module";
import { runMigrations } from "../src/db/migrate";
import type { Game } from "../src/games/game";
import { GameKeyCache } from "../src/games/game-key-cache";
import { clearRankingKeys, redisUrl, unreachable } from "./support/services";
import { createTestDatabase, type TestDatabase } from "./support/test-database";

const adminToken = randomBytes(32).toString("hex");
const origin = "https://pizza.example";
const game: Game = {
  id: "pizza",
  name: "피자 게임",
  scoreOrder: "desc",
  maxScore: 100,
  allowedOrigins: [origin],
};

function cacheKey(gameKey: string): string {
  return `gcs:game-keys:${createHash("sha256").update(gameKey).digest("hex")}`;
}

describe("게임 키 Redis 캐시", () => {
  let database: TestDatabase | undefined;
  let app: INestApplication | undefined;
  const redis = new Redis(redisUrl);

  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      app = undefined;
      await database?.drop();
      database = undefined;
    }
  });

  beforeAll(async () => {
    await redis.ping();
  });

  afterAll(() => {
    redis.disconnect();
  });

  async function start(redisAddress = redisUrl) {
    await clearRankingKeys(game.id);
    database = await createTestDatabase();
    await runMigrations(database.url);
    const module = await Test.createTestingModule({
      imports: [
        AppModule.forRoot(
          loadConfig({
            DATABASE_URL: database.url,
            REDIS_URL: redisAddress,
            ADMIN_TOKEN: adminToken,
          }),
        ),
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
    const server = request(app.getHttpServer() as Server);
    const admin = (action: request.Test) =>
      action.set("Authorization", `Bearer ${adminToken}`);
    const register = async (): Promise<string> => {
      const response = await admin(server.post("/admin/games"))
        .send(game)
        .expect(201);
      const { gameKey } = response.body as { gameKey: string };
      return gameKey;
    };
    const getGame = (key: string) =>
      server.get(`/games/${game.id}`).set("X-Game-Key", key);
    return {
      server,
      admin,
      register,
      getGame,
      pool: app.get<Pool>(PG_POOL),
      cache: app.get(GameKeyCache),
    };
  }

  it("E5 키를 확인한 게임을 60초 동안 캐시하고 다음 요청은 DB를 다시 읽지 않는다", async () => {
    const { register, getGame, pool } = await start();
    const key = await register();
    await getGame(key).expect(200, game);

    const cached = await redis.get(cacheKey(key));
    expect(JSON.parse(cached ?? "null")).toEqual(game);
    const ttl = await redis.ttl(cacheKey(key));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);

    // 관리자 API를 거치지 않고 DB만 바꾸면 캐시가 남아 있는 동안 옛 값을 쓴다
    await pool.query("UPDATE games SET name = '바뀐 이름' WHERE id = $1", [
      game.id,
    ]);
    await getGame(key).expect(200, game);
  });

  it("E6 키를 폐기하면 캐시에 남아 있어도 바로 401이고, 늦게 도착한 캐시 쓰기도 막는다", async () => {
    const { register, getGame, admin, server, cache } = await start();
    const key = await register();
    await getGame(key).expect(200);
    expect(await redis.exists(cacheKey(key))).toBe(1);

    await admin(server.delete(`/admin/games/${game.id}/key`)).expect(204);
    await getGame(key).expect(401);

    // 폐기 직전에 DB를 읽은 요청이 폐기 뒤에 캐시를 채우려 한다
    await cache.fill(createHash("sha256").update(key).digest("hex"), game);
    await getGame(key).expect(401);
  });

  it("E6 키를 재발급하면 캐시에 남아 있던 이전 키도 바로 401이다", async () => {
    const { register, getGame, admin, server, cache } = await start();
    const original = await register();
    await getGame(original).expect(200);

    const rotated = await admin(
      server.post(`/admin/games/${game.id}/key`),
    ).expect(201);
    const { gameKey: current } = rotated.body as { gameKey: string };
    await getGame(original).expect(401);
    await cache.fill(createHash("sha256").update(original).digest("hex"), game);
    await getGame(original).expect(401);
    await getGame(current).expect(200, game);
  });

  it("E7 허용 출처를 바꾸면 캐시가 있어도 다음 요청부터 새 설정을 쓴다", async () => {
    const { register, getGame, admin, server, cache } = await start();
    const key = await register();
    const after = "https://new-pizza.example";
    const rankings = (from: string) =>
      server.get("/rankings").set("X-Game-Key", key).set("Origin", from);
    await rankings(origin).expect(200);
    await getGame(key).expect(200, game);

    await admin(server.patch(`/admin/games/${game.id}/allowed-origins`))
      .send({ allowedOrigins: [after] })
      .expect(200);
    await rankings(origin).expect(403);
    await rankings(after).expect(200);

    // 바뀌기 전 설정을 읽은 요청이 늦게 캐시를 채워도 새 설정이 유지된다
    await cache.fill(createHash("sha256").update(key).digest("hex"), game);
    await rankings(origin).expect(403);
    await getGame(key).expect(200, { ...game, allowedOrigins: [after] });
  });

  it("E8 Redis에 연결할 수 없어도 키 확인과 폐기는 DB로 동작한다", async () => {
    const { register, getGame, admin, server } = await start(
      await unreachable(redisUrl),
    );
    const key = await register();
    await getGame(key).expect(200, game);
    await getGame(`gcs_${randomBytes(32).toString("base64url")}`).expect(401);

    await admin(server.delete(`/admin/games/${game.id}/key`)).expect(204);
    await getGame(key).expect(401);
  });

  it("E9 등록되지 않은 키는 캐시하지 않는다", async () => {
    const { register, getGame } = await start();
    await register();
    const wrong = `gcs_${randomBytes(32).toString("base64url")}`;
    await getGame(wrong).expect(401);
    await getGame(wrong).expect(401);
    expect(await redis.exists(cacheKey(wrong))).toBe(0);
  });
});
