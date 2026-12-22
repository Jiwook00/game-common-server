import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
  createParamDecorator,
  type ExecutionContext,
  type PipeTransform,
} from "@nestjs/common";
import type { GameRequest } from "../games/game-key.guard";
import type { Game } from "../games/game";
import {
  HttpValidationPipe,
  InvalidDtoException,
  requireJsonObject,
} from "../http-validation";
import { scoreRangeMessage, type ScoreSubmission } from "./score";
import { ScoreSubmissionDto } from "./score-submission.dto";
import { ScoresService } from "./scores.service";

interface ScoreInput {
  game: Game;
  body: unknown;
}

export const ScoreBody = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ScoreInput => {
    const request = context.switchToHttp().getRequest<GameRequest>();
    if (request.game === undefined) throw new UnauthorizedException();
    return { game: request.game, body: request.body as unknown };
  },
);

export interface ValidatedScoreInput {
  game: Game;
  submission: ScoreSubmission;
}

@Injectable()
export class ScoreSubmissionPipe implements PipeTransform<
  ScoreInput,
  Promise<ValidatedScoreInput>
> {
  private readonly validation = new HttpValidationPipe();

  constructor(private readonly scores: ScoresService) {}

  async transform({ game, body }: ScoreInput): Promise<ValidatedScoreInput> {
    const { metadata, requestId, sessionToken, ...fields } = requireJsonObject(
      body,
      "점수를 JSON 객체로 보내야 한다",
    );
    const session = this.scores.verifySubmissionSession(
      game,
      requestId,
      sessionToken,
    );

    try {
      const input = (await this.validation.transform(
        {
          ...fields,
          requestId: session?.sessionId ?? requestId,
          // 중첩 JSON에 변환기가 손대지 않도록 DTO가 원본을 꺼낸다.
          metadata: () => metadata,
        },
        { type: "body", metatype: ScoreSubmissionDto },
      )) as ScoreSubmissionDto;
      return {
        game,
        submission: {
          playerId: input.playerId,
          requestId: input.requestId,
          score: input.score,
          metadata: input.metadata ?? null,
          sessionStartedAt: session?.startedAt ?? null,
        },
      };
    } catch (error) {
      if (error instanceof InvalidDtoException) {
        if (error.property === "score") {
          throw new BadRequestException(scoreRangeMessage(game.maxScore));
        }
        // 점수 형식을 통과한 입력은 메타데이터 오류보다 게임별 상한 오류가 먼저다.
        if (
          error.property === "metadata" &&
          typeof fields["score"] === "number"
        ) {
          this.scores.checkMaxScore(game, fields["score"]);
        }
      }
      throw error;
    }
  }
}
