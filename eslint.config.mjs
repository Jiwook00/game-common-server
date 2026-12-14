// 타입 정보를 쓰는 린트가 1차 관문이다. 규칙을 끄려면 그 줄에 이유를 쓴다.
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/coverage/**",
      "src/db/migrations/**",
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
    rules: {
      // 놓친 await와 핸들러에 그냥 넘긴 Promise는 리뷰로 잘 안 보인다
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/restrict-template-expressions": [
        "error",
        { allowNumber: true },
      ],
      // 규칙을 끌 때는 이유를 남긴다
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-expect-error": "allow-with-description",
          minimumDescriptionLength: 5,
        },
      ],
      // NestJS 모듈은 데코레이터만 있는 빈 클래스다
      "@typescript-eslint/no-extraneous-class": [
        "error",
        { allowWithDecorator: true, allowStaticOnly: true },
      ],
      eqeqeq: ["error", "always"],
    },
  },
  {
    // 샘플 게임 화면과 첫 화면은 브라우저에서 도는 파일이다. tsconfig(Node 전용)에 넣지 않는다
    files: [
      "examples/sample-game/game.js",
      "examples/sample-game/config*.js",
      "web/assets/*.js",
    ],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // k6 시나리오는 Node가 아니라 k6(goja)에서 돈다. k6 모듈의 타입이 없어 타입 검사에서 뺀다
    files: ["loadtest/scenario.js", "loadtest/arrival.js", "loadtest/lib.js"],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      globals: { __ENV: "readonly", __VU: "readonly", __ITER: "readonly" },
    },
  },
);
