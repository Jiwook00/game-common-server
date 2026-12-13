// 테스트가 붙는 PostgreSQL·Redis 주소. 기본값은 compose.yaml의 로컬 값이다(npm run db:up).
import { createServer } from "node:net";
import { Redis } from "ioredis";

export const databaseUrl =
  process.env["DATABASE_URL"] ?? "postgres://gcs:gcs@localhost:5432/gcs";
export const redisUrl = process.env["REDIS_URL"] ?? "redis://localhost:6379";

/** 아무도 듣지 않는 포트를 하나 얻는다. 연결 실패를 실제로 재현할 때 쓴다 */
export async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === "string") {
    throw new Error("포트를 얻지 못했다");
  }
  return address.port;
}

/** 닫힌 포트를 가리키는 주소로 바꾼다 */
export async function unreachable(url: string): Promise<string> {
  const target = new URL(url);
  target.hostname = "127.0.0.1";
  target.port = String(await closedPort());
  return target.toString();
}

/** 고정된 게임 ID를 쓰는 테스트가 이전 실행의 Redis 랭킹 키를 물려받지 않게 지운다 */
export async function clearRankingKeys(...gameIds: string[]): Promise<void> {
  const redis = new Redis(redisUrl);
  try {
    await redis.del(
      ...gameIds.flatMap((id) =>
        ["order", "players", "rebuild"].map(
          (part) => `gcs:rankings:{${id}}:${part}`,
        ),
      ),
    );
  } finally {
    redis.disconnect();
  }
}
