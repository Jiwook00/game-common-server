// k6 시나리오 둘(scenario.js, arrival.js)이 함께 쓰는 설정·지표·요청 함수.
// 직접 돌리지 않는다. loadtest/run.sh가 SCENARIO에 맞는 파일을 고른다.
import { sleep } from "k6";
import http from "k6/http";
import { Counter, Rate, Trend } from "k6/metrics";

export const BASE_URL = required("BASE_URL").replace(/\/$/, "");
export const GAME_KEY = required("GAME_KEY");
export const RUN_ID = required("RUN_ID");
export const MAX_SCORE = Number(__ENV.MAX_SCORE || 1000000);
export const MODE = __ENV.MODE || "mixed";
export const RETRIES = Number(__ENV.RETRIES || 0);
/** n번째 제출마다 같은 요청을 동시에 두 번 보낸다. 0이면 하지 않는다 */
export const RESEND_EVERY = Number(__ENV.RESEND_EVERY || 0);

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

/**
 * 점수 하나를 제출한다. resend이면 같은 요청을 동시에 두 번 보낸다(기록은 1개여야 한다).
 * tags는 지표에 붙일 태그(열린 부하의 단계)다.
 * RETRIES를 주면 성공을 받지 못한 요청을 같은 requestId로 그만큼 다시 보낸다(실제 클라이언트처럼).
 */
export function submit({ requestId, playerId, score, metadata, resend, tags }) {
  const body = JSON.stringify({ playerId, requestId, score, metadata });
  const request = {
    method: "POST",
    url: `${BASE_URL}/scores`,
    body,
    params: { headers, tags: { name: "POST /scores" } },
  };
  uniqueSubmits.add(1, tags);

  let ok;
  if (resend) {
    // 같은 requestId를 동시에 두 번 보낸다. 하나는 201, 하나는 200이어야 한다
    const responses = http.batch([request, request]);
    const results = responses.map((r) => recordSubmit(r, tags));
    ok = results.some(Boolean);
    const statuses = responses.map((r) => r.status).sort();
    resendPairs.add(1, tags);
    if (statuses[0] !== 200 || statuses[1] !== 201) resendMismatch.add(1, tags);
  } else {
    ok = recordSubmit(http.post(request.url, body, request.params), tags);
  }

  for (let attempt = 1; !ok && attempt <= RETRIES; attempt += 1) {
    sleep(attempt * 0.5 + Math.random() * 0.5);
    retries.add(1, tags);
    ok = recordSubmit(http.post(request.url, body, request.params), tags);
  }
  if (!ok) {
    gaveUp.add(1, tags);
    // verify.mjs가 이 줄로 "오류를 받은 요청"과 "조용히 사라진 요청"을 가른다
    console.log(`GAVE_UP ${requestId}`);
  }
}

/** 랭킹 Top 10과 내 순위를 읽는다 */
export function readRanking(playerId, tags) {
  const response = http.get(
    `${BASE_URL}/rankings?limit=10&playerId=${playerId}`,
    { headers, tags: { name: "GET /rankings" } },
  );
  rankingRequests.add(1, tags);
  rankingDuration.add(response.timings.duration, tags);
  rankingFailed.add(response.status !== 200, tags);
  if (response.status !== 200) recordStatus(response, tags);
}

/** 시도 하나를 센다. 성공(201·200)이면 true */
function recordSubmit(response, tags) {
  submitRequests.add(1, tags);
  submitDuration.add(response.timings.duration, tags);
  const failed = response.status !== 201 && response.status !== 200;
  submitFailed.add(failed, tags);
  if (failed) recordStatus(response, tags);
  return !failed;
}

function recordStatus({ status, headers }, tags) {
  if (status === 0) networkErrors.add(1, tags);
  else if (status >= 500) status5xx.add(1, tags);
  else status4xx.add(1, tags);
  if (status === 503) {
    status503.add(1, tags);
    missingRetryAfter.add(headers["Retry-After"] ? 0 : 1, tags);
  }
}

export function required(name) {
  const value = __ENV[name];
  if (!value) throw new Error(`환경 변수 ${name}가 없다`);
  return value;
}
