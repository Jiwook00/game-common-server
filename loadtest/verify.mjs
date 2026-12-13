// 부하 테스트의 정합성을 PostgreSQL·Redis·API에서 직접 확인한다(E1, E2).
//   node loadtest/verify.mjs snapshot  부하 전에 Redis 명령 통계를 남긴다
//   node loadtest/verify.mjs check     부하 뒤에 검증하고 결과 표를 출력한다
// 필요한 환경 변수: DATABASE_URL, REDIS_URL, BASE_URL, GAME_ID, GAME_KEY, RUN_ID, OUT
// 시나리오 값(SCENARIO, VUS, ITERATIONS, RATES, PLAYERS, RESEND_EVERY, MAX_SCORE, MODE)은 run.sh가 k6와 같은 값을 넘긴다.
import { readFile, writeFile } from "node:fs/promises";
import { argv, env, exit } from "node:process";
import { Redis } from "ioredis";
import pg from "pg";

const baseUrl = need("BASE_URL").replace(/\/$/, "");
const gameId = need("GAME_ID");
const out = need("OUT");
const vus = Number(env["VUS"] ?? 1000);
const iterations = Number(env["ITERATIONS"] ?? 10);
const scenario = env["SCENARIO"] ?? "stress";
const resendEvery = Number(env["RESEND_EVERY"] ?? 5);
const players = Number(env["PLAYERS"] ?? 1000);
const maxScore = Number(env["MAX_SCORE"] ?? 1_000_000);
// MODE(제출만·조회만)는 한계 시험에만 있다. 열린 부하는 항상 제출하므로 제출 정합성을 늘 검증한다
const mode = scenario === "arrival" ? "mixed" : (env["MODE"] ?? "mixed");
const orderKey = `gcs:rankings:{${gameId}}:order`;
const playersKey = `gcs:rankings:{${gameId}}:players`;

const redis = new Redis(need("REDIS_URL"), { maxRetriesPerRequest: 1 });
try {
  if (argv[2] === "snapshot") {
    await writeFile(`${out}/redis-before.json`, JSON.stringify(await stats()));
  } else if (argv[2] === "check") {
    const pool = new pg.Pool({ connectionString: need("DATABASE_URL") });
    try {
      exit((await check(pool)) ? 0 : 1);
    } finally {
      await pool.end();
    }
  } else {
    console.error("사용법: verify.mjs snapshot|check");
    exit(1);
  }
} finally {
  redis.disconnect();
}

/** scenario.js의 scoreFor와 같은 식이다
 * @param {number} vu @param {number} iteration */
function scoreFor(vu, iteration) {
  return (vu * 7919 + iteration * 104729) % (maxScore + 1);
}

/** arrival.js의 scoreFor와 같은 식이다
 * @param {number} n */
function arrivalScoreFor(n) {
  return (n * 7919 + 17) % (maxScore + 1);
}

/**
 * 보낸 요청 목록. 닫힌 부하는 (VU, 반복)으로 다 정해진다. 열린 부하는 도착이
 * 0번부터 빠짐없이 이어지므로 k6 요약의 고유 제출 수만큼을 센다.
 * @returns {Promise<Map<string, { playerId: string, score: number, resend: boolean }>>}
 */
async function expectedRequests() {
  /** @type {Map<string, { playerId: string, score: number, resend: boolean }>} */
  const expected = new Map();
  const runId = need("RUN_ID");
  if (scenario === "stress") {
    for (let vu = 1; vu <= vus; vu += 1) {
      for (let i = 0; i < iterations; i += 1) {
        expected.set(`${runId}-v${String(vu)}-i${String(i)}`, {
          playerId: `p${String(vu)}`,
          score: scoreFor(vu, i),
          resend: resendEvery > 0 && i % resendEvery === 0,
        });
      }
    }
    return expected;
  }
  /** @type {unknown} */
  const raw = JSON.parse(await readFile(`${out}/summary.json`, "utf8"));
  const summary =
    /** @type {{ metrics: Record<string, Record<string, number>> }} */ (raw);
  const sent = summary.metrics["unique_submits"]?.["count"] ?? 0;
  for (let n = 0; n < sent; n += 1) {
    expected.set(`${runId}-n${String(n)}`, {
      playerId: `p${String((n % players) + 1)}`,
      score: arrivalScoreFor(n),
      resend: resendEvery > 0 && n % resendEvery === 0,
    });
  }
  return expected;
}

/** Redis 명령별 누적 호출 수. 스크립트 안에서 부른 명령도 센다 */
async function stats() {
  const info = await redis.info("commandstats");
  /** @type {Record<string, number>} */
  const calls = {};
  for (const [, name, count] of info.matchAll(/cmdstat_(\w+):calls=(\d+)/g)) {
    if (name !== undefined && count !== undefined) calls[name] = Number(count);
  }
  return calls;
}

/** @param {pg.Pool} pool */
async function check(pool) {
  /** @type {[string, string, string, boolean][]} */
  const rows = [];
  /** @param {string} name @param {unknown} expected @param {unknown} actual @param {boolean} [pass] */
  const row = (name, expected, actual, pass = expected === actual) => {
    rows.push([name, String(expected), String(actual), pass]);
  };

  const [game] = /** @type {{ score_order: string }[]} */ (
    await query(pool, "SELECT score_order FROM games WHERE id = $1", [gameId])
  );
  if (game === undefined) throw new Error(`게임 ${gameId}가 없다`);
  const direction = game.score_order === "asc" ? "ASC" : "DESC";

  // E1 누락·중복·재전송
  if (mode !== "read") {
    const expected = await expectedRequests();
    const records =
      /** @type {{ request_id: string, player_id: string, score: number }[]} */ (
        await query(
          pool,
          "SELECT request_id, player_id, score FROM scores WHERE game_id = $1",
          [gameId],
        )
      );
    /** @type {Map<string, number>} */
    const seen = new Map();
    let mismatched = 0;
    for (const record of records) {
      seen.set(record.request_id, (seen.get(record.request_id) ?? 0) + 1);
      const sent = expected.get(record.request_id);
      if (
        sent !== undefined &&
        (sent.playerId !== record.player_id || sent.score !== record.score)
      ) {
        mismatched += 1;
      }
    }
    // k6가 재시도까지 끝내 성공(201·200)을 받지 못한 요청을 남긴 줄
    const log = await readFile(`${out}/k6-console.log`, "utf8").catch(() => "");
    // k6 파일 로그의 msg="…" 끝에 붙은 따옴표는 요청 ID가 아니다.
    const rejected = new Set(
      [...log.matchAll(/GAVE_UP ([^"\s]+)/g)].flatMap(([, id]) =>
        id === undefined ? [] : [id],
      ),
    );
    const missing = [...expected.keys()].filter((id) => !seen.has(id));
    const silent = missing.filter((id) => !rejected.has(id)).length;
    const unexpected = [...seen.keys()].filter((id) => !expected.has(id));
    const duplicated = [...seen.values()].filter((n) => n > 1).length;
    const resent = [...expected].filter(
      ([id, sent]) => sent.resend && !rejected.has(id),
    );
    const resentOnce = resent.filter(([id]) => seen.get(id) === 1).length;

    // 재시도가 없으면 한계를 넘겨 503을 받은 요청이 DB에 없는 것은 정상이다(다시 보내라는 응답이었다).
    // 그 판정은 오류율 기준(E10·단계 표)이 하고, 여기서는 정합성(E1)만 합격·불합격으로 가른다.
    // 재시도를 켰다면(E11) 보낸 요청이 모두 기록되고 끝내 200/201을 받지 못한 요청이 0이어야 한다
    const retriesOn = Number(env["RETRIES"] ?? 0) > 0;
    const tag = retriesOn ? "E10·E11 " : "참고: ";
    row(
      `${tag}보낸 고유 요청 수 = DB 기록 수(재시도 ${env["RETRIES"] ?? "0"}회)`,
      expected.size,
      records.length,
      !retriesOn || expected.size === records.length,
    );
    row(
      `${tag}누락(보냈는데 DB에 없음)`,
      0,
      missing.length,
      !retriesOn || missing.length === 0,
    );
    row(
      `${tag}끝내 200/201을 받지 못한 요청(오류 응답이나 응답 없음)`,
      0,
      rejected.size,
      !retriesOn || rejected.size === 0,
    );
    row("E1 성공 응답을 받았는데 DB에 없음(조용한 누락)", 0, silent);
    row("E1 보내지 않은 기록", 0, unexpected.length);
    row("E1 request_id 중복", 0, duplicated);
    row(
      "E1 성공 응답을 받은 재전송 요청의 기록이 1개",
      resent.length,
      resentOnce,
    );
    row("E1 기록 내용(플레이어·점수)이 보낸 값과 다름", 0, mismatched);
    row(
      "참고: 끝내 오류만 받았지만 DB에 있는 요청",
      "-",
      [...rejected].filter((id) => seen.has(id)).length,
      true,
    );
  }

  // E2 Redis 랭킹 = DB 기준
  const best =
    /** @type {{ member: string, player_id: string, score: number, rank: number }[]} */ (
      await query(
        pool,
        `SELECT lpad(id::text, 19, '0') AS member, player_id, score,
            (row_number() OVER (ORDER BY score ${direction}, id))::int AS rank
     FROM (SELECT DISTINCT ON (player_id) id, player_id, score
           FROM scores WHERE game_id = $1
           ORDER BY player_id, score ${direction}, id) best
     ORDER BY rank`,
        [gameId],
      )
    );
  const [last] = /** @type {{ id: string }[]} */ (
    await query(
      pool,
      "SELECT COALESCE(max(id), 0)::text AS id FROM scores WHERE game_id = $1",
      [gameId],
    )
  );
  const latest = (last?.id ?? "0").padStart(19, "0");

  const before = await redisState();
  row(
    "E2 부하 직후 Redis가 마지막 기록까지 반영(참고)",
    latest,
    before.revision,
    true,
  );
  // 한 번 조회하면 서버가 누락을 감지해 DB에서 다시 채운다(C5)
  await api("/rankings?limit=1");
  const after = await redisState();
  row("E2 조회 뒤 Redis 반영 위치 = DB 마지막 기록", latest, after.revision);
  row(
    "E2 Redis 전체 순서 = DB 정렬(플레이어 수)",
    best.length,
    after.order.length,
    sameList(
      after.order,
      best.map((r) => r.member),
    ),
  );
  row(
    "E2 Redis 플레이어 → 최고 기록 = DB",
    best.length,
    after.players.size,
    after.players.size === best.length &&
      best.every((r) => after.players.get(r.player_id) === r.member),
  );

  const top = /** @type {Rankings} */ (await api("/rankings?limit=100"));
  const topExpected = best
    .slice(0, 100)
    .map((r) => `${String(r.rank)}:${r.player_id}:${String(r.score)}`);
  row(
    "E2 API Top 100 = DB 정렬",
    topExpected.length,
    top.rankings.length,
    sameList(
      top.rankings.map(
        (e) => `${String(e.rank)}:${e.playerId}:${String(e.score)}`,
      ),
      topExpected,
    ),
  );

  let wrongMe = 0;
  for (let start = 0; start < best.length; start += 50) {
    const results = await Promise.all(
      best.slice(start, start + 50).map(async (r) => {
        const { me } = /** @type {Rankings} */ (
          await api(
            `/rankings?limit=1&playerId=${encodeURIComponent(r.player_id)}`,
          )
        );
        return me?.rank === r.rank && me.score === r.score;
      }),
    );
    wrongMe += results.filter((ok) => !ok).length;
  }
  row("E2 API 내 순위가 DB와 다른 플레이어", 0, wrongMe);

  /** @type {unknown} */
  const saved = JSON.parse(
    await readFile(`${out}/redis-before.json`, "utf8").catch(() => "{}"),
  );
  const before0 = /** @type {Record<string, number>} */ (saved);
  const now = await stats();
  /** @param {string} name */
  const delta = (name) => (now[name] ?? 0) - (before0[name] ?? 0);
  row("참고: 랭킹 재구성 횟수(Redis DEL 호출)", "-", delta("del"), true);
  row("참고: Redis EVAL 호출", "-", delta("eval"), true);

  const lines = [
    "| 항목 | 기대 | 결과 | 판정 |",
    "| --- | --- | --- | --- |",
    ...rows.map(
      ([name, e, a, pass]) =>
        `| ${name} | ${e} | ${a} | ${pass ? "✅" : "❌"} |`,
    ),
  ];
  console.log(lines.join("\n"));
  await writeFile(`${out}/verify.md`, `${lines.join("\n")}\n`);
  return rows.every(([, , , pass]) => pass);
}

async function redisState() {
  const [order, players] = await Promise.all([
    redis.zrange(orderKey, 0, -1),
    redis.hgetall(playersKey),
  ]);
  const revision = players["!revision"] ?? "(없음)";
  delete players["!revision"];
  return { revision, order, players: new Map(Object.entries(players)) };
}

/**
 * @typedef {{ rank: number, playerId: string, score: number }} Entry
 * @typedef {{ rankings: Entry[], me?: Entry | null }} Rankings
 */

/** @param {string} path @returns {Promise<unknown>} */
async function api(path) {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: { "X-Game-Key": need("GAME_KEY") },
  });
  if (!response.ok) throw new Error(`${path} → ${String(response.status)}`);
  return response.json();
}

/**
 * @param {pg.Pool} pool @param {string} text @param {unknown[]} values
 * @returns {Promise<unknown[]>}
 */
async function query(pool, text, values) {
  /** @type {pg.QueryResult<Record<string, unknown>>} */
  const result = await pool.query(text, values);
  return result.rows;
}

/** @param {string[]} a @param {string[]} b */
function sameList(a, b) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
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
