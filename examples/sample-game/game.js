// 반응 속도 게임. 3번의 평균(ms)을 점수로 올린다. 낮을수록 1등이라 게임을 scoreOrder "asc"로 등록한다.
// 서버와 주고받는 부분은 gcs-client.js의 두 호출(submitScore, getRankings)뿐이다.
// 제출 본문은 outbox.js에 확정해 두고, 응답을 놓치면 그대로 다시 보낸다.
import { createGameClient, GameServerError } from "./gcs-client.js";
import { createOutbox } from "./outbox.js";

const ROUNDS = 3;
const MAX_SCORE = 9999; // 등록한 maxScore(10000) 안에 둔다

const pad = must("pad");
const padLabel = must("pad-label");
const statusLine = must("status");
const retryButton = must("retry");
const playerInput = /** @type {HTMLInputElement} */ (must("player"));
const roundCells = [...must("rounds").children];
const tbody = must("rankings");
const boardNote = must("board-note");

/** @type {ReturnType<typeof createGameClient> | undefined} */
let client;
/**
 * 첫 라운드에 시작한 판. 판 시작 토큰을 쓰지 않는 게임이면 서버가 404를 줘 `none`이 되고,
 * 그때만 예전처럼 토큰 없이 제출한다. 그 밖의 실패(429·503·네트워크)는 `failed`로 남겨 보여 준다
 * @typedef {{ kind: "ok", session: { sessionToken: string, sessionId: string } }
 *   | { kind: "none" } | { kind: "failed", error: unknown }} SessionStart
 * @type {Promise<SessionStart> | undefined}
 */
let sessionStart;
/** @type {number[]} */
let times = [];
/** @type {"ready" | "waiting" | "go" | "busy"} */
let state = "ready";
let goAt = 0;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;
const outbox = createOutbox((entry) => {
  if (client === undefined) throw new Error("서버에 연결하지 않았다");
  return client.submitScore(entry);
});

playerInput.value = remember("player") ?? `guest-${randomSuffix()}`;
playerInput.addEventListener("change", () => {
  remember("player", playerInput.value);
  void refresh();
});

pad.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  press();
});
pad.addEventListener("keydown", (event) => {
  if ((event.key === " " || event.key === "Enter") && !event.repeat) {
    event.preventDefault();
    press();
  }
});
retryButton.addEventListener("click", () => void send());

await connect();

async function connect() {
  try {
    const { default: config } = await import("./config.js");
    client = createGameClient(config);
  } catch {
    setStatus(
      "config.js가 없습니다. config.example.js를 config.js로 복사해 게임 키를 넣으세요.",
      true,
    );
    return;
  }
  await refresh();
}

function press() {
  // 판을 마무리하는 동안(시작 응답을 기다리는 중 포함)에는 입력을 받지 않는다
  if (state === "busy") return;
  if (state === "go") {
    times.push(Math.round(performance.now() - goAt));
    render();
    if (times.length < ROUNDS) {
      ready(`${String(last())} ms. 눌러서 다음 라운드`);
    } else {
      void finish();
    }
  } else if (state === "waiting") {
    clearTimeout(timer);
    ready("너무 일렀어요. 눌러서 다시");
  } else {
    if (times.length >= ROUNDS) times = [];
    start();
  }
}

function start() {
  if (!playerInput.reportValidity()) return;
  remember("player", playerInput.value);
  outbox.clear();
  // 판은 첫 라운드에서 시작한다. 라운드를 다시 하는 것은 같은 판이다
  if (times.length === 0) {
    sessionStart = client?.startSession().then(
      (session) => ({ kind: "ok", session }),
      (error) =>
        error instanceof GameServerError && error.status === 404
          ? { kind: "none" }
          : { kind: "failed", error },
    );
  }
  retryButton.hidden = true;
  setStatus("");
  setState("waiting", "초록색이 되면 누르세요");
  render();
  timer = setTimeout(
    () => {
      goAt = performance.now();
      setState("go", "지금!");
    },
    1200 + Math.random() * 2300,
  );
}

async function finish() {
  const average = Math.round(
    times.reduce((sum, time) => sum + time, 0) / ROUNDS,
  );
  // 기다리기 전에 입력을 잠그고 이름·점수·라운드를 확정한다. 재시도는 이 본문을 그대로 보낸다
  setState("busy", "기록하는 중…");
  const entry = {
    playerId: playerInput.value,
    score: Math.min(average, MAX_SCORE),
    metadata: { rounds: [...times] },
  };
  const started = await sessionStart;
  if (started?.kind === "failed") {
    // 판을 시작하지 못했다. 토큰 없이 보내지 않고, 눌러서 새 판을 시작한다
    ready("눌러서 새 판 시작");
    setStatus(`판을 시작하지 못했습니다. ${describe(started.error)}`, true);
    return;
  }
  outbox.hold({
    ...(started?.kind === "ok"
      ? {
          sessionToken: started.session.sessionToken,
          requestId: started.session.sessionId,
        }
      : {}),
    ...entry,
  });
  ready("한 번 더 하려면 누르세요");
  await send();
}

async function send() {
  const score = outbox.pending?.score;
  if (client === undefined || score === undefined) return;
  retryButton.hidden = true;
  setStatus(`평균 ${String(score)} ms. 기록하는 중…`);
  const sent = await outbox.send();
  // 그 사이 새 게임을 시작했거나 끝냈다면 이 응답으로 화면을 바꾸지 않는다
  if (sent === undefined || !sent.latest) return;
  if (sent.ok) {
    setStatus(`평균 ${String(score)} ms를 기록했습니다.`);
    await refresh();
  } else {
    // 같은 requestId로 다시 보내므로 응답만 놓친 경우에도 기록은 하나다
    setStatus(describe(sent.error), true);
    retryButton.hidden = false;
  }
}

async function refresh() {
  if (client === undefined) return;
  try {
    const playerId = /^[A-Za-z0-9_.:@-]{1,64}$/.test(playerInput.value)
      ? playerInput.value
      : undefined;
    const { rankings, me } = await client.getRankings({
      limit: 10,
      ...(playerId === undefined ? {} : { playerId }),
    });
    tbody.replaceChildren(
      ...rankings.map((row) =>
        tr(row.rank, row.playerId, row.score, row.playerId === playerId),
      ),
    );
    if (rankings.length === 0) {
      boardNote.textContent = "아직 기록이 없습니다.";
    } else if (me !== undefined && me !== null && me.rank > rankings.length) {
      boardNote.textContent = `내 순위 ${String(me.rank)}위, 평균 ${String(me.score)} ms`;
    } else {
      boardNote.textContent = "";
    }
  } catch (error) {
    boardNote.textContent = describe(error);
  }
}

/**
 * @param {number} rank
 * @param {string} name
 * @param {number} score
 * @param {boolean} mine
 */
function tr(rank, name, score, mine) {
  const row = document.createElement("tr");
  row.className = mine ? "mine" : "";
  for (const text of [String(rank), name, `${String(score)} ms`]) {
    const cell = document.createElement("td");
    cell.textContent = text;
    row.append(cell);
  }
  return row;
}

/** @param {string} message */
function ready(message) {
  setState("ready", message);
  setStatus("");
}

/**
 * @param {"ready" | "waiting" | "go" | "busy"} next
 * @param {string} label
 */
function setState(next, label) {
  state = next;
  pad.dataset["state"] = next;
  padLabel.textContent = label;
}

function render() {
  roundCells.forEach((cell, index) => {
    const time = times[index];
    cell.textContent = time === undefined ? "—" : `${String(time)} ms`;
    cell.classList.toggle("done", time !== undefined);
  });
}

/**
 * @param {string} message
 * @param {boolean} [isError]
 */
function setStatus(message, isError = false) {
  statusLine.textContent = message;
  statusLine.classList.toggle("error", isError);
}

/** @param {unknown} error */
function describe(error) {
  if (error instanceof GameServerError) {
    return `서버가 거절했습니다(${String(error.status)}): ${error.message}`;
  }
  // 키 오류(401)와 미등록 출처(403)도 CORS 헤더가 없어 브라우저가 응답을 막아 여기로 온다
  // (개발자 도구 콘솔에 CORS 오류가 보인다). docs/connect-a-game.md의 "문제가 생기면" 참고
  return "서버에 연결하지 못했습니다. 서버 주소, 게임 키, 허용 출처를 확인하세요.";
}

function last() {
  return times[times.length - 1] ?? 0;
}

/** @param {string} id */
function must(id) {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`#${id}가 없다`);
  return element;
}

function randomSuffix() {
  return Math.random().toString(36).slice(2, 6);
}

/**
 * 이름만 기억한다. 저장소를 쓸 수 없어도 게임은 동작한다.
 * @param {string} key
 * @param {string} [value]
 */
function remember(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(`reaction:${key}`);
    localStorage.setItem(`reaction:${key}`, value);
  } catch {
    // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)
  }
  return null;
}
