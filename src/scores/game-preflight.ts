import { applyDecorators, Header, HttpCode, Options } from "@nestjs/common";

export function GamePreflight(method: "GET" | "POST"): MethodDecorator {
  return applyDecorators(
    Options(),
    HttpCode(204),
    Header("Access-Control-Allow-Origin", "*"),
    Header("Access-Control-Allow-Methods", method),
    Header("Access-Control-Allow-Headers", "Content-Type, X-Game-Key"),
  );
}
