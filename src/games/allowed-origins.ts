import { ValidatorConstraint, type ValidationArguments } from "class-validator";

const originPattern =
  /^https?:\/\/(?:\[[\da-f:.]+\]|[^:[\]\s/?#@\\*%,\p{Cc}]+)(?::\d+)?$/iu;

function originUrl(value: unknown): URL | null {
  return typeof value === "string" && originPattern.test(value)
    ? URL.parse(value)
    : null;
}

@ValidatorConstraint()
export class AllowedOriginsConstraint {
  validate(value: unknown): boolean {
    return (
      Array.isArray(value) &&
      value.every((entry: unknown) => {
        const url = originUrl(entry);
        return url !== null && !url.hostname.includes("*");
      })
    );
  }

  defaultMessage({ value }: ValidationArguments): string {
    return Array.isArray(value)
      ? "허용 출처는 경로 없이 http 또는 https, 호스트와 선택 포트만 포함해야 한다"
      : "allowedOrigins는 출처 배열이어야 한다";
  }
}

export function normalizeOrigins(origins: string[]): string[] {
  return [...new Set(origins.map((origin) => new URL(origin).origin))];
}
