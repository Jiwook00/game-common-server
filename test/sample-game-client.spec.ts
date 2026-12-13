import { randomBytes } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { Redis } from "ioredis";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGameClient,
  GameServerError,
} from "../examples/sample-game/gcs-client.js";
import { AppModule } from "../src/app.module";
import { loadConfig } from "../src/config/config";
import { runMigrations } from "../src/db/migrate";
import { REDIS } from "../src/redis/redis.module";
import { redisUrl } from "./support/services";
import { createTestDatabase, type TestDatabase } from "./support/test-database";

const adminToken = randomBytes(32).toString("hex");

describe("D8 샘플 게임 클라이언트", () => {
  let database: TestDatabase | undefined;
  let app: INestApplication | undefined;
  let baseUrl: string;
  let gameId: string;
  let gameKey: string;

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
    await app.listen(0, "127.0.0.1");
    baseUrl = `http://127.0.0.1:${String(((app.getHttpServer() as Server).address() as AddressInfo).port)}`;

    // docs/connect-a-game.md의 1~2단계: 관리자 API로 등록하고 키를 받는다
    gameId = `reaction-${randomBytes(6).toString("hex")}`;
    const response = await fetch(`${baseUrl}/admin/games`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: gameId,
        name: "반응 속도",
        scoreOrder: "asc",
        maxScore: 10000,
        allowedOrigins: ["http://localhost:8080"],
      }),
    });
    expect(response.status).toBe(201);
    gameKey = ((await response.json()) as { gameKey: string }).gameKey;
  });

  afterEach(async () => {
    try {
      if (app !== undefined) {
        const redis = app.get<Redis>(REDIS);
        try {
          await redis.del(
            `gcs:rankings:{${gameId}}:order`,
            `gcs:rankings:{${gameId}}:players`,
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

  it("D8 클라이언트로 점수를 올리면 랭킹에 낮은 점수부터 뜨고 내 순위도 온다", async () => {
    const client = createGameClient({ baseUrl, gameKey });

    const first = await client.submitScore({
      playerId: "slow",
      score: 412,
      metadata: { rounds: [400, 410, 426] },
    });
    expect(first).toMatchObject({ playerId: "slow", score: 412 });
    await client.submitScore({ playerId: "fast", score: 233 });
    await client.submitScore({ playerId: "slow", score: 301 });

    const board = await client.getRankings({ limit: 5, playerId: "slow" });
    expect(
      board.rankings.map((row) => [row.rank, row.playerId, row.score]),
    ).toEqual([
      [1, "fast", 233],
      [2, "slow", 301],
    ]);
    expect(board.me).toMatchObject({ rank: 2, playerId: "slow", score: 301 });
  });

  it("D8 같은 requestId로 다시 보내도 기록은 하나이고 처음 결과를 돌려준다", async () => {
    const client = createGameClient({ baseUrl, gameKey });
    const requestId = "retry-1";

    const first = await client.submitScore({
      playerId: "p1",
      score: 250,
      requestId,
    });
    const again = await client.submitScore({
      playerId: "p1",
      score: 250,
      requestId,
    });

    expect(again).toEqual(first);
    expect((await client.getRankings()).rankings).toHaveLength(1);
  });

  it("D8 requestId를 주지 않으면 제출마다 새로 만든다", async () => {
    const client = createGameClient({ baseUrl, gameKey });
    const a = await client.submitScore({ playerId: "p1", score: 250 });
    const b = await client.submitScore({ playerId: "p1", score: 250 });
    expect(a.requestId).not.toBe(b.requestId);
  });

  it("D8 서버가 거절하면 상태 코드와 함께 GameServerError를 던진다", async () => {
    const wrongKey = createGameClient({
      baseUrl,
      gameKey: `gcs_${"A".repeat(43)}`,
    });
    await expect(wrongKey.getRankings()).rejects.toMatchObject({
      name: "GameServerError",
      status: 401,
    });

    const client = createGameClient({ baseUrl, gameKey });
    const error: unknown = await client
      .submitScore({ playerId: "p1", score: 10001 })
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(GameServerError);
    expect((error as GameServerError).status).toBe(400);
  });

  it("D8 baseUrl 끝의 슬래시는 무시한다", async () => {
    const client = createGameClient({ baseUrl: `${baseUrl}/`, gameKey });
    await client.submitScore({ playerId: "p1", score: 250 });
    expect((await client.getRankings()).rankings).toHaveLength(1);
  });
});
