// "마지막 기록 N초 전"을 읽기 쉬운 단위로 바꾼다. 첫 화면(landing.js)과 테스트가 같이 쓴다.

/**
 * 10초 미만은 "방금", 1분 미만은 초, 1시간 미만은 분, 하루 미만은 시간, 그 이상은 일로 쓴다.
 * 아래 단위는 버린다(850초 → 14분 전). 시계가 어긋나 음수가 와도 "방금"이다.
 * @param {number} seconds 지난 시간(초)
 * @returns {string}
 */
export function formatAgo(seconds) {
  const elapsed = Math.max(0, Math.floor(seconds));
  if (elapsed < 10) return "방금";
  if (elapsed < 60) return `${String(elapsed)}초 전`;
  const minutes = Math.floor(elapsed / 60);
  if (minutes < 60) return `${String(minutes)}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)}시간 전`;
  return `${String(Math.floor(hours / 24))}일 전`;
}
