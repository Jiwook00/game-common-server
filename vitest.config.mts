import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // NestJS의 생성자 주입은 데코레이터 메타데이터가 필요해서 SWC로 변환한다
  plugins: [swc.vite({ module: { type: "es6" } })],
  test: {
    include: ["test/**/*.spec.ts", "src/**/*.spec.ts"],
    // 실제 PostgreSQL·Redis에 붙는 테스트라 파일을 차례로 돈다
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
