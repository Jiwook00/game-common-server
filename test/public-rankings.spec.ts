import { randomBytes } from "node:crypto";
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
import { clearRankingKeys, redisUrl, unreachable } from "./support/services";
import { createTestDatabase, type TestDatabase } from "./support/test-database";

const adminToken = randomBytes(32).toString("hex");

describe("P 첫 화면의 공개 랭킹", () => {
  let database: TestDatabase | undefined;
  let app: INestApplication | undefined;
  let server: ReturnType<typeof request>;
  let reactionId: string;
  let pizzaId: string;
  let reactionKey: string;
  let pizzaKey: string;

  async function createApp(
    databaseUrl: string,
    redis: string,
  ): Promise<INestApplication> {
    const module = await Test.createTestingModule({
      imports: [
        AppModule.forRoot(
          loadConfig({
            DATABASE_URL: databaseUrl,
            REDIS_URL: redis,
            ADMIN_TOKEN: adminToken,
          }),
        ),
      ],
    }).compile();
    const created = module.createNestApplication();
    await created.init();
    return created;
  }

  beforeEach(async () => {
    database = await createTestDatabase();
    await runMigrations(database.url);
    app = await createApp(database.url, redisUrl);
    server = request(app.getHttpServer() as Server);
    const suffix = randomBytes(6).toString("hex");
    reactionId = `reaction-${suffix}`;
    pizzaId = `pizza-${suffix}`;
    reactionKey = await register(reactionId, "반응 속도 게임", "asc");
    pizzaKey = await register(pizzaId, "피자 게임", "desc");
  });

  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      app = undefined;
      await clearRankingKeys(reactionId, pizzaId);
      await database?.drop();
      database = undefined;
    }
  });

  function admin(action: request.Test): request.Test {
    return action.set("Authorization", `Bearer ${adminToken}`);
  }

  async function register(
    id: string,
    name: string,
    scoreOrder: "asc" | "desc",
  ): Promise<string> {
    const response = await admin(server.post("/admin/games"))
      .send({ id, name, scoreOrder, maxScore: 100_000 })
      .expect(201);
    return (response.body as { gameKey: string }).gameKey;
  }

  function publish(
    id: string,
    playerIds: unknown,
    extra: Record<string, unknown> = {},
  ): request.Test {
    return admin(server.put(`/admin/games/${id}/public-rankings`)).send({
      playerIds,
      ...extra,
    });
  }

  let sequence = 0;
  async function submit(
    key: string,
    playerId: string,
    score: number,
    metadata: unknown = { secret: "x" },
  ): Promise<void> {
    sequence += 1;
    await server
      .post("/scores")
      .set("X-Game-Key", key)
      .send({
        playerId,
        score,
        requestId: `req-${String(sequence)}`,
        metadata,
      })
      .expect(201);
  }

  function read(id: string, query = ""): request.Test {
    return server.get(`/public/games/${id}/rankings${query}`);
  }

  it("P1 공개를 켠 게임은 키 없이 Top N과 게임 이름, 마지막 기록 시각을 주고 캐시는 매번 다시 확인하게 한다", async () => {
    await publish(reactionId, "full").expect(200, {
      gameId: reactionId,
      playerIds: "full",
      nameKey: null,
    });
    await submit(reactionKey, "quickfox", 210);
    await submit(reactionKey, "noodle.k", 190);
    await submit(reactionKey, "quickfox", 180);
    await submit(reactionKey, "tab_tab", 300);

    const response = await read(reactionId, "?limit=2").expect(200);
    expect(response.headers).toHaveProperty("cache-control", "no-cache");
    expect(response.headers["etag"]).toEqual(expect.any(String));
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    const body = response.body as { lastRecordAt: string };
    expect(body).toEqual({
      game: { id: reactionId, name: "반응 속도 게임", scoreOrder: "asc" },
      rankings: [
        { rank: 1, playerId: "quickfox", score: 180 },
        { rank: 2, playerId: "noodle.k", score: 190 },
      ],
      lastRecordAt: expect.any(String) as unknown,
    });
    expect(Date.now() - Date.parse(body.lastRecordAt)).toBeLessThan(60_000);

    // 키로 읽은 랭킹과 순서가 같고, 기본 limit은 5다
    const keyed = await server
      .get("/rankings?limit=5")
      .set("X-Game-Key", reactionKey)
      .expect(200);
    const open = await read(reactionId).expect(200);
    expect(
      (open.body as { rankings: { playerId: string }[] }).rankings.map(
        (entry) => entry.playerId,
      ),
    ).toEqual(
      (keyed.body as { rankings: { playerId: string }[] }).rankings.map(
        (entry) => entry.playerId,
      ),
    );
  });

  it("P1 두 게임을 함께 공개해도 각 응답에는 자기 게임의 기록과 시각만 있다", async () => {
    await publish(reactionId, "full").expect(200);
    await publish(pizzaId, "masked").expect(200);
    await submit(pizzaKey, "basil-b", 11_905);
    await submit(reactionKey, "quickfox", 187);
    const reaction = await read(reactionId).expect(200);
    const pizza = await read(pizzaId).expect(200);
    const reactionBody = reaction.body as { lastRecordAt: string };
    const pizzaBody = pizza.body as { lastRecordAt: string };
    expect(reaction.body).toMatchObject({
      game: { id: reactionId },
      rankings: [{ rank: 1, playerId: "quickfox", score: 187 }],
    });
    expect(pizza.body).toMatchObject({
      game: { id: pizzaId },
      rankings: [{ rank: 1, playerId: "ba***", score: 11_905 }],
    });
    expect((reaction.body as { rankings: unknown[] }).rankings).toHaveLength(1);
    expect((pizza.body as { rankings: unknown[] }).rankings).toHaveLength(1);
    // 각 응답의 마지막 기록 시각은 그 게임의 마지막 기록이다
    const pool = app?.get<Pool>(PG_POOL);
    const { rows } = await (pool as Pool).query<{
      game_id: string;
      last: Date;
    }>("SELECT game_id, max(created_at) AS last FROM scores GROUP BY game_id");
    const last = new Map(rows.map((row) => [row.game_id, row.last]));
    expect(reactionBody.lastRecordAt).toBe(last.get(reactionId)?.toISOString());
    expect(pizzaBody.lastRecordAt).toBe(last.get(pizzaId)?.toISOString());
    expect(reactionBody.lastRecordAt).not.toBe(pizzaBody.lastRecordAt);
  });

  it("P1 Redis에 연결할 수 없어도 PostgreSQL 기준으로 같은 공개 응답을 준다", async () => {
    await publish(pizzaId, "masked").expect(200);
    await submit(pizzaKey, "crust_lover", 12_480);
    await submit(pizzaKey, "basil-b", 11_905);
    await submit(pizzaKey, "crust_lover", 9_000);
    const withRedis = await read(pizzaId).expect(200);

    const fallback = await createApp(
      database?.url ?? "",
      await unreachable(redisUrl),
    );
    try {
      const response = await request(fallback.getHttpServer() as Server)
        .get(`/public/games/${pizzaId}/rankings`)
        .expect(200);
      expect(response.body).toEqual(withRedis.body);
      expect((response.body as { rankings: unknown }).rankings).toEqual([
        { rank: 1, playerId: "cr***", score: 12_480 },
        { rank: 2, playerId: "ba***", score: 11_905 },
      ]);
    } finally {
      await fallback.close();
    }
  });

  it("P1 기록이 없으면 빈 랭킹과 null 시각을 준다", async () => {
    await publish(pizzaId, "masked").expect(200);
    await read(pizzaId).expect(200, {
      game: { id: pizzaId, name: "피자 게임", scoreOrder: "desc" },
      rankings: [],
      lastRecordAt: null,
    });
  });

  it("P2 공개를 켜지 않았거나 끈 게임, 등록되지 않은 게임은 404다", async () => {
    await submit(pizzaKey, "basil-b", 900);
    await read(pizzaId).expect(404);
    await read("no-such-game").expect(404);
    await read("Bad_ID!").expect(404);

    await publish(pizzaId, "masked").expect(200);
    const open = await read(pizzaId).expect(200);
    await admin(
      server.delete(`/admin/games/${pizzaId}/public-rankings`),
    ).expect(204);
    await read(pizzaId).expect(404);
    // 직전 응답의 ETag로 다시 확인해도 304가 아니라 404다(캐시를 다시 쓰지 않는다)
    await read(pizzaId)
      .set("If-None-Match", String(open.headers["etag"]))
      .expect(404);
    await admin(
      server.delete(`/admin/games/${pizzaId}/public-rankings`),
    ).expect(204);
  });

  it("P3 limit은 1~10이고 넘으면 400이다", async () => {
    await publish(reactionId, "full").expect(200);
    for (let index = 0; index < 12; index += 1) {
      await submit(reactionKey, `p${String(index)}`, 100 + index);
    }
    const ten = await read(reactionId, "?limit=10&utm=1").expect(200);
    expect((ten.body as { rankings: unknown[] }).rankings).toHaveLength(10);
    const five = await read(reactionId).expect(200);
    expect((five.body as { rankings: unknown[] }).rankings).toHaveLength(5);
    for (const limit of ["0", "11", "abc", "-1", "1e1"]) {
      await read(reactionId, `?limit=${limit}`).expect(400, {
        statusCode: 400,
        error: "Bad Request",
        message: "limit은 1~10 사이의 정수여야 한다",
      });
    }
  });

  it("P4 닉네임 표시 방식은 게임마다 정하고, 바꾸면 다음 요청부터 적용한다", async () => {
    await submit(pizzaKey, "crust_lover", 12_480);
    await submit(pizzaKey, "ab", 11_000);
    await submit(pizzaKey, "z", 10_000);
    await submit(pizzaKey, "abc", 9_000);

    // 짧은 닉네임도 적어도 한 글자는 가린다: 1자는 모두, 2자는 뒤 한 글자, 3자 이상은 앞 2글자만 남긴다
    await publish(pizzaId, "full").expect(200);
    const full = await read(pizzaId).expect(200);
    expect(
      (full.body as { rankings: { playerId: string }[] }).rankings.map(
        (entry) => entry.playerId,
      ),
    ).toEqual(["crust_lover", "ab", "z", "abc"]);

    await publish(pizzaId, "masked").expect(200);
    // 원문 응답의 ETag로 다시 확인해도 304가 아니라 가린 응답이 온다
    const masked = await read(pizzaId)
      .set("If-None-Match", String(full.headers["etag"]))
      .expect(200);
    expect((masked.body as { rankings: unknown }).rankings).toEqual([
      { rank: 1, playerId: "cr***", score: 12_480 },
      { rank: 2, playerId: "a***", score: 11_000 },
      { rank: 3, playerId: "***", score: 10_000 },
      { rank: 4, playerId: "ab***", score: 9_000 },
    ]);
  });

  it("P9 표시 이름을 metadata의 키에서 읽고 가림은 그 이름에 적용한다", async () => {
    const uuid = (n: number) =>
      `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    await submit(pizzaKey, uuid(1), 12_480, {
      nickname: "dough-master",
      device: "secret-device",
    });
    await submit(pizzaKey, uuid(2), 11_905, { nickname: "ab" });
    await submit(pizzaKey, uuid(3), 10_760, { nickname: 42 });
    await submit(pizzaKey, uuid(4), 9_840, { level: 3 });
    await submit(pizzaKey, uuid(5), 9_215, { nickname: "" });

    await publish(pizzaId, "masked", { nameKey: "nickname" }).expect(200, {
      gameId: pizzaId,
      playerIds: "masked",
      nameKey: "nickname",
    });
    const masked = await read(pizzaId).expect(200);
    // 표시 이름이 없거나 문자열이 아니면 playerId로 대신하지 않고 고정 문구를 쓴다
    expect((masked.body as { rankings: unknown }).rankings).toEqual([
      { rank: 1, playerId: "do***", score: 12_480 },
      { rank: 2, playerId: "a***", score: 11_905 },
      { rank: 3, playerId: "이름 없음", score: 10_760 },
      { rank: 4, playerId: "이름 없음", score: 9_840 },
      { rank: 5, playerId: "이름 없음", score: 9_215 },
    ]);
    // metadata의 다른 값과 playerId 원문은 응답 어디에도 없다
    const text = JSON.stringify(masked.body);
    expect(text).not.toContain("secret-device");
    expect(text).not.toContain("00000000-0000");
    expect(text).not.toContain("metadata");

    await publish(pizzaId, "full", { nameKey: "nickname" }).expect(200);
    const full = await read(pizzaId).expect(200);
    expect(
      (full.body as { rankings: { playerId: string }[] }).rankings.map(
        (entry) => entry.playerId,
      ),
    ).toEqual(["dough-master", "ab", "이름 없음", "이름 없음", "이름 없음"]);

    // nameKey를 빼면 다시 playerId를 표시 이름으로 쓴다
    await publish(pizzaId, "masked").expect(200, {
      gameId: pizzaId,
      playerIds: "masked",
      nameKey: null,
    });
    const byId = await read(pizzaId).expect(200);
    expect(
      (byId.body as { rankings: { playerId: string }[] }).rankings[0]?.playerId,
    ).toBe("00***");
  });

  it("P9 표시 이름은 플레이어 최고 기록의 이름이고 Redis가 없어도 같다(asc·desc)", async () => {
    const player = "00000000-0000-4000-8000-0000000000aa";
    // desc: 높은 점수가 최고 기록. 나중에 낮은 점수로 이름을 바꿔도 최고 기록의 이름이다
    await submit(pizzaKey, player, 900, { nickname: "best-pizza" });
    await submit(pizzaKey, player, 100, { nickname: "later-pizza" });
    // asc: 낮은 점수가 최고 기록
    await submit(reactionKey, player, 300, { nickname: "slow-run" });
    await submit(reactionKey, player, 150, { nickname: "best-run" });
    await submit(reactionKey, player, 200, { nickname: "latest-run" });
    await publish(pizzaId, "full", { nameKey: "nickname" }).expect(200);
    await publish(reactionId, "full", { nameKey: "nickname" }).expect(200);

    const pizza = await read(pizzaId).expect(200);
    const reaction = await read(reactionId).expect(200);
    expect((pizza.body as { rankings: unknown }).rankings).toEqual([
      { rank: 1, playerId: "best-pizza", score: 900 },
    ]);
    expect((reaction.body as { rankings: unknown }).rankings).toEqual([
      { rank: 1, playerId: "best-run", score: 150 },
    ]);

    const fallback = await createApp(
      database?.url ?? "",
      await unreachable(redisUrl),
    );
    try {
      const open = request(fallback.getHttpServer() as Server);
      await open
        .get(`/public/games/${pizzaId}/rankings`)
        .expect(200, pizza.body as object);
      await open
        .get(`/public/games/${reactionId}/rankings`)
        .expect(200, reaction.body as object);
    } finally {
      await fallback.close();
    }
  });

  it("P9 표시 방식은 그대로 두고 nameKey만 바꿔도 이전 ETag로 다시 확인하면 새 이름이 온다", async () => {
    const player = "00000000-0000-4000-8000-0000000000bb";
    await submit(pizzaKey, player, 900, { nickname: "dough", tag: "crust" });
    await publish(pizzaId, "full", { nameKey: "nickname" }).expect(200);
    const before = await read(pizzaId).expect(200);
    await publish(pizzaId, "full", { nameKey: "tag" }).expect(200);
    const after = await read(pizzaId)
      .set("If-None-Match", String(before.headers["etag"]))
      .expect(200);
    expect((after.body as { rankings: unknown }).rankings).toEqual([
      { rank: 1, playerId: "crust", score: 900 },
    ]);
  });

  it("P9 nameKey는 영문·숫자·밑줄 1~64자이거나 null이고, 그 밖은 400이다", async () => {
    for (const nameKey of [
      "",
      "nick name",
      "a.b",
      "x".repeat(65),
      1,
      true,
      ["nickname"],
    ]) {
      await publish(pizzaId, "masked", { nameKey }).expect(400);
    }
    await publish(pizzaId, "masked", { nameKey: null }).expect(200, {
      gameId: pizzaId,
      playerIds: "masked",
      nameKey: null,
    });
    await publish(pizzaId, "full", { nameKey: "nick_Name1" }).expect(200);
  });

  it("P5 공개 설정 API는 관리자 토큰이 있어야 하고 값과 게임을 검증한다", async () => {
    await server
      .put(`/admin/games/${pizzaId}/public-rankings`)
      .send({ playerIds: "full" })
      .expect(401);
    await server.delete(`/admin/games/${pizzaId}/public-rankings`).expect(401);
    await server
      .put(`/admin/games/${pizzaId}/public-rankings`)
      .set("X-Game-Key", pizzaKey)
      .send({ playerIds: "full" })
      .expect(401);
    for (const value of [undefined, "", "partial", true, ["full"]]) {
      await publish(pizzaId, value).expect(400);
    }
    await publish("no-such-game", "full").expect(404);
    await admin(
      server.delete("/admin/games/no-such-game/public-rankings"),
    ).expect(404);
    await read(pizzaId).expect(404);
  });
});
