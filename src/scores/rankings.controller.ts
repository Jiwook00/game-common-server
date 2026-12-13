import { Controller, Get, Header, Query, UseGuards } from "@nestjs/common";
import type { Game } from "../games/game";
import {
  CurrentGame,
  GameKeyGuard,
  GameOriginGuard,
} from "../games/game-key.guard";
import { GamePreflight } from "./game-preflight";
import { parseRankingQuery } from "./ranking";
import { RankingsService, type Rankings } from "./rankings.service";

@Controller("rankings")
export class RankingsController {
  constructor(private readonly rankings: RankingsService) {}

  @GamePreflight("GET")
  options(): void {}

  @Get()
  @UseGuards(GameKeyGuard, GameOriginGuard)
  @Header("Cache-Control", "no-store")
  get(@CurrentGame() game: Game, @Query() query: unknown): Promise<Rankings> {
    return this.rankings.get(game, parseRankingQuery(query));
  }
}
