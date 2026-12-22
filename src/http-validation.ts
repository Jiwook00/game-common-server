import {
  BadRequestException,
  ValidationPipe,
  type ArgumentMetadata,
} from "@nestjs/common";
import { ScoreSubmissionDto } from "./scores/score-submission.dto";

export class HttpValidationPipe extends ValidationPipe {
  constructor() {
    super({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) =>
        new BadRequestException(
          Object.values(errors[0]?.constraints ?? {})[0] ??
            "요청 값이 올바르지 않다",
        ),
    });
  }

  override async transform(
    value: unknown,
    metadata: ArgumentMetadata,
  ): Promise<unknown> {
    if (metadata.metatype === ScoreSubmissionDto) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new BadRequestException("점수를 JSON 객체로 보내야 한다");
      }
      const {
        metadata: scoreMetadata,
        sessionToken,
        ...fields
      } = value as Record<string, unknown>;
      // 임의 JSON과 토큰은 DTO 필드로 옮기되 변환기가 그 안의 값을 바꾸지 않게 한다.
      return super.transform(
        {
          ...fields,
          metadata: () => scoreMetadata,
          sessionToken: () => sessionToken,
        },
        metadata,
      );
    }
    return super.transform(value, metadata);
  }
}
