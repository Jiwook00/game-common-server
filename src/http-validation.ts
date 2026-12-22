import {
  BadRequestException,
  ValidationPipe,
  type ArgumentMetadata,
} from "@nestjs/common";
import { RegisterGameDto } from "./games/game.dto";

export class InvalidDtoException extends BadRequestException {
  constructor(
    readonly property: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

export function requireJsonObject(
  value: unknown,
  message: string,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BadRequestException(message);
  }
  return value as Record<string, unknown>;
}

export class HttpValidationPipe extends ValidationPipe {
  constructor() {
    super({
      whitelist: true,
      transform: true,
      exceptionFactory: ([error]) =>
        new InvalidDtoException(
          error?.property,
          Object.values(error?.constraints ?? {})[0] ??
            "요청 값이 올바르지 않다",
        ),
    });
  }

  override async transform(
    value: unknown,
    metadata: ArgumentMetadata,
  ): Promise<unknown> {
    if (metadata.metatype === RegisterGameDto) {
      requireJsonObject(value, "게임 정보를 JSON 객체로 보내야 한다");
    }
    return super.transform(value, metadata);
  }
}
