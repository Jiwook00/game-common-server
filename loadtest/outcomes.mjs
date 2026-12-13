import { readFile } from "node:fs/promises";

/**
 * 최종 200/201을 받지 못한 요청 ID를 읽는다. 재시도 시험은 완료된 반복 수와 실패
 * 카운터를 대조해, 잘린 로그나 중단된 실행으로 E11을 통과하지 못하게 한다.
 * @param {string} out
 * @param {{ size: number, has: (id: string) => boolean }} expected
 * @param {boolean} requireComplete
 * @returns {Promise<Set<string>>}
 */
export async function readRejected(out, expected, requireComplete) {
  const log = await readFile(`${out}/k6-console.log`, "utf8").catch(
    (/** @type {unknown} */ cause) => {
      if (requireComplete) {
        throw new Error("E11 판정 불가: k6-console.log를 읽을 수 없다", {
          cause,
        });
      }
      return "";
    },
  );
  // k6 파일 로그의 msg="…" 끝에 붙은 따옴표는 요청 ID가 아니다.
  const rejected = new Set(
    [...log.matchAll(/GAVE_UP ([^"\s]+)/g)].flatMap(([, id]) =>
      id === undefined ? [] : [id],
    ),
  );
  if (!requireComplete) return rejected;

  /** @type {unknown} */
  const summary = await readFile(`${out}/summary.json`, "utf8")
    .then((text) => /** @type {unknown} */ (JSON.parse(text)))
    .catch((/** @type {unknown} */ cause) => {
      throw new Error("E11 판정 불가: summary.json을 읽을 수 없다", { cause });
    });
  if (
    typeof summary !== "object" ||
    summary === null ||
    !("metrics" in summary) ||
    typeof summary.metrics !== "object" ||
    summary.metrics === null
  ) {
    throw new Error("E11 판정 불가: k6 요약에 지표가 없다");
  }
  const metrics = /** @type {Record<string, unknown>} */ (summary.metrics);
  /** @param {string} name */
  const count = (name) => {
    const entry = metrics[name];
    return typeof entry === "object" && entry !== null && "count" in entry
      ? entry.count
      : undefined;
  };
  if (
    expected.size === 0 ||
    count("unique_submits") !== expected.size ||
    count("iterations") !== expected.size
  ) {
    throw new Error(
      "E11 판정 불가: 예정 제출 수와 k6 제출·완료 반복 수가 다르다",
    );
  }
  // 실패가 없으면 k6 1.4.2는 한 번도 증가하지 않은 gave_up을 요약에서 생략한다.
  const gaveUp = "gave_up" in metrics ? count("gave_up") : 0;
  if (
    gaveUp !== rejected.size ||
    [...rejected].some((id) => !expected.has(id))
  ) {
    throw new Error("E11 판정 불가: k6 최종 실패 수와 로그의 요청 ID가 다르다");
  }
  return rejected;
}
