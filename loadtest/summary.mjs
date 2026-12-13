// 열린 부하(arrival.js)의 k6 요약(summary.json)을 단계별 표로 만든다. 판정은 여기서 한다(T3, E10).
//   OUT=loadtest/results/{RUN_ID} node loadtest/summary.mjs
// 한 단계가 "안정"인 조건: 전체 오류율 ≤ 1%, 제출 p95 ≤ 2초, 건너뛴 도착 ≤ 1%.
// 오류율은 제출·조회를 합친 실패한 HTTP 시도의 비율이다. 재전송은 시도로 센다.
import { readFile, writeFile } from "node:fs/promises";
import { env, exit } from "node:process";

const ERROR_LIMIT = 0.01;
const P95_LIMIT_MS = 2000;

const out = need("OUT");
const stageSeconds = Number(env["STAGE_SECONDS"] ?? 60);
const rates = (env["RATES"] ?? "50,100,150,200,250,300,350,400")
  .split(",")
  .map(Number);

/** @typedef {Record<string, number>} Values */
/** @type {unknown} */
const raw = JSON.parse(await readFile(`${out}/summary.json`, "utf8"));
const summary = /** @type {{ metrics: Record<string, Values> }} */ (raw);

/** @param {string} metric @param {string} stat @param {number} rate */
function stage(metric, stat, rate) {
  const values = summary.metrics[`${metric}{stage:${String(rate)}}`];
  return values?.[stat] ?? 0;
}

const lines = [
  "| 초당 목표 | 보낸 제출 | 성공 제출/s | 제출 오류 | 조회 오류 | 전체 오류 | 제출 p50 / p95 / p99 (ms) | 조회 p95 (ms) | 건너뛴 도착 | 판정 |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
];
let stable = 0;
for (const rate of rates) {
  const unique = stage("unique_submits", "count", rate);
  const submits = stage("submit_requests", "count", rate);
  const reads = stage("ranking_requests", "count", rate);
  const submitFails = stage("submit_failed", "passes", rate);
  const gaveUp = stage("gave_up", "count", rate);
  const readFails = stage("ranking_failed", "passes", rate);
  const attempts = submits + reads;
  const errorRate = attempts === 0 ? 1 : (submitFails + readFails) / attempts;
  const p95 = stage("submit_duration", "p(95)", rate);
  // 약속한 속도로 도착하지 못한(VU가 모자라 건너뛴) 제출. 올리는 1초 구간의 절반만큼 더 센다
  const dropped = Math.max(0, Math.round(rate * (stageSeconds + 0.5) - unique));
  const ok =
    errorRate <= ERROR_LIMIT &&
    p95 <= P95_LIMIT_MS &&
    dropped <= rate * stageSeconds * 0.01;
  if (ok) stable = Math.max(stable, rate);
  const percent = (/** @type {number} */ x) => `${(x * 100).toFixed(2)}%`;
  const ms = (/** @type {number} */ x) => Math.round(x).toLocaleString("en-US");
  lines.push(
    `| ${String(rate)} | ${unique.toLocaleString("en-US")} | ${((unique - gaveUp) / stageSeconds).toFixed(0)} | ${percent(submits === 0 ? 0 : submitFails / submits)} | ${percent(reads === 0 ? 0 : readFails / reads)} | ${percent(errorRate)} | ${ms(stage("submit_duration", "med", rate))} / ${ms(p95)} / ${ms(stage("submit_duration", "p(99)", rate))} | ${ms(stage("ranking_duration", "p(95)", rate))} | ${String(dropped)} | ${ok ? "안정" : "미달"} |`,
  );
}
lines.push(
  "",
  `기준: 전체 오류 ≤ ${percent1(ERROR_LIMIT)}, 제출 p95 ≤ ${String(P95_LIMIT_MS)}ms, 건너뛴 도착 ≤ 1%. 성공 제출/s는 끝내 성공 응답을 받은 고유 제출 수를 단계 시간(${String(stageSeconds)}초)으로 나눈 값이다.`,
  stable > 0
    ? `이번 측정에서 기준을 지킨 가장 높은 단계: **초당 ${String(stable)}건**`
    : "기준을 지킨 단계가 없다",
);
console.log(lines.join("\n"));
await writeFile(`${out}/stages.md`, `${lines.join("\n")}\n`);
exit(0);

/** @param {number} x */
function percent1(x) {
  return `${String(x * 100)}%`;
}

/** @param {string} name */
function need(name) {
  const value = env[name];
  if (value === undefined || value === "") {
    console.error(`환경 변수 ${name}가 없다`);
    exit(1);
  }
  return value;
}
