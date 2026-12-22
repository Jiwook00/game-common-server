# 게임 등록과 키 발급

관리자 API를 사용하려면 `openssl rand -hex 32`로 토큰을 만들어 `ADMIN_TOKEN`에 설정한다. Docker Compose는 셸 또는 로컬 `.env`에서 값을 받는다. 값을 비워 두면 관리자 API는 401을 반환한다.

| 요청                                          | 인증                                  | 성공 응답                    |
| --------------------------------------------- | ------------------------------------- | ---------------------------- |
| `POST /admin/games`                           | `Authorization: Bearer <관리자 토큰>` | 201과 게임 설정 및 `gameKey` |
| `GET /admin/games`                            | `Authorization: Bearer <관리자 토큰>` | 200과 게임 설정 목록         |
| `PATCH /admin/games/:gameId/allowed-origins`  | `Authorization: Bearer <관리자 토큰>` | 200과 수정된 게임 설정       |
| `POST /admin/games/:gameId/key`               | `Authorization: Bearer <관리자 토큰>` | 201과 새 `gameKey`           |
| `DELETE /admin/games/:gameId/key`             | `Authorization: Bearer <관리자 토큰>` | 204                          |
| `PATCH /admin/games/:gameId/session`          | `Authorization: Bearer <관리자 토큰>` | 200과 수정된 게임 설정       |
| `GET /games/:gameId`                          | `X-Game-Key: <게임 키>`               | 200과 인증된 게임의 설정     |
| `PUT /admin/games/:gameId/public-rankings`    | `Authorization: Bearer <관리자 토큰>` | 200과 공개 설정              |
| `DELETE /admin/games/:gameId/public-rankings` | `Authorization: Bearer <관리자 토큰>` | 204                          |

게임 등록은 다음 JSON을 받는다. `id`는 1~64자의 영문 소문자와 숫자를 쓰고 단어 사이에 하이픈을 넣을 수 있다. 이미 등록된 `id`는 409를 반환한다. `name`은 앞뒤 공백을 제거한 뒤 1~100자다. `scoreOrder`가 `asc`이면 낮은 점수가, `desc`이면 높은 점수가 앞선다. `maxScore`는 허용하는 점수의 상한이며 0~2,147,483,647 사이의 정수다. 잘못된 등록 값은 400을 반환한다.

```json
{
  "id": "pizza",
  "name": "피자 게임",
  "scoreOrder": "desc",
  "maxScore": 10000,
  "allowedOrigins": ["https://pizza.example", "http://localhost:5173"]
}
```

`allowedOrigins`는 `http` 또는 `https` 스킴과 호스트, 필요한 경우 포트까지 포함한 출처 배열이다. 경로와 끝의 `/`, 쿼리, 프래그먼트, 사용자 정보, 와일드카드는 400으로 거절한다. 호스트 대소문자와 기본 포트는 브라우저가 보내는 출처 표기로 정리하고, 같은 출처는 한 번 저장한다. 등록 때 생략하면 빈 배열을 저장한다. 이전에 등록한 게임도 마이그레이션 후 빈 배열에서 시작한다.

출처를 바꾸려면 `PATCH /admin/games/:gameId/allowed-origins`에 `{"allowedOrigins":["https://pizza.example"]}`처럼 전체 목록을 보낸다. 기존 목록을 교체하며 같은 게임 키로 시작하는 다음 요청부터 적용한다. 로컬에서 브라우저 게임을 열 때도 실제 개발 서버 출처를 목록에 넣는다. 빈 배열은 `Origin`을 보낸 모든 점수 제출과 랭킹 조회를 거절한다.

## 판 시작 토큰 켜기

`sessionMinMs`(최소 판 시간, ms)가 숫자인 게임은 점수를 낼 때 `POST /sessions`로 받은 판 시작 토큰이 필요하다([결정 015](decisions/015-판-시작-토큰.md), 흐름은 [점수 제출과 랭킹](scores.md#판-시작-토큰)). 기본은 `null`로 꺼져 있다. 등록할 때 `"sessionMinMs": 3000`처럼 주거나, 등록된 게임에 `PATCH /admin/games/:gameId/session`으로 `{"sessionMinMs": 3000}`을 보내 켠다. `{"sessionMinMs": null}`이면 끈다. 값은 1~3,600,000의 정수이고 그 밖은 400, 없는 게임은 404다. 게임 키 확인 캐시를 비워 다음 요청부터 적용한다. 서버에 `SESSION_TOKEN_SECRET`(`openssl rand -hex 32`)이 있어야 켠 게임이 동작한다.

## 첫 화면의 공개 랭킹

데모 주소 첫 화면은 게임 키 없이 `GET /public/games/:gameId/rankings`로 랭킹을 읽는다([결정 013](decisions/013-첫-화면과-공개-랭킹.md)). 게임은 기본으로 공개되지 않고, 관리자가 켠 게임만 답한다. 게임을 붙이는 데는 필요 없다.

`PUT /admin/games/:gameId/public-rankings`에 `{"playerIds":"masked"}`처럼 닉네임 표시 방식을 보내면 켜진다. `full`은 닉네임을 그대로, `masked`는 앞 2글자 뒤에 `***`를 붙여 보여 준다(2자는 `a***`, 1자는 `***`로 적어도 한 글자는 가린다. 글자는 화면에 보이는 글자 단위로 센다). 같은 요청으로 방식을 바꾸고, `DELETE`로 끈다.

표시 이름은 기본으로 `playerId`다. 반응 속도 게임처럼 플레이어가 이름을 직접 입력해 `playerId`가 곧 이름인 게임은 `nameKey` 없이 쓴다. `playerId`가 UUID처럼 사람이 읽을 이름이 아닌 게임은 `{"playerIds":"masked","nameKey":"nickname"}`처럼 `nameKey`에 기록 `metadata`의 키 이름(영문·숫자·밑줄 1~64자)을 준다. 공개 응답의 `playerId` 칸에는 그 플레이어 최고 기록의 `metadata.nickname`을 읽어 `full`/`masked`를 적용한 값이 들어간다. `nameKey`가 있으면 `full`이어도 이 표시 이름만 보인다. 값이 없거나 빈 문자열이거나 문자열이 아니거나 `playerId` 원문을 담고 있으면 `playerId`로 대신하지 않고 `"이름 없음"`을 준다. `metadata`의 다른 값과 `playerId` 원문은 내보내지 않는다. `nameKey`를 빼거나 `null`로 보내면 다시 `playerId`를 쓴다. 응답은 `{"gameId":"…","playerIds":"masked","nameKey":"nickname"}`다. 다음 요청부터 적용한다. 없는 게임은 404, 잘못된 값은 400이다.

공개 경로는 `limit` 1~10(기본 5)을 받고 `Cache-Control: no-cache`와 ETag로 답한다. 캐시는 저장해도 매번 서버에 다시 확인하므로, 공개를 끄거나 표시 방식을 바꾸면 다음 요청부터 적용된다. 메타데이터는 주지 않는다. 공개하지 않은 게임과 없는 게임은 같은 404다.

```json
{
  "game": { "id": "pizza", "name": "피자 게임", "scoreOrder": "desc" },
  "rankings": [{ "rank": 1, "playerId": "cr***", "score": 12480 }],
  "lastRecordAt": "2026-12-14T04:52:19.806Z"
}
```

```mermaid
sequenceDiagram
    actor Admin as 관리자
    participant API as 게임 서버
    participant DB as PostgreSQL
    actor Game as 브라우저 게임

    Admin->>API: 관리자 토큰과 허용 출처 목록으로 게임 등록
    API->>API: ValidationPipe로 설정 DTO 검증, 서비스에서 게임 키 생성
    API->>DB: 게임 설정과 키 해시 저장
    API-->>Admin: 게임 정보와 키 원문을 한 번 반환
    Admin->>Game: 게임 연결 설정에 키 저장
    Game->>API: OPTIONS /scores 또는 /rankings
    API-->>Game: 204 및 허용 메서드·헤더
    Game->>API: 점수 제출 또는 랭킹 조회 (Origin, X-Game-Key)
    API->>DB: 키 해시로 게임과 허용 출처 조회
    alt 유효한 키와 등록된 출처
        API-->>Game: 점수 또는 랭킹 응답과 허용 출처 헤더
    else 키 누락·오류·폐기
        API-->>Game: 401
    else 미등록 출처
        API-->>Game: 403
    end
    Admin->>API: 허용 출처 목록 수정
    API->>DB: 목록 교체
    API-->>Admin: 200과 수정된 게임 설정
```

점수 제출과 랭킹 조회의 사전 요청은 `Content-Type`과 `X-Game-Key` 헤더를 허용한다. 게임 키는 실제 요청에만 보내고 브라우저 요청에는 쿠키 등의 자격 증명을 포함하지 않는다. `Origin` 헤더가 없는 서버 간 호출이나 CLI 호출은 게임 키로 인증한다. 관리자 API에는 CORS 헤더를 붙이지 않는다.

재발급은 기존 해시를 덮어쓰고, 폐기는 해시를 지운다. 두 작업은 성공 직후 시작하는 인증 요청부터 이전 키를 거절한다. 키 원문을 잃어버렸거나 발급 응답을 받지 못했다면 재발급한다.

점수 제출과 랭킹에는 `GamesModule`의 `GameKeyGuard`를 적용한다. 경로에 `:gameId`가 있으면 가드가 키의 게임 ID와 일치하는지 검사한다. 핸들러는 `@CurrentGame()`에서 읽은 ID를 DB 조회·저장 조건에 쓰고, 함께 받은 `scoreOrder`와 `maxScore`를 점수 검증과 랭킹에 쓴다.
