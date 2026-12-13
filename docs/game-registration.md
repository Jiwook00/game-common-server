# 게임 등록과 키 발급

관리자 API를 사용하려면 `openssl rand -hex 32`로 토큰을 만들어 `ADMIN_TOKEN`에 설정한다. Docker Compose는 셸 또는 로컬 `.env`에서 값을 받는다. 값을 비워 두면 관리자 API는 401을 반환한다.

| 요청                                         | 인증                                  | 성공 응답                    |
| -------------------------------------------- | ------------------------------------- | ---------------------------- |
| `POST /admin/games`                          | `Authorization: Bearer <관리자 토큰>` | 201과 게임 설정 및 `gameKey` |
| `GET /admin/games`                           | `Authorization: Bearer <관리자 토큰>` | 200과 게임 설정 목록         |
| `PATCH /admin/games/:gameId/allowed-origins` | `Authorization: Bearer <관리자 토큰>` | 200과 수정된 게임 설정       |
| `POST /admin/games/:gameId/key`              | `Authorization: Bearer <관리자 토큰>` | 201과 새 `gameKey`           |
| `DELETE /admin/games/:gameId/key`            | `Authorization: Bearer <관리자 토큰>` | 204                          |
| `GET /games/:gameId`                         | `X-Game-Key: <게임 키>`               | 200과 인증된 게임의 설정     |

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

```mermaid
sequenceDiagram
    actor Admin as 관리자
    participant API as 게임 서버
    participant DB as PostgreSQL
    actor Game as 브라우저 게임

    Admin->>API: 관리자 토큰과 허용 출처 목록으로 게임 등록
    API->>API: 설정 검증 및 게임 키 생성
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
