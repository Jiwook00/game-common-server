import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { AppConfig } from "../config/config";
import { APP_CONFIG } from "../config/tokens";
import type { Game } from "../games/game";
import { signSessionToken, verifySessionToken } from "./session-token";

/** 판을 시작한 뒤 이 시간이 지나면 토큰을 받지 않는다. 결정 기록 015 */
export const SESSION_MAX_AGE_MS = 60 * 60 * 1000;

export interface StartedSession {
  sessionToken: string;
  sessionId: string;
  startedAt: Date;
}

/** 서명을 확인한 판. `startedAt`은 다음 이슈(튀는 점수 표시)가 걸린 시간을 구하는 데 쓴다 */
export interface VerifiedSession {
  sessionId: string;
  startedAt: Date;
}

@Injectable()
export class SessionTokens {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  start(game: Game, now = Date.now()): StartedSession {
    const sessionId = randomUUID();
    return {
      sessionId,
      startedAt: new Date(now),
      sessionToken: signSessionToken(this.secret(), {
        gameId: game.id,
        sessionId,
        startedAt: now,
      }),
    };
  }

  /** 토큰을 켠 게임의 제출에서 서명·게임·걸린 시간을 확인한다. 어긋나면 400이다 */
  verify(
    game: Game,
    minMs: number,
    token: unknown,
    now = Date.now(),
  ): VerifiedSession {
    const payload = verifySessionToken(this.secret(), token);
    if (payload?.gameId !== game.id) {
      throw new BadRequestException(
        "sessionToken이 없거나 이 게임의 올바른 토큰이 아니다",
      );
    }
    const elapsed = now - payload.startedAt;
    if (elapsed < minMs) {
      throw new BadRequestException(
        "판을 시작한 지 너무 빨리 제출했다. 최소 시간이 지난 뒤 보낸다",
      );
    }
    if (elapsed > SESSION_MAX_AGE_MS) {
      throw new BadRequestException(
        "판 시작 토큰이 너무 오래되었다. 새 판을 시작한다",
      );
    }
    return {
      sessionId: payload.sessionId,
      startedAt: new Date(payload.startedAt),
    };
  }

  private secret(): string {
    const { sessionTokenSecret } = this.config;
    if (sessionTokenSecret === undefined) {
      throw new ServiceUnavailableException(
        "서버에 SESSION_TOKEN_SECRET이 없어 판 시작 토큰을 쓸 수 없다",
      );
    }
    return sessionTokenSecret;
  }
}
