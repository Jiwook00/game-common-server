import { Transform } from "class-transformer";

export function DecimalLimit(pattern: RegExp): PropertyDecorator {
  // 문법에 맞지 않는 값은 DTO의 범위 검사에서 같은 메시지로 거절한다.
  return Transform(({ value }: { value: unknown }) =>
    typeof value === "string" && pattern.test(value) ? Number(value) : 0,
  );
}
