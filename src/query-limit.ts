import { Transform } from "class-transformer";

export function DecimalLimit(pattern: RegExp): PropertyDecorator {
  return Transform(({ value }: { value: unknown }) =>
    typeof value === "string" && pattern.test(value) ? Number(value) : 0,
  );
}
