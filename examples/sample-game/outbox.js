// 보낼 점수 하나를 확정해 두는 곳. 응답을 놓치면 확정한 본문 그대로(같은 requestId로) 다시 보낸다.
// 재시도 때 화면의 입력칸을 다시 읽으면 같은 requestId에 다른 내용이 실려 409가 난다.

/**
 * @typedef {object} ScoreEntry
 * @property {string} playerId
 * @property {number} score
 * @property {string} [requestId] 생략하면 확정할 때 만든다. 판 시작 토큰을 쓰면 판 ID다
 * @property {string} [sessionToken] 판 시작 토큰. 재시도에도 같은 토큰을 보낸다
 * @property {Record<string, unknown>} [metadata]
 */

/**
 * @template T
 * @param {(entry: Readonly<ScoreEntry & { requestId: string }>) => Promise<T>} submit
 */
export function createOutbox(submit) {
  /** @type {Readonly<ScoreEntry & { requestId: string }> | undefined} */
  let pending;

  return {
    /** 지금 보낼(또는 다시 보낼) 제출. 없으면 undefined */
    get pending() {
      return pending;
    },

    /**
     * 새 제출을 확정한다. 이전 제출은 버린다(늦게 온 응답은 latest: false로 돌아온다).
     * @param {ScoreEntry} entry
     */
    hold(entry) {
      pending = Object.freeze({
        ...entry,
        requestId: entry.requestId ?? crypto.randomUUID(),
      });
      return pending;
    },

    clear() {
      pending = undefined;
    },

    /**
     * 확정한 제출을 보낸다. `latest`가 false면 그 사이 더 새 제출이 있으니 화면을 바꾸지 않는다.
     * @returns {Promise<{ ok: true, latest: boolean, result: T } | { ok: false, latest: boolean, error: unknown } | undefined>}
     */
    async send() {
      const entry = pending;
      if (entry === undefined) return undefined;
      try {
        const result = await submit(entry);
        const latest = pending === entry;
        if (latest) pending = undefined;
        return { ok: true, latest, result };
      } catch (error) {
        return { ok: false, latest: pending === entry, error };
      }
    },
  };
}
