import { timingSafeEqual } from "node:crypto";
import {
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { ADMIN_TOKEN_PATTERN, type AppConfig } from "../config/config";
import { APP_CONFIG } from "../config/tokens";
import { hashCredential } from "./game-key";

@Injectable()
export class AdminTokenGuard implements CanActivate {
  private readonly expectedHash: Buffer | undefined;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    if (config.adminToken) {
      this.expectedHash = hashCredential(config.adminToken);
    }
  }

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const header = http.getRequest<Request>().headers.authorization;
    const token = /^Bearer (\S+)$/i.exec(header ?? "")?.[1];
    if (
      this.expectedHash !== undefined &&
      token !== undefined &&
      ADMIN_TOKEN_PATTERN.test(token) &&
      timingSafeEqual(this.expectedHash, hashCredential(token))
    ) {
      return true;
    }
    http.getResponse<Response>().setHeader("WWW-Authenticate", "Bearer");
    throw new UnauthorizedException();
  }
}
