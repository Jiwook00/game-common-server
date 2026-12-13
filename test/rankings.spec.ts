import { randomBytes } from "node:crypto";
import type { Server } from "node:http";
import { Logger } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { sql } from "drizzle-orm";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModule } from "../src/app.module";
import { loadConfig } from "../src/config/config";
import { DATABASE, PG_POOL, type Database } from "../src/db/database.module";
import { runMigrations } from "../src/db/migrate";
import { GamesService } from "../src/games/games.service";
import { REDIS } from "../src/redis/redis.module";
import {
  latestRecordId,
  rankedRecordEntries,
} from "../src/scores/ranking-records";
import { RankingsService } from "../src/scores/rankings.service";
import type { INestApplication } from "@nestjs/common";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { redisUrl, unreachable } from "./support/services";
import { createTestDatabase } from "./support/test-database";

const adminToken = randomBytes(32).toString("hex");

interface RunningApp {
  app: INestApplication;
  request: ReturnType<typeof request>;
  pool: Pool;
  redis: Redis;
}

describe("C Redis 랭킹", () => {
  const apps: RunningApp[] = [];
  const gameIds: string[] = [];
  let database: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
  let api: Awaited<ReturnType<typeof start>>;

  beforeEach(async () => {
    database = await createTestDatabase();
    await runMigrations(database.url);
    api = await start(redisUrl);
    await api.redis.ping();
  });

  afterEach(async () => {
    try {
      for (const id of gameIds.splice(0)) {
        await api.redis.del(...keys(id));
      }
    } finally {
      try {
        await Promise.all(apps.splice(0).map(({ app }) => app.close()));
      } finally {
        await database?.drop();
        database = undefined;
      }
    }
  });

  async function start(url: string): Promise<RunningApp> {
    if (database === undefined) throw new Error("테스트 DB를 만들지 못했다");
    const module = await Test.createTestingModule({
      imports: [
        AppModule.forRoot(
          loadConfig({
            DATABASE_URL: database.url,
            REDIS_URL: url,
            ADMIN_TOKEN: adminToken,
          }),
        ),
      ],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    const result = {
      app,
      request: request(app.getHttpServer() as Server),
      redis: app.get<Redis>(REDIS),
      pool: app.get<Pool>(PG_POOL),
    };
    apps.push(result);
    return result;
  }

  function keys(id: string) {
    return [
      `gcs:rankings:{${id}}:order`,
      `gcs:rankings:{${id}}:players`,
    ] as const;
  }

  async function register(scoreOrder: "asc" | "desc") {
    const id = `ranking-${randomBytes(8).toString("hex")}`;
    gameIds.push(id);
    const response = await api.request
      .post("/admin/games")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ id, name: id, scoreOrder, maxScore: 2_147_483_647 })
      .expect(201);
    return { id, key: (response.body as { gameKey: string }).gameKey };
  }

  function submit(key: string, playerId: string, score: number, service = api) {
    return service.request
      .post("/scores")
      .set("X-Game-Key", key)
      .send({
        playerId,
        score,
        metadata: { score },
        requestId: randomBytes(8).toString("hex"),
      })
      .expect(201);
  }

  function rankings(key: string, query = "", service = api) {
    return service.request
      .get(`/rankings${query}`)
      .set("X-Game-Key", key)
      .expect(200);
  }

  it.each(["asc", "desc"] as const)(
    "C1 %s Top 10이 PostgreSQL 기준과 같고 게임별로 격리된다",
    async (direction) => {
      const game = await register(direction);
      const other = await register(direction);
      await submit(other.key, "p0", 42);
      for (let index = 0; index < 12; index += 1) {
        await submit(
          game.key,
          `p${String(index)}`,
          index < 2 ? 2_147_483_647 : index,
        );
      }
      await submit(game.key, "p0", 0);

      const { rows } = await api.pool.query(
        `SELECT row_number() OVER (ORDER BY score ${direction}, id)::int AS rank,
              player_id AS "playerId", score, metadata
       FROM (
         SELECT DISTINCT ON (player_id) id, player_id, score, metadata
         FROM scores WHERE game_id = $1
         ORDER BY player_id, score ${direction}, id
       ) best ORDER BY rank LIMIT 10`,
        [game.id],
      );
      expect(await api.redis.zcard(keys(game.id)[0])).toBe(12);
      expect((await rankings(game.key)).body).toEqual({ rankings: rows });
      expect((await rankings(other.key)).body).toEqual({
        rankings: [
          { rank: 1, playerId: "p0", score: 42, metadata: { score: 42 } },
        ],
      });
    },
  );

  it("C2 Top N 밖의 내 순위와 최고 기록을 반환한다", async () => {
    const { key, id } = await register("desc");
    await submit(key, "top", 30);
    await submit(key, "player:me", 20);
    await submit(key, "player:me", 10);
    expect(await api.redis.zcard(keys(id)[0])).toBe(2);

    expect((await rankings(key, "?limit=1&playerId=player:me")).body).toEqual({
      rankings: [
        { rank: 1, playerId: "top", score: 30, metadata: { score: 30 } },
      ],
      me: {
        rank: 2,
        playerId: "player:me",
        score: 20,
        metadata: { score: 20 },
      },
    });
  });

  it.each(["asc", "desc"] as const)(
    "C3 %s 동점은 기록 ID 순이고 동시 제출에도 플레이어당 순위가 하나다",
    async (direction) => {
      const { id, key } = await register(direction);
      await api.pool.query(
        "ALTER TABLE scores ALTER COLUMN id RESTART WITH 9007199254740992",
      );
      await submit(key, "a", direction === "asc" ? 200 : 0);
      await submit(key, "z", 100);
      await Promise.all([submit(key, "a", 100), submit(key, "z", 100)]);
      expect((await rankings(key)).body).toEqual({
        rankings: [
          { rank: 1, playerId: "z", score: 100, metadata: { score: 100 } },
          { rank: 2, playerId: "a", score: 100, metadata: { score: 100 } },
        ],
      });
      expect(await api.redis.zrange(keys(id)[0], 0, -1)).toEqual([
        "0009007199254740993",
        expect.stringMatching(/^000900719925474099[45]$/),
      ]);
    },
  );

  it("E14 새 게임의 랭킹은 통계가 오래되어도 복합 인덱스와 기록 기본 키로 읽는다", async () => {
    const other = await register("desc");
    const game = await register("desc");
    const db = api.app.get<Database>(DATABASE);
    const seed = (id: string) =>
      api.pool.query<{ id: string }>(
        `
      INSERT INTO scores (game_id, player_id, request_id, score)
      SELECT $1, 'p' || i, 'r' || i, i FROM generate_series(1, 5000) AS i
      RETURNING id::text
    `,
        [id],
      );
    await seed(other.id);
    await api.pool.query("ANALYZE scores");
    const { rows: records } = await seed(game.id);
    const ids = records.slice(0, 10).map(({ id }) => id);

    const explain = async (query: ReturnType<typeof sql>) => {
      const { rows } = await db.execute<{ "QUERY PLAN": string }>(
        sql`EXPLAIN (ANALYZE, COSTS OFF) ${query}`,
      );
      return rows.map((row) => row["QUERY PLAN"]).join("\n");
    };
    const revision = sql`SELECT ${latestRecordId(game.id)} AS revision`;
    const plan = await explain(revision);
    expect(plan).toMatch(/Index Only Scan Backward using scores_game_id_idx/);
    expect(plan).toContain("Index Cond: (game_id <=");
    expect(
      (await db.execute<{ revision: string }>(revision)).rows[0]?.revision,
    ).toBe(records.at(-1)?.id);

    const entries = rankedRecordEntries(game.id, ids);
    const entriesPlan = await explain(entries);
    expect(entriesPlan).toContain("using scores_pkey");
    expect(entriesPlan).not.toContain("using scores_game");
    expect((await db.execute(entries)).rows).toHaveLength(ids.length);
    expect(
      (await db.execute(rankedRecordEntries(other.id, ids))).rows,
    ).toHaveLength(0);
  });

  it.each([false, true])(
    "E15 캐시 %s 상태에서 DB 조회가 실패하면 Redis 폴백 경고 없이 503이다",
    async (cacheMiss) => {
      const { id, key } = await register("desc");
      await submit(key, "a", 10).expect(201);
      if (cacheMiss) await api.redis.del(...keys(id));
      await api.pool.query(
        "ALTER TABLE scores RENAME COLUMN metadata TO unavailable",
      );
      const warn = vi.spyOn(Logger.prototype, "warn");
      try {
        await api.request
          .get("/rankings")
          .set("X-Game-Key", key)
          .expect("Retry-After", "1")
          .expect(503);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining("PostgreSQL 랭킹 조회 실패"),
        );
        expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("Redis"));
      } finally {
        warn.mockRestore();
      }
    },
  );

  it("E15 연결된 Redis의 랭킹 명령이 실패하면 PostgreSQL로 조회한다", async () => {
    const { id, key } = await register("desc");
    await submit(key, "a", 10).expect(201);
    await api.redis.set(keys(id)[0], "wrong-type");
    const warn = vi.spyOn(Logger.prototype, "warn");
    try {
      const response = await api.request
        .get("/rankings")
        .set("X-Game-Key", key)
        .expect(200);
      expect(response.body).toMatchObject({
        rankings: [{ playerId: "a", score: 10 }],
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("Redis"));
    } finally {
      warn.mockRestore();
    }
  });

  it("C4 Redis 키를 지운 뒤 DB에서 채우면 같은 랭킹이 나온다", async () => {
    const { key, id } = await register("asc");
    await submit(key, "a", 10);
    await submit(key, "b", 23);
    const query = "?limit=1&playerId=b";
    const before = await rankings(key, query);

    expect(await api.redis.del(...keys(id))).toBe(2);
    expect(await api.redis.zcard(keys(id)[0])).toBe(0);
    const game = await api.app.get(GamesService).findByKey(key);
    if (game === undefined) throw new Error("테스트 게임을 찾지 못했다");
    await api.app.get(RankingsService).rebuild(game);
    expect(await api.redis.zcard(keys(id)[0])).toBe(2);
    expect((await rankings(key, query)).body).toEqual(before.body);

    await api.redis.del(keys(id)[0]);
    expect((await rankings(key, query)).body).toEqual(before.body);
    expect(await api.redis.zcard(keys(id)[0])).toBe(2);
  });

  it("C5 Redis 장애 중 점수가 DB에 남고 연결이 돌아오면 빠진 점수도 반영한다", async () => {
    const { id, key } = await register("desc");
    await submit(key, "before", 10);
    const offline = await start(await unreachable(redisUrl));
    await submit(key, "during", 20, offline);
    expect(await api.redis.zcard(keys(id)[0])).toBe(1);
    const { rows } = await api.pool.query(
      "SELECT score FROM scores ORDER BY id",
    );
    expect(rows).toEqual([{ score: 10 }, { score: 20 }]);
    const fallback = await rankings(key, "?playerId=during", offline);
    expect(fallback.body).toMatchObject({ me: { rank: 1, score: 20 } });
    await submit(key, "after", 30);
    expect((await rankings(key, "?playerId=during")).body).toMatchObject({
      rankings: [
        { playerId: "after" },
        { playerId: "during" },
        { playerId: "before" },
      ],
      me: { rank: 2, score: 20 },
    });
    expect(await api.redis.zcard(keys(id)[0])).toBe(3);
  });
});
