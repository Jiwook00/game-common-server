import {
  Catch,
  Injectable,
  ServiceUnavailableException,
  type ArgumentsHost,
} from "@nestjs/common";
import { BaseExceptionFilter, HttpAdapterHost } from "@nestjs/core";
import { DrizzleQueryError } from "drizzle-orm";
import type { Response } from "express";
import { DatabaseError } from "pg";

export class DatabaseUnavailableException extends ServiceUnavailableException {
  constructor() {
    super("PostgreSQL에서 요청을 처리하지 못했다. 잠시 뒤 다시 시도해 주세요.");
  }
}

@Injectable()
@Catch()
export class DatabaseUnavailableFilter extends BaseExceptionFilter {
  constructor(adapter: HttpAdapterHost) {
    super(adapter.httpAdapter);
  }

  override catch(exception: unknown, host: ArgumentsHost): void {
    if (
      exception instanceof DatabaseUnavailableException ||
      isDatabaseBusy(exception)
    ) {
      host.switchToHttp().getResponse<Response>().setHeader("Retry-After", "1");
      super.catch(new DatabaseUnavailableException(), host);
      return;
    }
    super.catch(exception, host);
  }
}

function isDatabaseBusy(exception: unknown): boolean {
  const error =
    exception instanceof DrizzleQueryError ? exception.cause : exception;
  if (error instanceof DatabaseError) return error.code === "55P03";
  // pg-pool은 연결 대기 초과에 오류 코드 없이 고정 메시지를 반환한다.
  return (
    error instanceof Error &&
    (error.message === "timeout exceeded when trying to connect" ||
      error.message === "Connection terminated due to connection timeout")
  );
}
