import { Controller, Get, Header, Query, UseGuards } from "@nestjs/common";
import type { Game } from "../games/game";
import { CurrentGame, GameKeyGuard } from "../games/game-key.guard";
import { parseRankingQuery } from "./ranking";
import { RankingsService, type Rankings } from "./rankings.service";

@Controller("rankings")
@UseGuards(GameKeyGuard)
export class RankingsController {
  constructor(private readonly rankings: RankingsService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  get(@CurrentGame() game: Game, @Query() query: unknown): Promise<Rankings> {
    return this.rankings.get(game, parseRankingQuery(query));
  }
}
