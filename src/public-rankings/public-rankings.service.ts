import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { desc, eq, sql } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module";
import { gamePublicRankings, games, scores } from "../db/schema";
import { gameFields, isGameId, type Game } from "../games/game";
import { RankingsService } from "../scores/rankings.service";
import {
  displayPlayerId,
  type PlayerIdDisplay,
  type PublicRankingSettings,
} from "./public-ranking";

export interface PublicRankings {
  game: Pick<Game, "id" | "name" | "scoreOrder">;
  rankings: { rank: number; playerId: string; score: number }[];
  /** 이 게임의 마지막 기록 시각. 기록이 없으면 null */
  lastRecordAt: string | null;
}

const NOT_PUBLIC = "공개 랭킹이 없는 게임이다";
const NO_GAME = "등록된 게임이 없다";

@Injectable()
export class PublicRankingsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly rankings: RankingsService,
  ) {}

  /** 공개를 켠 게임만 읽는다. 메타데이터는 내보내지 않는다 */
  async read(id: string, limit: number): Promise<PublicRankings> {
    if (!isGameId(id)) throw new NotFoundException(NOT_PUBLIC);
    const lastRecordAt = this.db
      .select({ createdAt: scores.createdAt })
      .from(scores)
      .where(eq(scores.gameId, games.id))
      .orderBy(desc(scores.id))
      .limit(1);
    const [found] = await this.db
      .select({
        ...gameFields,
        playerIds: gamePublicRankings.playerIds,
        lastRecordAt: sql<Date | string | null>`(${lastRecordAt})`,
      })
      .from(games)
      .innerJoin(gamePublicRankings, eq(gamePublicRankings.gameId, games.id))
      .where(eq(games.id, id));
    if (found === undefined) throw new NotFoundException(NOT_PUBLIC);

    const { playerIds, lastRecordAt: last, ...game } = found;
    const { rankings } = await this.rankings.get(game, {
      limit,
      playerId: undefined,
    });
    return {
      game: { id: game.id, name: game.name, scoreOrder: game.scoreOrder },
      rankings: rankings.map(({ rank, playerId, score }) => ({
        rank,
        playerId: displayPlayerId(playerId, playerIds),
        score,
      })),
      lastRecordAt: last === null ? null : new Date(last).toISOString(),
    };
  }

  async publish(
    id: string,
    playerIds: PlayerIdDisplay,
  ): Promise<PublicRankingSettings> {
    await this.assertGame(id);
    await this.db
      .insert(gamePublicRankings)
      .values({ gameId: id, playerIds })
      .onConflictDoUpdate({
        target: gamePublicRankings.gameId,
        set: { playerIds },
      });
    return { gameId: id, playerIds };
  }

  async unpublish(id: string): Promise<void> {
    await this.assertGame(id);
    await this.db
      .delete(gamePublicRankings)
      .where(eq(gamePublicRankings.gameId, id));
  }

  private async assertGame(id: string): Promise<void> {
    if (!isGameId(id)) throw new NotFoundException(NO_GAME);
    const [game] = await this.db
      .select({ id: games.id })
      .from(games)
      .where(eq(games.id, id));
    if (game === undefined) throw new NotFoundException(NO_GAME);
  }
}
