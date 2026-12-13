// k6 시나리오: VUS명이 동시에 점수를 제출하고 랭킹을 읽는다(E1~E4).
// 직접 돌리지 말고 loadtest/run.sh로 돌린다. 준비 → 부하 → 검증이 한 번에 돈다.
//
// 플레이어 한 명 = VU 하나(p1, p2, …). VU마다 ITERATIONS번 반복하고, 반복마다
//   1. 고유한 requestId(RUN_ID-v{VU}-i{반복})로 점수를 제출한다
//      RESEND_EVERY번째 반복은 같은 요청을 동시에 두 번 보낸다(재전송, 기록은 1개여야 한다)
//      RETRIES를 주면 성공을 받지 못한 요청을 같은 requestId로 그만큼 다시 보낸다(실제 클라이언트처럼)
//   2. 랭킹 Top 10과 내 순위를 읽는다(MODE=submit이면 건너뛴다)
// 점수는 (VU, 반복)으로 정해지는 값이라 verify.mjs가 DB의 점수와 다시 맞춰 본다.
import { sleep } from "k6";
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
const RETRIES = Number(__ENV.RETRIES || 0);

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
const status503 = new Counter("status_503");
const missingRetryAfter = new Counter("missing_retry_after");
const status4xx = new Counter("status_4xx");
const networkErrors = new Counter("network_errors");
const retries = new Counter("retries");
const gaveUp = new Counter("gave_up");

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

  let ok;
  if (iteration % RESEND_EVERY === 0) {
    // 같은 requestId를 동시에 두 번 보낸다. 하나는 201, 하나는 200이어야 한다
    const responses = http.batch([request, request]);
    const results = responses.map(recordSubmit);
    ok = results.some(Boolean);
    const statuses = responses.map((r) => r.status).sort();
    resendPairs.add(1);
    if (statuses[0] !== 200 || statuses[1] !== 201) resendMismatch.add(1);
  } else {
    ok = recordSubmit(http.post(request.url, body, request.params));
  }

  for (let attempt = 1; !ok && attempt <= RETRIES; attempt += 1) {
    sleep(attempt * 0.5 + Math.random() * 0.5);
    retries.add(1);
    ok = recordSubmit(http.post(request.url, body, request.params));
  }
  if (!ok) {
    gaveUp.add(1);
    // verify.mjs가 이 줄로 "오류를 받은 요청"과 "조용히 사라진 요청"을 가른다
    console.log(`GAVE_UP ${requestId}`);
  }
}

/** 시도 하나를 센다. 성공(201·200)이면 true */
function recordSubmit(response) {
  submitRequests.add(1);
  submitDuration.add(response.timings.duration);
  const failed = response.status !== 201 && response.status !== 200;
  submitFailed.add(failed);
  if (failed) recordStatus(response);
  return !failed;
}

function recordStatus({ status, headers }) {
  if (status === 0) networkErrors.add(1);
  else if (status >= 500) status5xx.add(1);
  else status4xx.add(1);
  if (status === 503) {
    status503.add(1);
    missingRetryAfter.add(headers["Retry-After"] ? 0 : 1);
  }
}

function readRanking(playerId) {
  const response = http.get(
    `${BASE_URL}/rankings?limit=10&playerId=${playerId}`,
    { headers, tags: { name: "GET /rankings" } },
  );
  rankingRequests.add(1);
  rankingDuration.add(response.timings.duration);
  rankingFailed.add(response.status !== 200);
  if (response.status !== 200) recordStatus(response);
}

function required(name) {
  const value = __ENV[name];
  if (!value) throw new Error(`환경 변수 ${name}가 없다`);
  return value;
}
