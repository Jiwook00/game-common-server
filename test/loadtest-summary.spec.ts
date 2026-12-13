import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const run = promisify(execFile);

interface Stage {
  rate: number;
  /** 유지 구간에 도착한 고유 제출 수 */
  started: number;
  failedSubmits?: number;
  p95?: number;
}

/** k6가 `--summary-export`로 쓰는 모양의 요약을 단계 몇 개로 만든다 */
function summaryOf(stages: Stage[]): string {
  const metrics: Record<string, Record<string, number>> = {};
  for (const { rate, started, failedSubmits = 0, p95 = 40 } of stages) {
    const tag = `{stage:${String(rate)}}`;
    metrics[`unique_submits${tag}`] = { count: started };
    // 재전송 5%가 붙은 시도 수
    metrics[`submit_requests${tag}`] = { count: started + started / 20 };
    metrics[`ranking_requests${tag}`] = { count: started };
    metrics[`submit_failed${tag}`] = { passes: failedSubmits };
    metrics[`ranking_failed${tag}`] = { passes: 0 };
    metrics[`gave_up${tag}`] = { count: failedSubmits };
    metrics[`submit_duration${tag}`] = {
      med: 5,
      "p(95)": p95,
      "p(99)": p95 * 2,
    };
    metrics[`ranking_duration${tag}`] = { "p(95)": 30 };
  }
  return JSON.stringify({ metrics });
}

describe("열린 부하 단계 요약(loadtest/summary.mjs)", () => {
  let out = "";
  beforeEach(async () => {
    out = await mkdtemp(join(tmpdir(), "gcs-summary-"));
  });
  afterEach(async () => {
    await rm(out, { recursive: true, force: true });
  });

  async function summarize(
    stages: Stage[],
    env: Record<string, string> = {},
  ): Promise<string> {
    await writeFile(join(out, "summary.json"), summaryOf(stages));
    const { stdout } = await run("node", ["loadtest/summary.mjs"], {
      env: {
        PATH: process.env["PATH"] ?? "",
        OUT: out,
        RATES: stages.map((s) => String(s.rate)).join(","),
        STAGE_SECONDS: "60",
        READ_EVERY: "1",
        RESEND_EVERY: "20",
        RETRIES: "0",
        ...env,
      },
    });
    return stdout;
  }

  it("E10 약속한 속도로 다 도착한 단계는 건너뛴 도착 0, 성공 제출 초당 100건으로 센다", async () => {
    // 유지 60초 동안 정확히 100 × 60 = 6,000건이 도착했다(상승 구간은 집계하지 않는다)
    const stdout = await summarize([{ rate: 100, started: 6000 }]);
    const row = stdout.split("\n").find((line) => line.startsWith("| 100 "));
    expect(row).toBeDefined();
    const cells = (row ?? "").split("|").map((cell) => cell.trim());
    expect(cells[3]).toBe("100"); // 성공 제출/s
    expect(cells[9]).toBe("0"); // 건너뛴 도착
    expect(cells[10]).toBe("안정");
  });

  it("E10 도착이 모자란 만큼만 건너뛴 도착으로 세고 1%를 넘으면 미달이다", async () => {
    const stdout = await summarize([{ rate: 150, started: 8000 }]);
    const row = stdout.split("\n").find((line) => line.startsWith("| 150 "));
    const cells = (row ?? "").split("|").map((cell) => cell.trim());
    expect(cells[9]).toBe("1000"); // 150 × 60 - 8,000
    expect(cells[10]).toBe("미달");
  });

  it("E10 판정은 초당 100건·60초·조회 1:1·재전송 5%·재시도 없음 구성에서만 보인다", async () => {
    const ok = await summarize([{ rate: 100, started: 6000 }]);
    expect(ok).toContain("E10 판정: 통과");

    const failed = await summarize([{ rate: 100, started: 6000, p95: 2500 }]);
    expect(failed).toContain("E10 판정: 미달");

    for (const env of [
      { READ_EVERY: "0" },
      { STAGE_SECONDS: "30" },
      { RESEND_EVERY: "0" },
      { RETRIES: "3" },
    ]) {
      const stdout = await summarize(
        [{ rate: 100, started: env.STAGE_SECONDS === "30" ? 3000 : 6000 }],
        env,
      );
      expect(stdout).toContain("E10 판정: 없음");
      expect(stdout).not.toContain("E10 판정: 통과");
    }
  });

  it("E10 100건 단계가 없는 실행에는 E10 판정이 없다", async () => {
    const stdout = await summarize([{ rate: 150, started: 9000 }]);
    expect(stdout).toContain("E10 판정: 없음");
  });
});
