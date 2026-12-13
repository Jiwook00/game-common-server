import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { Redis } from "ioredis";
import { AppModule } from "../app.module";
import { loadConfig } from "../config/config";
import { GamesService } from "../games/games.service";
import { REDIS } from "../redis/redis.module";
import { RankingsService } from "./rankings.service";

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(
    AppModule.forRoot(loadConfig(process.env)),
  );
  try {
    await app.get<Redis>(REDIS).ping();
    const rankings = app.get(RankingsService);
    const games = await app.get(GamesService).list();
    for (const game of games) await rankings.rebuild(game);
    console.log(`게임 ${String(games.length)}개의 Redis 랭킹을 재구성했다`);
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error("Redis 랭킹 재구성에 실패했다", error);
  process.exitCode = 1;
});
