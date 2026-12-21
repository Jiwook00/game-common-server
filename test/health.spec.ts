import type { Server } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterEach, beforeAll, afterAll, describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { runMigrations } from "../src/db/migrate";
import { redisUrl, unreachable } from "./support/services";
import { createTestDatabase, type TestDatabase } from "./support/test-database";

function getHealth(app: INestApplication): request.Test {
  return request(app.getHttpServer() as Server).get("/health");
}

describe("H 헬스 체크 GET /health", () => {
  let database: TestDatabase;
  let app: INestApplication | undefined;

  beforeAll(async () => {
    database = await createTestDatabase();
    await runMigrations(database.url);
  });

  afterAll(async () => {
    await database.drop();
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function start(urls: {
    databaseUrl: string;
    redisUrl: string;
  }): Promise<INestApplication> {
    const module = await Test.createTestingModule({
      imports: [
        AppModule.forRoot({
          port: 0,
          dbPoolMax: 10,
          rateLimitPerMinute: 120,
          ...urls,
        }),
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
    return app;
  }

  it("H1 PostgreSQL과 Redis가 모두 정상이면 200과 up을 준다", async () => {
    const server = await start({ databaseUrl: database.url, redisUrl });

    const response = await getHealth(server);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "ok",
      checks: { database: "up", redis: "up" },
    });
  });

  it("H2 PostgreSQL에 연결할 수 없으면 503과 database: down을 준다", async () => {
    const server = await start({
      databaseUrl: await unreachable(database.url),
      redisUrl,
    });

    const response = await getHealth(server);

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: "error",
      checks: { database: "down", redis: "up" },
    });
  });

  it("H3 Redis에 연결할 수 없으면 503과 redis: down을 준다", async () => {
    const server = await start({
      databaseUrl: database.url,
      redisUrl: await unreachable(redisUrl),
    });

    const response = await getHealth(server);

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: "error",
      checks: { database: "up", redis: "down" },
    });
  });

  it("H4 둘 다 연결할 수 없으면 503과 둘 다 down을 준다", async () => {
    const server = await start({
      databaseUrl: await unreachable(database.url),
      redisUrl: await unreachable(redisUrl),
    });

    const response = await getHealth(server);

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: "error",
      checks: { database: "down", redis: "down" },
    });
  });
});
