import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import { AdminTokenGuard } from "../games/admin-token.guard";
import { GameParamsDto } from "../games/game.dto";
import type { PublicRankingSettings } from "./public-ranking";
import {
  PublicRankingQueryDto,
  PublicRankingSettingsDto,
} from "./public-ranking.dto";
import {
  PublicRankingsService,
  type PublicRankings,
} from "./public-rankings.service";

/**
 * 키 없이 읽는 첫 화면용 랭킹. 공개를 켠 게임만 답하고, 같은 출처의 페이지만 읽으므로
 * CORS 헤더는 붙이지 않는다. 새 게임을 붙이는 경로가 아니다(결정 기록 013)
 */
@Controller("public/games")
export class PublicRankingsController {
  constructor(private readonly publicRankings: PublicRankingsService) {}

  @Get(":gameId/rankings")
  // 공개를 끄거나 가림으로 바꾸면 다음 요청부터 적용해야 한다. 저장은 하되 매번 ETag로 다시 확인한다
  @Header("Cache-Control", "no-cache")
  get(
    @Param() { gameId }: GameParamsDto,
    @Query() query: PublicRankingQueryDto,
  ): Promise<PublicRankings> {
    return this.publicRankings.read(gameId, query.limit);
  }
}

@Controller("admin/games")
@UseGuards(AdminTokenGuard)
export class AdminPublicRankingsController {
  constructor(private readonly publicRankings: PublicRankingsService) {}

  @Put(":gameId/public-rankings")
  publish(
    @Param() { gameId }: GameParamsDto,
    @Body() body: PublicRankingSettingsDto,
  ): Promise<PublicRankingSettings> {
    return this.publicRankings.publish(gameId, body);
  }

  @Delete(":gameId/public-rankings")
  @HttpCode(204)
  unpublish(@Param() { gameId }: GameParamsDto): Promise<void> {
    return this.publicRankings.unpublish(gameId);
  }
}
