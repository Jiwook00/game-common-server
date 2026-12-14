// 첫 화면: 두 게임의 공개 랭킹과 서버 상태를 읽는다. 게임 키는 쓰지 않는다(결정 기록 013).
// 페이지가 보일 때만 12초마다 다시 읽고, 새로 올라온 줄은 잠깐 칠한다.

import { freshRows } from "./fresh-rows.js";
import { formatAgo } from "./time-ago.js";

const POLL_MS = 12_000;
const LIMIT = 5;
const FRESH_MS = 2400;
/** 요청 하나가 이보다 오래 걸리면 실패로 보고 다음 차례에 다시 읽는다 */
const TIMEOUT_MS = 8000;

/**
 * @typedef {{ rank: number, playerId: string, score: number }} Entry
 * @typedef {{ rankings: Entry[], lastRecordAt: string | null }} PublicRankings
 */

/**
 * @typedef {object} Board
 * @property {string} gameId
 * @property {string} unit
 * @property {HTMLOListElement} list
 * @property {HTMLElement} tick
 * @property {Entry[] | undefined} seen 지난번에 받은 랭킹. 처음 읽기 전에는 없다
 * @property {string | null} lastRecordAt
 * @property {"loading" | "ok" | "closed" | "error"} state
 * @property {boolean} stale 마지막 읽기가 실패해 지난 랭킹을 보여 주는 중
 */

/** @type {Board[]} */
const boards = [...document.querySelectorAll("[data-game]")].map((element) => {
  const list = element.querySelector("ol.rank");
  const tick = element.querySelector(".tick");
  if (!(list instanceof HTMLOListElement) || !(tick instanceof HTMLElement)) {
    throw new Error("보드 구조가 올바르지 않다");
  }
  if (!(element instanceof HTMLElement)) throw new Error("보드가 아니다");
  renderRows(list, [], "");
  return {
    gameId: element.dataset["game"] ?? "",
    unit: element.dataset["unit"] ?? "",
    list,
    tick,
    seen: undefined,
    lastRecordAt: null,
    state: "loading",
    stale: false,
  };
});

const health = document.getElementById("health");
const healthText = document.getElementById("health-text");

let lastPoll = 0;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;
/** 진행 중인 폴링. 탭을 다시 열어도 겹쳐 시작하지 않는다 */
let polling = false;

async function poll() {
  if (polling) return;
  polling = true;
  clearTimeout(timer);
  lastPoll = Date.now();
  try {
    await Promise.all([checkHealth(), ...boards.map(refresh)]);
  } finally {
    polling = false;
    schedule();
  }
}

/**
 * 제한 시간이 지나면 실패하는 fetch. 응답이 멈춰도 폴링이 다음 차례로 넘어간다
 * @param {string} url
 * @param {RequestInit} [init]
 */
function fetchWithTimeout(url, init = {}) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

function schedule() {
  clearTimeout(timer);
  if (document.visibilityState === "visible") {
    timer = setTimeout(() => void poll(), POLL_MS);
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") {
    clearTimeout(timer);
    return;
  }
  // 진행 중인 폴링이 있으면 그 폴링이 끝나며 다음 차례를 잡는다
  if (polling) return;
  if (Date.now() - lastPoll >= POLL_MS) void poll();
  else schedule();
});

async function checkHealth() {
  if (health === null || healthText === null) return;
  let up = false;
  try {
    const response = await fetchWithTimeout("/health", { cache: "no-store" });
    const body = /** @type {unknown} */ (await response.json());
    up =
      response.ok &&
      typeof body === "object" &&
      body !== null &&
      "status" in body &&
      body.status === "ok";
  } catch {
    // 연결 실패, 제한 시간 초과, JSON이 아닌 응답은 "응답 없음"이다
  }
  health.dataset["state"] = up ? "up" : "down";
  healthText.textContent = up ? "서버 정상 · /health ok" : "응답 없음";
}

/** @param {Board} board */
async function refresh(board) {
  try {
    const response = await fetchWithTimeout(
      `/public/games/${encodeURIComponent(board.gameId)}/rankings?limit=${String(LIMIT)}`,
    );
    if (response.status === 404) {
      board.state = "closed";
      board.stale = false;
      renderRows(board.list, [], board.unit);
      updateTick(board);
      return;
    }
    if (!response.ok) throw new Error(String(response.status));
    const body = /** @type {PublicRankings} */ (await response.json());
    const fresh = freshRows(board.seen, body.rankings);
    board.seen = body.rankings;
    board.lastRecordAt = body.lastRecordAt;
    board.state = "ok";
    board.stale = false;
    renderRows(board.list, body.rankings, board.unit, fresh);
  } catch {
    // 지난 랭킹은 그대로 두고 다음 차례에 다시 읽는다
    if (board.seen === undefined) {
      board.state = "error";
      renderRows(board.list, [], board.unit);
    } else {
      board.stale = true;
    }
  }
  updateTick(board);
}

/**
 * 닉네임은 사용자가 정한 값이라 textContent로만 넣는다
 * @param {HTMLOListElement} list
 * @param {Entry[]} entries
 * @param {string} unit
 * @param {Set<number>} [fresh] 칠할 줄 번호(0부터)
 */
function renderRows(list, entries, unit, fresh = new Set()) {
  const rows = [];
  for (let index = 0; index < LIMIT; index += 1) {
    const entry = entries[index];
    const li = document.createElement("li");
    const n = cell("n", String(index + 1));
    if (entry === undefined) {
      li.className = "empty";
      li.append(n, cell("p", "—"), cell("s", ""));
    } else {
      const score = cell("s", entry.score.toLocaleString("ko-KR"));
      if (unit !== "") {
        const small = document.createElement("small");
        small.textContent = unit;
        score.append(small);
      }
      li.append(n, cell("p", entry.playerId), score);
      li.title = entry.playerId;
      if (fresh.has(index)) {
        li.className = "fresh";
        setTimeout(() => li.classList.remove("fresh"), FRESH_MS);
      }
    }
    rows.push(li);
  }
  list.replaceChildren(...rows);
}

/**
 * @param {string} className
 * @param {string} text
 */
function cell(className, text) {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = text;
  return span;
}

/** @param {Board} board */
function updateTick(board) {
  const text = {
    loading: "불러오는 중",
    closed: "아직 공개하지 않은 랭킹",
    error: "랭킹을 읽지 못했다 · 잠시 뒤 다시 읽는다",
    ok:
      board.lastRecordAt === null
        ? "아직 기록이 없다"
        : `마지막 기록 ${ago(board.lastRecordAt)}`,
  }[board.state];
  board.tick.textContent = board.stale
    ? `${text} · 지금은 갱신하지 못함`
    : text;
}

/** @param {string} iso */
function ago(iso) {
  return formatAgo((Date.now() - Date.parse(iso)) / 1000);
}

// "마지막 기록 N초 전"은 서버를 다시 읽지 않고 흘러가게 한다
setInterval(() => {
  if (document.visibilityState === "visible") boards.forEach(updateTick);
}, 1000);

void poll();
