// game-common-server 클라이언트. 이 파일 하나를 게임에 복사해 쓴다(의존성 없음, 브라우저·Node 22).
//
//   import { createGameClient } from "./gcs-client.js";
//   const client = createGameClient({ baseUrl: "https://서버 주소", gameKey: "gcs_..." });
//   await client.submitScore({ playerId: "kim", score: 8200 });
//   const { rankings, me } = await client.getRankings({ limit: 10, playerId: "kim" });
//
// 게임 ID는 보내지 않는다. 게임 키가 곧 게임이다(docs/scores.md).

/**
 * @typedef {object} RankingEntry
 * @property {number} rank
 * @property {string} playerId
 * @property {number} score
 * @property {Record<string, unknown> | null} metadata
 */

/**
 * @typedef {object} StoredScore
 * @property {string} playerId
 * @property {string} requestId
 * @property {number} score
 * @property {Record<string, unknown> | null} metadata
 * @property {string} createdAt
 */

/**
 * @typedef {object} StartedSession
 * @property {string} sessionToken 점수를 제출할 때 함께 보낸다
 * @property {string} sessionId 판 ID. 점수의 `requestId`로 쓴다
 * @property {string} startedAt 서버가 판을 시작시킨 시각(ISO 8601)
 */

/**
 * @typedef {object} Rankings
 * @property {RankingEntry[]} rankings
 * @property {RankingEntry | null} [me] `playerId`를 줬을 때만 있고, 기록이 없으면 null
 */

/** 서버가 2xx가 아닌 응답을 돌려줬다 */
export class GameServerError extends Error {
  /**
   * @param {number} status HTTP 상태 코드(401 키 오류, 403 미등록 출처, 400 규칙 위반, 404 토큰을 쓰지 않는 게임의 판 시작, 409 요청 ID 재사용)
   * @param {string} message
   */
  constructor(status, message) {
    super(message);
    this.name = "GameServerError";
    this.status = status;
  }
}

/**
 * @param {object} options
 * @param {string} options.baseUrl 게임 서버 주소. 예: `http://localhost:3000`
 * @param {string} options.gameKey 관리자 API가 발급한 게임 키(`gcs_...`)
 * @param {typeof fetch} [options.fetch] 테스트에서 바꿔 끼울 때만 쓴다
 */
export function createGameClient({
  baseUrl,
  gameKey,
  fetch = globalThis.fetch,
}) {
  const base = baseUrl.replace(/\/+$/, "");

  /**
   * @param {string} path
   * @param {RequestInit} [init]
   */
  async function call(path, init = {}) {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        "X-Game-Key": gameKey,
        ...(init.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      },
    });
    const body = /** @type {unknown} */ (
      await response.json().catch(() => null)
    );
    if (!response.ok) {
      const message =
        typeof body === "object" && body !== null && "message" in body
          ? String(body.message)
          : response.statusText;
      throw new GameServerError(response.status, message);
    }
    return body;
  }

  return {
    /**
     * 판을 시작한다. 판 시작 토큰을 켠 게임만 쓰고, 끈 게임은 404(`GameServerError`)다.
     * 점수를 올릴 때 받은 `sessionToken`을 `submitScore`에 넘긴다. 서버가 판 ID를
     * `requestId`로 쓰므로 한 판은 한 번만 기록된다.
     * @returns {Promise<StartedSession>}
     */
    async startSession() {
      return /** @type {StartedSession} */ (
        await call("/sessions", { method: "POST" })
      );
    },

    /**
     * 점수를 올린다. 같은 `requestId`로 다시 보내도 기록은 하나이고 처음 결과가 돌아온다.
     * 네트워크 오류로 응답을 못 받았다면 같은 `requestId`로 다시 보낸다.
     * @param {object} entry
     * @param {string} entry.playerId 1~64자. 영문, 숫자, `_ . : @ -`
     * @param {number} entry.score 0 이상 게임의 `maxScore` 이하인 정수
     * @param {Record<string, unknown>} [entry.metadata] 선택. 1,024바이트 이하 JSON 객체
     * @param {string} [entry.requestId] 생략하면 제출마다 새로 만든다. 판 시작 토큰을 쓰면 판 ID(`sessionId`)다
     * @param {string} [entry.sessionToken] `startSession`이 준 토큰. 토큰을 켠 게임은 필수다
     * @returns {Promise<StoredScore>}
     */
    async submitScore({
      playerId,
      score,
      metadata,
      sessionToken,
      requestId = sessionToken === undefined ? crypto.randomUUID() : undefined,
    }) {
      return /** @type {StoredScore} */ (
        await call("/scores", {
          method: "POST",
          body: JSON.stringify({
            playerId,
            requestId,
            score,
            metadata,
            sessionToken,
          }),
        })
      );
    },

    /**
     * 랭킹을 읽는다. 순서는 게임을 등록할 때 정한 `scoreOrder`를 따른다.
     * @param {object} [query]
     * @param {number} [query.limit] 1~100, 기본 10
     * @param {string} [query.playerId] 주면 Top N 밖이어도 이 플레이어의 순위(`me`)를 준다
     * @returns {Promise<Rankings>}
     */
    async getRankings({ limit, playerId } = {}) {
      const query = new URLSearchParams();
      if (limit !== undefined) query.set("limit", String(limit));
      if (playerId !== undefined) query.set("playerId", playerId);
      const suffix = query.size === 0 ? "" : `?${query.toString()}`;
      return /** @type {Rankings} */ (await call(`/rankings${suffix}`));
    },
  };
}
