import { createHash, randomBytes } from "node:crypto";
import type { Server } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Redis } from "ioredis";
import type { Pool } from "pg";
import request from "supertest";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AppModule } from "../src/app.module";
import { loadConfig } from "../src/config/config";
import { PG_POOL } from "../src/db/database.module";
import { runMigrations } from "../src/db/migrate";
import type { Game } from "../src/games/game";
import { GameKeyCache } from "../src/games/game-key-cache";
import { REDIS } from "../src/redis/redis.module";
import { clearRankingKeys, redisUrl, unreachable } from "./support/services";
import { startTcpProxy, type TcpProxy } from "./support/tcp-proxy";
import { createTestDatabase, type TestDatabase } from "./support/test-database";

const adminToken = randomBytes(32).toString("hex");
const origin = "https://pizza.example";
const game: Game = {
  id: "pizza",
  name: "피자 게임",
  scoreOrder: "desc",
  maxScore: 100,
  allowedOrigins: [origin],
  sessionMinMs: null,
};

function keyHash(gameKey: string): string {
  return createHash("sha256").update(gameKey).digest("hex");
}

function cacheKey(gameKey: string): string {
  return `gcs:game-keys:${keyHash(gameKey)}`;
}

const epochKey = "gcs:game-key-epoch";

async function waitUntil(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("조건을 기다리다 시간이 지났다");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("게임 키 Redis 캐시", () => {
  let database: TestDatabase | undefined;
  let app: INestApplication | undefined;
  let proxy: TcpProxy | undefined;
  const redis = new Redis(redisUrl);

  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      app = undefined;
      await proxy?.close();
      proxy = undefined;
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
      serverRedis: app.get<Redis>(REDIS),
    };
  }

  it("E5 키를 확인한 게임을 60초 동안 캐시하고 다음 요청은 DB를 다시 읽지 않는다", async () => {
    const { register, getGame, pool } = await start();
    const key = await register();
    await getGame(key).expect(200, game);

    const cached = await redis.get(cacheKey(key));
    expect(JSON.parse(cached ?? "null")).toEqual({
      epoch: await redis.get(epochKey),
      game,
    });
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
    // 폐기 직전에 캐시를 본 요청이 있다
    const { epoch } = await cache.read(keyHash(key));

    await admin(server.delete(`/admin/games/${game.id}/key`)).expect(204);
    await getGame(key).expect(401);

    // 그 요청이 폐기 전에 DB를 읽고, 폐기 뒤에 캐시를 채우려 한다
    expect(epoch).toBeDefined();
    await cache.fill(keyHash(key), game, epoch ?? "");
    await getGame(key).expect(401);
  });

  it("E6 키를 재발급하면 캐시에 남아 있던 이전 키도 바로 401이다", async () => {
    const { register, getGame, admin, server, cache } = await start();
    const original = await register();
    await getGame(original).expect(200);
    const { epoch } = await cache.read(keyHash(original));

    const rotated = await admin(
      server.post(`/admin/games/${game.id}/key`),
    ).expect(201);
    const { gameKey: current } = rotated.body as { gameKey: string };
    await getGame(original).expect(401);
    await cache.fill(keyHash(original), game, epoch ?? "");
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
    const { epoch } = await cache.read(keyHash(key));

    await admin(server.patch(`/admin/games/${game.id}/allowed-origins`))
      .send({ allowedOrigins: [after] })
      .expect(200);
    await rankings(origin).expect(403);
    await rankings(after).expect(200);

    // 바뀌기 전 설정을 읽은 요청이 늦게 캐시를 채워도 새 설정이 유지된다
    await getGame(key).expect(200, { ...game, allowedOrigins: [after] });
    const current = await redis.get(cacheKey(key));
    await cache.fill(keyHash(key), game, epoch ?? "");
    // 늦은 옛 세대 쓰기는 이미 채운 현재 항목을 덮지 못한다
    expect(await redis.get(cacheKey(key))).toBe(current);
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

  it("E6 폐기와 동시에 들어온 요청이 캐시를 채워도 폐기 뒤 요청은 모두 401이다", async () => {
    const { register, getGame, admin, server } = await start();
    const key = await register();
    const during = Array.from({ length: 30 }, () => getGame(key).then());
    await admin(server.delete(`/admin/games/${game.id}/key`)).expect(204);
    await Promise.all(during);
    for (let i = 0; i < 5; i += 1) await getGame(key).expect(401);
  });

  /** 서버가 중계를 거쳐 Redis에 붙게 한다. 끊으면 서버는 Redis에 쓰지 못하고 Redis의 값은 그대로 남는다 */
  async function startBehindProxy() {
    proxy = await startTcpProxy(redisUrl);
    const started = await start(proxy.url);
    const relay = proxy;
    return {
      ...started,
      /** 중계를 끊고 서버가 끊김을 알아챌 때까지 기다린다 */
      cut: async () => {
        relay.cut();
        await waitUntil(() => started.serverRedis.status !== "ready");
      },
      /** 중계를 되살리고 서버가 Redis에 다시 붙을 때까지 기다린다 */
      reconnect: async () => {
        relay.restore();
        await waitUntil(() => started.serverRedis.status === "ready");
      },
    };
  }

  it("E20 폐기를 Redis에 알리지 못하고 Redis가 이전 값을 가진 채 돌아와도 이전 키는 401이다", async () => {
    const { register, getGame, admin, server, cut, reconnect } =
      await startBehindProxy();
    const key = await register();
    await getGame(key).expect(200, game);
    const stale = await redis.mget(epochKey, cacheKey(key));

    await cut();
    await admin(server.delete(`/admin/games/${game.id}/key`)).expect(204);
    await getGame(key).expect(401);

    await reconnect();
    // Redis에는 무효화 전의 캐시가 그대로 있다
    expect(await redis.mget(epochKey, cacheKey(key))).toEqual(stale);
    await getGame(key).expect(401);
    await getGame(key).expect(401);
  });

  it("E20 허용 출처 변경을 Redis에 알리지 못하고 Redis가 돌아와도 옛 출처는 403이다", async () => {
    const { register, getGame, admin, server, cut, reconnect } =
      await startBehindProxy();
    const key = await register();
    const after = "https://new-pizza.example";
    const rankings = (from: string) =>
      server.get("/rankings").set("X-Game-Key", key).set("Origin", from);
    await getGame(key).expect(200, game);

    await cut();
    await admin(server.patch(`/admin/games/${game.id}/allowed-origins`))
      .send({ allowedOrigins: [after] })
      .expect(200);
    await reconnect();
    await rankings(origin).expect(403);
    await rankings(after).expect(200);
    await getGame(key).expect(200, { ...game, allowedOrigins: [after] });
  });

  /** Redis 연결과 읽기는 그대로 두고 SET만 거부한다(실제 Redis ACL). 끝나면 되돌린다 */
  async function withoutRedisWrites(run: () => Promise<void>): Promise<void> {
    await redis.call("ACL", "SETUSER", "default", "-set", "-eval");
    try {
      await run();
    } finally {
      await redis.call("ACL", "SETUSER", "default", "+set", "+eval");
    }
  }

  it("E20 연결과 읽기는 되고 무효화 쓰기만 실패해도 폐기한 키는 바로 401, 옛 출처는 403이다", async () => {
    const { register, getGame, admin, server, serverRedis } = await start();
    const key = await register();
    const after = "https://new-pizza.example";
    const rankings = (from: string) =>
      server.get("/rankings").set("X-Game-Key", key).set("Origin", from);
    await getGame(key).expect(200, game);
    await getGame(key).expect(200, game);

    await withoutRedisWrites(async () => {
      await admin(server.patch(`/admin/games/${game.id}/allowed-origins`))
        .send({ allowedOrigins: [after] })
        .expect(200);
      expect(serverRedis.status).toBe("ready");
      // Redis에는 옛 설정이 현재 세대로 그대로 남아 있다
      const [epoch, entry] = await redis.mget(epochKey, cacheKey(key));
      expect(JSON.parse(entry ?? "null")).toEqual({ epoch, game });
      await rankings(origin).expect(403);
      await rankings(after).expect(200);

      await admin(server.delete(`/admin/games/${game.id}/key`)).expect(204);
      await getGame(key).expect(401);
    });
    await getGame(key).expect(401);
  });

  it("E20 Redis가 끊겼다가 무효화 전 상태로 돌아와도 폐기한 키는 401이다", async () => {
    const { register, getGame, admin, server, cut, reconnect } =
      await startBehindProxy();
    const key = await register();
    await getGame(key).expect(200, game);
    const [epoch, entry] = await redis.mget(epochKey, cacheKey(key));

    await admin(server.delete(`/admin/games/${game.id}/key`)).expect(204);
    await getGame(key).expect(401);

    // 끊긴 사이 Redis가 폐기 전 스냅샷으로 되돌아갔다
    await cut();
    await redis.mset(epochKey, epoch ?? "", cacheKey(key), entry ?? "");
    await redis.expire(cacheKey(key), 60);
    await reconnect();
    await getGame(key).expect(401);
  });

  it("E20 Redis에 다시 쓸 수 있게 되면 캐시를 다시 쓴다", async () => {
    const { register, getGame, admin, server, cut, reconnect, pool } =
      await startBehindProxy();
    const key = await register();
    await cut();
    await admin(server.patch(`/admin/games/${game.id}/allowed-origins`))
      .send({ allowedOrigins: [origin] })
      .expect(200);
    await reconnect();
    await getGame(key).expect(200, game);
    await getGame(key).expect(200, game);
    expect(await redis.exists(cacheKey(key))).toBe(1);

    // 다음 요청은 캐시에서 답한다(DB만 바꾸면 옛 값이 보인다. E5와 같다)
    await pool.query("UPDATE games SET name = '바뀐 이름' WHERE id = $1", [
      game.id,
    ]);
    await getGame(key).expect(200, game);
  });

  it("E20 Redis가 다시 붙은 뒤 동시에 온 요청은 세대를 한 번만 새로 정한다", async () => {
    const { register, getGame, cut, reconnect, serverRedis } =
      await startBehindProxy();
    const key = await register();
    await cut();
    await reconnect();
    const set = vi.spyOn(serverRedis, "set");
    try {
      await Promise.all(
        Array.from({ length: 20 }, () => getGame(key).expect(200, game)),
      );
      const bumps = set.mock.calls.filter(([name]) => name === epochKey);
      expect(bumps).toHaveLength(1);
    } finally {
      set.mockRestore();
    }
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
