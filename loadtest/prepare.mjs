// 부하 테스트용 게임을 관리자 API로 새로 등록한다. 기존 게임 데이터와 섞이지 않게
// 실행마다 다른 게임 ID(load-{RUN_ID})를 쓴다. 표준 출력에 셸 변수 두 줄을 쓴다.
//   GAME_ID=load-…
//   GAME_KEY=gcs_…
// 필요한 환경 변수: BASE_URL, ADMIN_TOKEN, RUN_ID. 선택: SCORE_ORDER(desc), MAX_SCORE(1000000)
import { env, exit } from "node:process";

const baseUrl = need("BASE_URL").replace(/\/$/, "");
const runId = need("RUN_ID");
const gameId = `load-${runId.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

const response = await fetch(`${baseUrl}/admin/games`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${need("ADMIN_TOKEN")}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    id: gameId,
    name: `부하 테스트 ${runId}`,
    scoreOrder: env["SCORE_ORDER"] ?? "desc",
    maxScore: Number(env["MAX_SCORE"] ?? 1_000_000),
  }),
});
/** @type {unknown} */
const body = await response.json();
if (
  response.status !== 201 ||
  typeof body !== "object" ||
  body === null ||
  !("gameKey" in body) ||
  typeof body.gameKey !== "string"
) {
  console.error(`게임 등록 실패: ${String(response.status)}`, body);
  exit(1);
}
console.log(`GAME_ID=${gameId}`);
console.log(`GAME_KEY=${body.gameKey}`);

/** @param {string} name */
function need(name) {
  const value = env[name];
  if (value === undefined || value === "") {
    console.error(`환경 변수 ${name}가 없다`);
    exit(1);
  }
  return value;
}
