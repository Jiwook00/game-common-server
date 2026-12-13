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
      isDatabaseUnavailable(exception)
    ) {
      host.switchToHttp().getResponse<Response>().setHeader("Retry-After", "1");
      super.catch(new DatabaseUnavailableException(), host);
      return;
    }
    super.catch(exception, host);
  }
}

/** 연결이 안 되거나 끊긴 경우 Node가 붙이는 오류 코드 */
const CONNECTION_ERRORS = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
]);

/** 잠시 뒤 다시 보내면 될 수 있는 PostgreSQL 오류(대기 초과, 연결 실패·거부) */
function isDatabaseUnavailable(exception: unknown): boolean {
  const error =
    exception instanceof DrizzleQueryError ? exception.cause : exception;
  if (error instanceof DatabaseError) {
    const code = error.code ?? "";
    // 55P03 잠금 대기 초과, 08 연결 예외, 57P01~03 서버 종료·시작 중, 53300 연결 수 초과
    return (
      code === "55P03" ||
      code.startsWith("08") ||
      ["57P01", "57P02", "57P03", "53300"].includes(code)
    );
  }
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  if (code !== undefined && CONNECTION_ERRORS.has(code)) return true;
  // pg-pool·pg는 연결 대기 초과와 연결 끊김에 오류 코드 없이 고정 메시지를 반환한다.
  return [
    "timeout exceeded when trying to connect",
    "Connection terminated due to connection timeout",
    "Connection terminated unexpectedly",
  ].includes(error.message);
}
