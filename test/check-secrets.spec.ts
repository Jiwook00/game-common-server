import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = resolve("scripts/check-secrets.mjs");

describe("H8 시크릿 검사", () => {
  let repo: string | undefined;

  afterEach(() => {
    if (repo !== undefined) rmSync(repo, { recursive: true, force: true });
    repo = undefined;
  });

  /** 파일 하나만 추적하는 임시 저장소에서 검사를 돌린다 */
  function check(text: string) {
    repo = mkdtempSync(join(tmpdir(), "gcs-secrets-"));
    execFileSync("git", ["init", "-q"], { cwd: repo });
    writeFileSync(join(repo, "config.js"), text);
    execFileSync("git", ["add", "config.js"], { cwd: repo });
    return spawnSync("node", [script], { cwd: repo, encoding: "utf8" });
  }

  it("H8 발급 형식의 게임 키(gcs_ + 43자)를 막는다", () => {
    // 저장소에 실제 키 모양을 남기지 않도록 실행할 때 만든다
    const key = `gcs_${randomBytes(32).toString("base64url")}`;
    const result = check(`export default { gameKey: "${key}" };\n`);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("게임 키");
    expect(result.stderr).not.toContain(key);
  });

  it("H8 문서의 자리표시자는 통과한다", () => {
    const result = check(
      [
        'gameKey: "gcs_..."',
        'curl -H "X-Game-Key: gcs_1단계에서_받은_키"',
        "gameKey: process.env.GAME_KEY",
      ].join("\n"),
    );
    expect(result.status).toBe(0);
  });
});
