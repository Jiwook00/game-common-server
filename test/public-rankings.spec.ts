import { randomBytes } from "node:crypto";
import type { Server } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { loadConfig } from "../src/config/config";
import { runMigrations } from "../src/db/migrate";
import { clearRankingKeys, redisUrl } from "./support/services";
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

  function publish(id: string, playerIds: unknown): request.Test {
    return admin(server.put(`/admin/games/${id}/public-rankings`)).send({
      playerIds,
    });
  }

  let sequence = 0;
  async function submit(
    key: string,
    playerId: string,
    score: number,
  ): Promise<void> {
    sequence += 1;
    await server
      .post("/scores")
      .set("X-Game-Key", key)
      .send({
        playerId,
        score,
        requestId: `req-${String(sequence)}`,
        metadata: { secret: "x" },
      })
      .expect(201);
  }

  function read(id: string, query = ""): request.Test {
    return server.get(`/public/games/${id}/rankings${query}`);
  }

  it("P1 공개를 켠 게임은 키 없이 Top N과 게임 이름, 마지막 기록 시각을 짧게 캐시해 준다", async () => {
    await publish(reactionId, "full").expect(200, {
      gameId: reactionId,
      playerIds: "full",
    });
    await submit(reactionKey, "quickfox", 210);
    await submit(reactionKey, "noodle.k", 190);
    await submit(reactionKey, "quickfox", 180);
    await submit(reactionKey, "tab_tab", 300);

    const response = await read(reactionId, "?limit=2").expect(200);
    expect(response.headers).toHaveProperty(
      "cache-control",
      "public, max-age=5",
    );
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
    await read(pizzaId).expect(200);
    await admin(
      server.delete(`/admin/games/${pizzaId}/public-rankings`),
    ).expect(204);
    await read(pizzaId).expect(404);
    await admin(
      server.delete(`/admin/games/${pizzaId}/public-rankings`),
    ).expect(204);
  });

  it("P3 limit은 1~10이고 넘으면 400이다", async () => {
    await publish(reactionId, "full").expect(200);
    for (let index = 0; index < 12; index += 1) {
      await submit(reactionKey, `p${String(index)}`, 100 + index);
    }
    const ten = await read(reactionId, "?limit=10").expect(200);
    expect((ten.body as { rankings: unknown[] }).rankings).toHaveLength(10);
    const five = await read(reactionId).expect(200);
    expect((five.body as { rankings: unknown[] }).rankings).toHaveLength(5);
    for (const limit of ["0", "11", "abc", "-1"]) {
      await read(reactionId, `?limit=${limit}`).expect(400);
    }
  });

  it("P4 닉네임 표시 방식은 게임마다 정하고, 바꾸면 다음 요청부터 적용한다", async () => {
    await submit(pizzaKey, "crust_lover", 12_480);
    await submit(pizzaKey, "ab", 11_000);
    await submit(pizzaKey, "z", 10_000);

    await publish(pizzaId, "masked").expect(200);
    const masked = await read(pizzaId).expect(200);
    expect((masked.body as { rankings: unknown }).rankings).toEqual([
      { rank: 1, playerId: "cr***", score: 12_480 },
      { rank: 2, playerId: "ab***", score: 11_000 },
      { rank: 3, playerId: "z***", score: 10_000 },
    ]);

    await publish(pizzaId, "full").expect(200);
    const full = await read(pizzaId).expect(200);
    expect(
      (full.body as { rankings: { playerId: string }[] }).rankings.map(
        (entry) => entry.playerId,
      ),
    ).toEqual(["crust_lover", "ab", "z"]);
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
