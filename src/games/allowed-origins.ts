import { BadRequestException } from "@nestjs/common";

const originPattern =
  /^https?:\/\/(?:\[[\da-f:.]+\]|[^:[\]\s/?#@\\*%,\p{Cc}]+)(?::\d+)?$/iu;

export function parseAllowedOrigins(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new BadRequestException("allowedOrigins는 출처 배열이어야 한다");
  }

  const origins = value.map((entry: unknown) => {
    const url =
      typeof entry === "string" && originPattern.test(entry)
        ? URL.parse(entry)
        : null;
    if (url === null || url.hostname.includes("*")) {
      throw new BadRequestException(
        "허용 출처는 경로 없이 http 또는 https, 호스트와 선택 포트만 포함해야 한다",
      );
    }
    return url.origin;
  });
  return [...new Set(origins)];
}

export function parseAllowedOriginsUpdate(body: unknown): string[] {
  const value =
    typeof body === "object" && body !== null && "allowedOrigins" in body
      ? body.allowedOrigins
      : undefined;
  return parseAllowedOrigins(value);
}
