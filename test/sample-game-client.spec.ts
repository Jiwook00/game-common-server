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
import { createOutbox } from "../examples/sample-game/outbox.js";
import { AppModule } from "../src/app.module";
import { loadConfig } from "../src/config/config";
import { runMigrations } from "../src/db/migrate";
import { REDIS } from "../src/redis/redis.module";
import { redisUrl } from "./support/services";
import { createTestDatabase, type TestDatabase } from "./support/test-database";

const adminToken = randomBytes(32).toString("hex");
const sessionSecret = randomBytes(32).toString("hex");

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
            SESSION_TOKEN_SECRET: sessionSecret,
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

  it("D8 응답을 놓친 제출은 플레이어를 바꾼 뒤에도 처음 본문 그대로 다시 보낸다", async () => {
    const client = createGameClient({ baseUrl, gameKey });
    let lose = true;
    const outbox = createOutbox(async (entry) => {
      const saved = await client.submitScore(entry);
      if (lose) {
        lose = false;
        throw new TypeError("응답을 놓쳤다");
      }
      return saved;
    });
    const form = { playerId: "first" };
    outbox.hold({ playerId: form.playerId, score: 300, metadata: { r: [1] } });

    const lost = await outbox.send();
    expect(lost).toMatchObject({ ok: false, latest: true });
    // 화면에서 플레이어 이름을 바꿨다
    form.playerId = "second";
    const retried = await outbox.send();
    expect(retried).toMatchObject({ ok: true, latest: true });
    expect(outbox.pending).toBeUndefined();

    const { rankings } = await client.getRankings();
    expect(rankings.map((row) => [row.playerId, row.score])).toEqual([
      ["first", 300],
    ]);
  });

  it("D8 이전 제출의 늦은 응답이 더 새 제출의 재시도 상태를 지우지 않는다", async () => {
    const client = createGameClient({ baseUrl, gameKey });
    let releaseOld: (() => void) | undefined;
    const outbox = createOutbox(async (entry) => {
      if (entry.playerId === "old") {
        await new Promise<void>((resolve) => {
          releaseOld = resolve;
        });
        return client.submitScore(entry);
      }
      throw new TypeError("새 제출은 연결 실패");
    });

    outbox.hold({ playerId: "old", score: 500 });
    const oldSend = outbox.send();
    const newer = outbox.hold({ playerId: "new", score: 200 });
    expect(await outbox.send()).toMatchObject({ ok: false, latest: true });

    releaseOld?.();
    expect(await oldSend).toMatchObject({ ok: true, latest: false });
    expect(outbox.pending).toBe(newer);
  });

  it("S10 클라이언트가 판 시작 → 제출 흐름으로 점수를 올리고, 끈 게임의 시작은 404다", async () => {
    const client = createGameClient({ baseUrl, gameKey });
    // 끈 게임: 시작 요청은 404이고 지금처럼 requestId로 제출한다
    await expect(client.startSession()).rejects.toMatchObject({
      name: "GameServerError",
      status: 404,
    });

    await fetch(`${baseUrl}/admin/games/${gameId}/session`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sessionMinMs: 1 }),
    }).then((response) => {
      expect(response.status).toBe(200);
    });

    const session = await client.startSession();
    expect(session.sessionId).toEqual(expect.any(String));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const saved = await client.submitScore({
      playerId: "p1",
      score: 250,
      sessionToken: session.sessionToken,
      requestId: session.sessionId,
    });
    expect(saved.requestId).toBe(session.sessionId);
    // 같은 판을 다시 보내도 기록은 하나다
    const again = await client.submitScore({
      playerId: "p1",
      score: 250,
      sessionToken: session.sessionToken,
      requestId: session.sessionId,
    });
    expect(again).toEqual(saved);
    expect((await client.getRankings()).rankings).toHaveLength(1);

    // 토큰 없이는 거절된다
    await expect(
      client.submitScore({ playerId: "p1", score: 250 }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
