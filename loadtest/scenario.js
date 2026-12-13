// k6 시나리오 — 한계 시험(스트레스, 닫힌 부하): VUS명이 동시에 점수를 제출하고 랭킹을 읽는다(E1, E2, E10, E11).
// 직접 돌리지 말고 SCENARIO=stress로 loadtest/run.sh(npm run loadtest:stress)를 쓴다. 준비 → 부하 → 검증이 한 번에 돈다.
//
// 플레이어 한 명 = VU 하나(p1, p2, …). VU마다 ITERATIONS번 반복하고, 반복마다
//   1. 고유한 requestId(RUN_ID-v{VU}-i{반복})로 점수를 제출한다
//      RESEND_EVERY번째 반복은 같은 요청을 동시에 두 번 보낸다(재전송, 기록은 1개여야 한다)
//      RETRIES를 주면 성공을 받지 못한 요청을 같은 requestId로 그만큼 다시 보낸다(실제 클라이언트처럼)
//   2. 랭킹 Top 10과 내 순위를 읽는다(MODE=submit이면 건너뛴다)
// VU는 응답을 받자마자 다음 반복을 시작한다. 서버가 느려져도 요청 수가 줄 뿐 도착이 늘지 않는
// "닫힌 부하"라서 한 게임의 커밋 천장을 늘 넘긴다. 도착률을 정해 재는 시험은 arrival.js다.
// 점수는 (VU, 반복)으로 정해지는 값이라 verify.mjs가 DB의 점수와 다시 맞춰 본다.
import exec from "k6/execution";
import { MAX_SCORE, MODE, RESEND_EVERY, readRanking, submit } from "./lib.js";

const VUS = Number(__ENV.VUS || 1000);
const ITERATIONS = Number(__ENV.ITERATIONS || 10);

export const options = {
  discardResponseBodies: true,
  scenarios: {
    players: {
      executor: "per-vu-iterations",
      vus: VUS,
      iterations: ITERATIONS,
      maxDuration: "15m",
    },
  },
  summaryTrendStats: ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max"],
};

/** verify.mjs의 scoreFor와 같은 식이다 */
export function scoreFor(vu, iteration) {
  return (vu * 7919 + iteration * 104729) % (MAX_SCORE + 1);
}

export default function () {
  const vu = exec.vu.idInTest;
  const iteration = exec.vu.iterationInScenario;
  const playerId = `p${vu}`;

  if (MODE !== "read") {
    submit({
      requestId: `${__ENV.RUN_ID}-v${vu}-i${iteration}`,
      playerId,
      score: scoreFor(vu, iteration),
      metadata: { vu, iteration },
      resend: iteration % RESEND_EVERY === 0,
    });
  }
  if (MODE !== "submit") readRanking(playerId);
}
