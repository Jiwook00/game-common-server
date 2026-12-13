// k6 시나리오: VUS명이 동시에 점수를 제출하고 랭킹을 읽는다(E1~E4).
// 직접 돌리지 말고 loadtest/run.sh로 돌린다. 준비 → 부하 → 검증이 한 번에 돈다.
//
// 플레이어 한 명 = VU 하나(p1, p2, …). VU마다 ITERATIONS번 반복하고, 반복마다
//   1. 고유한 requestId(RUN_ID-v{VU}-i{반복})로 점수를 제출한다
//      RESEND_EVERY번째 반복은 같은 요청을 동시에 두 번 보낸다(재전송, 기록은 1개여야 한다)
//   2. 랭킹 Top 10과 내 순위를 읽는다(MODE=submit이면 건너뛴다)
// 점수는 (VU, 반복)으로 정해지는 값이라 verify.mjs가 DB의 점수와 다시 맞춰 본다.
import http from "k6/http";
import exec from "k6/execution";
import { Counter, Rate, Trend } from "k6/metrics";

const BASE_URL = required("BASE_URL").replace(/\/$/, "");
const GAME_KEY = required("GAME_KEY");
const RUN_ID = required("RUN_ID");
const VUS = Number(__ENV.VUS || 1000);
const ITERATIONS = Number(__ENV.ITERATIONS || 10);
const RESEND_EVERY = Number(__ENV.RESEND_EVERY || 5);
const MAX_SCORE = Number(__ENV.MAX_SCORE || 1000000);
const MODE = __ENV.MODE || "mixed";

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

const submitDuration = new Trend("submit_duration", true);
const rankingDuration = new Trend("ranking_duration", true);
const submitRequests = new Counter("submit_requests");
const rankingRequests = new Counter("ranking_requests");
const submitFailed = new Rate("submit_failed");
const rankingFailed = new Rate("ranking_failed");
const uniqueSubmits = new Counter("unique_submits");
const resendPairs = new Counter("resend_pairs");
const resendMismatch = new Counter("resend_mismatch");
const status5xx = new Counter("status_5xx");
const status4xx = new Counter("status_4xx");
const networkErrors = new Counter("network_errors");

const headers = { "Content-Type": "application/json", "X-Game-Key": GAME_KEY };

/** verify.mjs의 scoreFor와 같은 식이다 */
export function scoreFor(vu, iteration) {
  return (vu * 7919 + iteration * 104729) % (MAX_SCORE + 1);
}

export default function () {
  const vu = exec.vu.idInTest;
  const iteration = exec.vu.iterationInScenario;
  const playerId = `p${vu}`;

  if (MODE !== "read") submit(vu, iteration, playerId);
  if (MODE !== "submit") readRanking(playerId);
}

function submit(vu, iteration, playerId) {
  const requestId = `${RUN_ID}-v${vu}-i${iteration}`;
  const body = JSON.stringify({
    playerId,
    requestId,
    score: scoreFor(vu, iteration),
    metadata: { vu, iteration },
  });
  const request = {
    method: "POST",
    url: `${BASE_URL}/scores`,
    body,
    params: { headers, tags: { name: "POST /scores" } },
  };
  uniqueSubmits.add(1);

  if (iteration % RESEND_EVERY === 0) {
    // 같은 requestId를 동시에 두 번 보낸다. 하나는 201, 하나는 200이어야 한다
    const responses = http.batch([request, request]);
    responses.forEach((response) => recordSubmit(response, requestId));
    const statuses = responses.map((r) => r.status).sort();
    resendPairs.add(1);
    if (statuses[0] !== 200 || statuses[1] !== 201) resendMismatch.add(1);
  } else {
    recordSubmit(http.post(request.url, body, request.params), requestId);
  }
}

function recordSubmit(response, requestId) {
  submitRequests.add(1);
  submitDuration.add(response.timings.duration);
  const failed = response.status !== 201 && response.status !== 200;
  submitFailed.add(failed);
  if (failed) {
    recordStatus(response.status);
    // verify.mjs가 이 줄로 "오류를 받은 요청"과 "조용히 사라진 요청"을 가른다
    console.log(`FAILED_SUBMIT ${requestId} ${response.status}`);
  }
}

function recordStatus(status) {
  if (status === 0) networkErrors.add(1);
  else if (status >= 500) status5xx.add(1);
  else status4xx.add(1);
}

function readRanking(playerId) {
  const response = http.get(
    `${BASE_URL}/rankings?limit=10&playerId=${playerId}`,
    { headers, tags: { name: "GET /rankings" } },
  );
  rankingRequests.add(1);
  rankingDuration.add(response.timings.duration);
  rankingFailed.add(response.status !== 200);
  if (response.status !== 200) recordStatus(response.status);
}

function required(name) {
  const value = __ENV[name];
  if (!value) throw new Error(`환경 변수 ${name}가 없다`);
  return value;
}
