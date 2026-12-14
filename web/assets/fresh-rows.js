// 첫 화면에서 새로 칠할 줄을 고른다. 첫 화면(landing.js)과 테스트가 같이 쓴다.

/**
 * 지난번 응답에 없던 (표시 이름, 점수) 쌍의 줄 번호(0부터)를 준다.
 * 가린 이름은 겹칠 수 있어(`ab***` 두 줄) 이름이 아니라 쌍의 개수로 비교하고, 줄 단위로 표시한다.
 * 처음 읽을 때(`previous`가 없을 때)는 아무 줄도 칠하지 않는다.
 * @param {{ playerId: string, score: number }[] | undefined} previous
 * @param {{ playerId: string, score: number }[]} current
 * @returns {Set<number>}
 */
export function freshRows(previous, current) {
  /** @type {Set<number>} */
  const fresh = new Set();
  if (previous === undefined) return fresh;
  /** @type {Map<string, number>} */
  const remaining = new Map();
  for (const entry of previous) {
    const key = keyOf(entry);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  current.forEach((entry, index) => {
    const key = keyOf(entry);
    const count = remaining.get(key) ?? 0;
    if (count > 0) remaining.set(key, count - 1);
    else fresh.add(index);
  });
  return fresh;
}

/** @param {{ playerId: string, score: number }} entry */
function keyOf(entry) {
  return JSON.stringify([entry.playerId, entry.score]);
}
