# 새 게임 붙이는 법

새 게임을 붙이는 데 서버 코드는 고치지 않는다. 관리자 API로 게임을 등록하고, 받은 키와 클라이언트 파일 하나를 게임에 넣으면 점수가 랭킹에 오른다. 이 문서는 [`examples/sample-game`](../examples/sample-game)(반응 속도 게임)을 로컬에서 붙이는 순서이고, 다른 게임도 같은 순서에서 값만 바뀐다.

```mermaid
sequenceDiagram
    actor Admin as 관리자(나)
    participant API as 게임 서버
    participant Game as 샘플 게임(브라우저)

    Admin->>API: 1. POST /admin/games (게임 설정 + 열릴 주소를 허용 출처로)
    API-->>Admin: 게임 키(gcs_…)를 한 번 돌려준다
    Admin->>Game: 2. config.js에 서버 주소와 키를 넣는다
    Game->>API: 3. POST /scores (X-Game-Key, 플레이어, 점수)
    API-->>Game: 201 기록됨
    Game->>API: GET /rankings?playerId=…
    API-->>Game: Top 10과 내 순위
```

- 요청 규칙: [게임 등록과 키 발급](game-registration.md) · [점수 제출과 랭킹](scores.md)
- 브라우저 게임이 열리는 주소(출처)를 게임 설정에 등록해야 브라우저가 서버 응답을 읽을 수 있다. [결정 기록 007](decisions/007-게임별-허용-출처.md)

## 0. 서버를 띄운다

저장소 루트에서 실행한다. Docker가 필요하다.

```sh
export ADMIN_TOKEN=$(openssl rand -hex 32)
docker compose up --build -d --wait
curl localhost:3000/health
# {"status":"ok","checks":{"database":"up","redis":"up"}}
```

`ADMIN_TOKEN`은 관리자 API의 비밀번호다. 같은 터미널에서 계속 쓰므로 `export`로 둔다. 서버를 내릴 때는 `docker compose down`이다.

## 1. 게임을 등록하고 키를 받는다

샘플 게임은 `http://localhost:8080`에서 열 것이므로 이 주소를 `allowedOrigins`에 넣는다. 반응 속도는 낮을수록 1등이라 `scoreOrder`가 `asc`이고, `maxScore`는 점수(ms)의 상한이다.

```sh
curl -s -X POST localhost:3000/admin/games \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "id": "reaction",
    "name": "반응 속도 게임",
    "scoreOrder": "asc",
    "maxScore": 10000,
    "allowedOrigins": ["http://localhost:8080"],
    "sessionMinMs": 3000
  }'
```

응답의 `gameKey`(`gcs_…`)는 이때 한 번만 보인다. 잃어버렸다면 `POST /admin/games/reaction/key`로 다시 발급한다.

`sessionMinMs`는 판 시작 토큰을 켠다. 샘플 게임은 3라운드(라운드마다 1.2초 이상 기다림)라서 3000이다. 샘플 게임 클라이언트가 판을 시작하고 그 토큰으로 점수를 내므로 서버를 `SESSION_TOKEN_SECRET`(`openssl rand -hex 32`)과 함께 띄운다. 토큰이 필요 없는 게임은 이 줄을 빼면 지금처럼 동작한다([점수 제출과 랭킹](scores.md#판-시작-토큰)).

허용 출처는 `http://localhost:8080`처럼 스킴·호스트·포트만 쓴다. 끝의 `/`, 경로, 와일드카드는 400이다. `localhost`와 `127.0.0.1`은 다른 출처이므로 브라우저 주소창에 칠 주소와 똑같이 쓴다.

## 2. 클라이언트 코드를 게임에 넣는다

게임에 [`gcs-client.js`](../examples/sample-game/gcs-client.js) 파일 하나를 복사한다. 의존성이 없고 브라우저와 Node 22에서 돈다. 샘플 게임은 이미 들어 있으므로 서버 주소와 키만 정한다.

```sh
cp examples/sample-game/config.example.js examples/sample-game/config.js
```

`examples/sample-game/config.js`를 열어 1단계에서 받은 키로 바꾼다(이 파일은 커밋하지 않는다).

```js
export default {
  baseUrl: "http://localhost:3000",
  gameKey: "gcs_1단계에서_받은_키",
};
```

게임 코드에서 서버와 주고받는 부분은 이 몇 줄이 전부다.

```js
import { createGameClient, GameServerError } from "./gcs-client.js";

const client = createGameClient({ baseUrl, gameKey });

// 게임이 끝났을 때: 보낼 본문을 requestId까지 먼저 정해 두고 보낸다
const entry = {
  playerId: "kim",
  score: 312,
  requestId: crypto.randomUUID(),
  metadata: { rounds: [300, 310, 326] },
};
for (let attempt = 1; ; attempt += 1) {
  try {
    await client.submitScore(entry);
    break;
  } catch (error) {
    // 응답을 못 받았거나(네트워크 오류) 서버가 잠시 붐빌 때(503)만 같은 entry를 다시 보낸다.
    // 400·401·403·409는 다시 보내도 같다
    const retryable =
      !(error instanceof GameServerError) || error.status === 503;
    if (!retryable || attempt === 3) throw error;
    // 서버는 503에 Retry-After: 1(초)을 보낸다. 시도마다 조금씩 더 기다린다
    await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
  }
}

// 랭킹 화면을 그릴 때(playerId를 주면 Top 10 밖이어도 내 순위가 온다)
const { rankings, me } = await client.getRankings({
  limit: 10,
  playerId: "kim",
});
```

게임 ID는 어디에도 쓰지 않는다. 키가 곧 게임이다. 같은 `requestId`로 다시 보내도 기록은 하나이므로, 응답을 못 받았을 때는 **처음과 같은 본문**(플레이어·점수·메타데이터·`requestId`)을 그대로 다시 보낸다. 내용이 하나라도 다르면 409다. 그래서 `requestId`는 보내기 전에 만들어 본문과 함께 보관한다. `submitScore`는 `requestId`를 생략하면 안에서 새로 만들지만, 그 값은 응답으로만 알 수 있어 응답을 놓치면 다시 보낼 수 없다. 샘플 게임은 [`outbox.js`](../examples/sample-game/outbox.js)에 본문을 확정해 두고 "다시 보내기" 버튼이 그대로 보낸다.

## 3. 게임을 열고 첫 점수를 올린다

![샘플 게임 화면](images/sample-game-1280.png)

정적 파일이라 빌드 도구가 필요 없다. 아무 정적 서버로 `8080` 포트에서 연다.

```sh
python3 -m http.server 8080 --directory examples/sample-game
```

브라우저에서 <http://localhost:8080>을 열고, 플레이어 이름을 넣은 뒤 화면이 초록색이 될 때마다 3번 누른다. 평균이 기록되고 오른쪽 랭킹에 내 줄이 나타나면 연결된 것이다.

화면 없이 확인하려면 같은 키로 직접 불러 볼 수도 있다.

```sh
curl -s localhost:3000/rankings -H "X-Game-Key: gcs_1단계에서_받은_키"
# {"rankings":[{"rank":1,"playerId":"…","score":312,"metadata":{…}}]}
```

## 문제가 생기면

| 증상                                                  | 원인                                                                                                                                                                                                                                                                                                          | 해결                                                                                                                                                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 화면에 "config.js가 없습니다"                         | `config.js`를 만들지 않았다                                                                                                                                                                                                                                                                                   | 2단계의 `cp` 명령                                                                                                                                                                              |
| `GameServerError` 401(게임 서버·CLI·Node에서 부를 때) | 키가 틀렸거나 재발급·폐기됐다                                                                                                                                                                                                                                                                                 | `POST /admin/games/reaction/key`로 새 키를 받아 `config.js`에 넣는다                                                                                                                           |
| 브라우저에서 "서버에 연결하지 못했습니다"             | 서버가 꺼져 있거나 `baseUrl`이 틀렸다. 또는 **키가 틀렸거나 폐기됐다**(서버는 401을 주지만 키 확인이 출처 확인보다 먼저라 CORS 헤더가 없어 브라우저가 응답을 막는다). 또는 주소창의 출처가 `allowedOrigins`에 없다(403도 같은 이유로 연결 실패로 보인다). 개발자 도구 콘솔에는 어느 쪽이든 CORS 오류가 나온다 | 아래 `curl`로 상태 코드를 본다. `401`이면 키(위 줄), `403`이면 출처(아래 `PATCH`, `localhost`와 `127.0.0.1`, 포트까지 같아야 한다), 연결 실패면 `curl localhost:3000/health`로 서버를 확인한다 |
| 400                                                   | 점수가 `maxScore`를 넘었거나 플레이어 ID 형식                                                                                                                                                                                                                                                                 | [점수 제출 규칙](scores.md#점수-제출). 플레이어 이름은 영문·숫자·`_ . : @ -`만 쓴다                                                                                                            |

브라우저는 401·403 응답을 게임 코드에 넘기지 않으므로, 상태 코드는 같은 키와 출처로 직접 불러 확인한다.

```sh
curl -s -o /dev/null -w '%{http_code}\n' localhost:3000/rankings \
  -H "X-Game-Key: gcs_config.js의_키" -H "Origin: http://localhost:8080"
# 200 정상 · 401 키가 틀렸거나 폐기됨 · 403 출처가 allowedOrigins에 없음
```

허용 출처는 서버를 다시 띄우지 않고 바꾼다. 게임을 다른 주소에 올릴 때도 같다. 전체 목록을 교체한다.

```sh
curl -s -X PATCH localhost:3000/admin/games/reaction/allowed-origins \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"allowedOrigins": ["http://localhost:8080", "https://reaction.example"]}'
```

## 다른 게임에 붙이려면

1. 1단계의 `id`, `name`, `scoreOrder`(높을수록 1등이면 `desc`), `maxScore`, `allowedOrigins`를 그 게임에 맞게 바꿔 등록한다.
2. `gcs-client.js`를 게임에 복사하고 받은 키와 서버 주소를 넣는다.
3. 게임이 끝나는 곳에서 `submitScore`, 랭킹 화면에서 `getRankings`를 부른다. 판 시작 토큰을 켜는 게임(`sessionMinMs`)은 판을 시작할 때 `startSession`을 부르고, 점수를 낼 때 그 `sessionToken`과 `sessionId`(`requestId`)를 함께 넘긴다.

서버 코드와 서버 설정은 그대로다. 게임이 서버가 아닌 곳(게임 서버, CLI)에서 부를 때는 `Origin`이 없으므로 `allowedOrigins`가 필요 없다.

## 알아 둘 것

- 브라우저에 넣은 게임 키는 사용자가 볼 수 있다. 키는 "어느 게임인지"를 알릴 뿐 점수가 진짜인지는 보증하지 않는다. 키만으로 점수를 내지 못하게 하려면 판 시작 토큰을 켠다([결정 기록 015](decisions/015-판-시작-토큰.md)). 켜도 키를 아는 사람이 판을 시작하고 기다린 뒤 범위 안의 가짜 점수를 내는 것은 막지 못한다.
- `config.js`는 `.gitignore`에 있다. 운영 키를 저장소에 올리지 않는다.
