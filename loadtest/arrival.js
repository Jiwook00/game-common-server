// k6 시나리오 — 열린 부하(도착률): 한 게임에 초당 N건의 제출이 꾸준히 들어올 때 안정적인가(T3, E10).
// 직접 돌리지 말고 SCENARIO=arrival로 loadtest/run.sh(npm run loadtest)를 쓴다.
//
// 닫힌 부하(scenario.js)는 응답을 받은 VU가 곧바로 다음 요청을 보내 서버가 느려지면 요청도 줄어든다.
// 여기서는 서버가 느려도 약속한 속도로 새 요청이 계속 도착한다(ramping-arrival-rate).
// RATES의 초당 건수마다 STAGE_SECONDS초씩 단계를 만들고, 단계 사이에 GAP_SECONDS초 쉰다
// (앞 단계가 밀어 둔 줄을 비우고 다음 단계를 시작하게).
// 시나리오는 하나이고 VU 풀을 함께 쓴다. 지표는 도착한 시각으로 단계(`stage` 태그 = 초당 건수)를 붙인다. 목표 속도에 오르는 첫 1초와
// 내리는 구간, 쉬는 구간은 단계에 넣지 않는다(`gap`). 단계 표는 속도가 일정한 유지 구간만 센다.
//
// 도착 하나(반복) = 서로 다른 플레이어의 제출 한 건(고유한 requestId RUN_ID-n{번호})이다.
//   READ_EVERY번째 도착마다 랭킹 Top 10과 내 순위를 읽는다(기본 1: 제출 한 건에 조회 한 건)
//   RESEND_EVERY번째 도착은 같은 요청을 동시에 두 번 보낸다(기본 20: 5%, 기록은 1개여야 한다)
// 초당 건수는 고유한 제출 수다. 재전송과 조회는 그 위에 얹힌다.
// 점수는 번호로 정해지는 값이라 verify.mjs가 DB의 점수와 다시 맞춰 본다.
import exec from "k6/execution";
import { MAX_SCORE, RESEND_EVERY, readRanking, submit } from "./lib.js";

const RATES = (__ENV.RATES || "50,100,150,200,250,300,350,400")
  .split(",")
  .map(Number);
const STAGE_SECONDS = Number(__ENV.STAGE_SECONDS || 60);
const GAP_SECONDS = Number(__ENV.GAP_SECONDS || 10);
const PLAYERS = Number(__ENV.PLAYERS || 1000);
const READ_EVERY = Number(__ENV.READ_EVERY ?? 1);
/** 서버가 느려져도 새 요청을 보낼 VU가 모자라 건너뛰는 일이 없도록 미리 넉넉히 만든다 */
const PRE_VUS = Number(__ENV.PRE_VUS || 300);
const MAX_VUS = Number(__ENV.MAX_VUS || 800);

// 단계 하나 = 1초에 걸쳐 목표 속도로 올림 → STAGE_SECONDS 유지 → 1초에 걸쳐 0으로 → GAP_SECONDS 쉼
const BLOCK_SECONDS = STAGE_SECONDS + GAP_SECONDS + 2;
const stages = RATES.flatMap((rate) => [
  { target: rate, duration: "1s" },
  { target: rate, duration: `${STAGE_SECONDS}s` },
  { target: 0, duration: "1s" },
  { target: 0, duration: `${GAP_SECONDS}s` },
]);

// 하위 지표(단계별 값)는 임계값을 걸어야 summary.json에 나온다. 판정은 summary.mjs가 하므로
// 여기 임계값은 항상 참이다(k6가 실패로 끝나 검증을 건너뛰지 않게).
const thresholds = {};
for (const rate of RATES) {
  for (const [metric, rule] of [
    ["submit_duration", "max>=0"],
    ["ranking_duration", "max>=0"],
    ["submit_failed", "rate>=0"],
    ["ranking_failed", "rate>=0"],
    ["submit_requests", "count>=0"],
    ["ranking_requests", "count>=0"],
    ["unique_submits", "count>=0"],
    ["gave_up", "count>=0"],
    ["resend_mismatch", "count>=0"],
    ["status_503", "count>=0"],
    ["status_5xx", "count>=0"],
    ["network_errors", "count>=0"],
    ["missing_retry_after", "count>=0"],
  ]) {
    thresholds[`${metric}{stage:${rate}}`] = [rule];
  }
}

export const options = {
  discardResponseBodies: true,
  scenarios: {
    arrivals: {
      executor: "ramping-arrival-rate",
      startRate: 0,
      timeUnit: "1s",
      preAllocatedVUs: PRE_VUS,
      maxVUs: MAX_VUS,
      stages,
      gracefulStop: "30s",
    },
  },
  thresholds,
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
};

/** verify.mjs의 scoreFor와 같은 식이다 */
export function scoreFor(n) {
  return (n * 7919 + 17) % (MAX_SCORE + 1);
}

/** 도착한 시각이 어느 단계의 유지 구간인지. 올리는 1초, 내리는 구간, 쉬는 구간은 "gap" */
function stageAt(elapsedMs) {
  const block = Math.floor(elapsedMs / 1000 / BLOCK_SECONDS);
  const within = elapsedMs / 1000 - block * BLOCK_SECONDS;
  const rate = RATES[block];
  return rate !== undefined && within >= 1 && within < STAGE_SECONDS + 1
    ? String(rate)
    : "gap";
}

export default function () {
  const n = exec.scenario.iterationInTest;
  const tags = { stage: stageAt(exec.instance.currentTestRunDuration) };
  const playerId = `p${(n % PLAYERS) + 1}`;

  submit({
    requestId: `${__ENV.RUN_ID}-n${n}`,
    playerId,
    score: scoreFor(n),
    metadata: { n },
    resend: RESEND_EVERY > 0 && n % RESEND_EVERY === 0,
    tags,
  });
  if (READ_EVERY > 0 && n % READ_EVERY === 0) readRanking(playerId, tags);
}
