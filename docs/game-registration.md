# 게임 등록과 키 발급

관리자 API를 사용하려면 `openssl rand -hex 32`로 토큰을 만들어 `ADMIN_TOKEN`에 설정한다. Docker Compose는 셸 또는 로컬 `.env`에서 값을 받는다. 값을 비워 두면 관리자 API는 401을 반환한다.

| 요청                              | 인증                                  | 성공 응답                    |
| --------------------------------- | ------------------------------------- | ---------------------------- |
| `POST /admin/games`               | `Authorization: Bearer <관리자 토큰>` | 201과 게임 설정 및 `gameKey` |
| `GET /admin/games`                | `Authorization: Bearer <관리자 토큰>` | 200과 게임 설정 목록         |
| `POST /admin/games/:gameId/key`   | `Authorization: Bearer <관리자 토큰>` | 201과 새 `gameKey`           |
| `DELETE /admin/games/:gameId/key` | `Authorization: Bearer <관리자 토큰>` | 204                          |
| `GET /games/:gameId`              | `X-Game-Key: <게임 키>`               | 200과 인증된 게임의 설정     |

게임 등록은 다음 JSON을 받는다. `id`는 1~64자의 영문 소문자와 숫자를 쓰고 단어 사이에 하이픈을 넣을 수 있다. 이미 등록된 `id`는 409를 반환한다. `name`은 앞뒤 공백을 제거한 뒤 1~100자다. `scoreOrder`가 `asc`이면 낮은 점수가, `desc`이면 높은 점수가 앞선다. `maxScore`는 허용하는 점수의 상한이며 0~2,147,483,647 사이의 정수다. 잘못된 등록 값은 400을 반환한다.

```json
{
  "id": "pizza",
  "name": "피자 게임",
  "scoreOrder": "desc",
  "maxScore": 10000
}
```

```mermaid
sequenceDiagram
    actor Admin as 관리자
    participant API as 게임 서버
    participant DB as PostgreSQL
    actor Game as 게임

    Admin->>API: 관리자 토큰으로 게임 등록
    API->>API: 설정 검증 및 게임 키 생성
    API->>DB: 게임 설정과 키 해시 저장
    API-->>Admin: 게임 정보와 키 원문을 한 번 반환
    Admin->>Game: 게임 연결 설정에 키 저장
    Game->>API: X-Game-Key와 대상 게임 ID로 요청
    API->>DB: 키 해시로 게임 조회
    alt 유효한 키와 같은 게임 ID
        API-->>Game: 인증된 게임의 설정
    else 키 누락, 오류 또는 폐기
        API-->>Game: 401
    else 키가 다른 게임에 속함
        API-->>Game: 403
    end
```

재발급은 기존 해시를 덮어쓰고, 폐기는 해시를 지운다. 두 작업은 성공 직후 시작하는 인증 요청부터 이전 키를 거절한다. 키 원문을 잃어버렸거나 발급 응답을 받지 못했다면 재발급한다.

점수 제출과 랭킹에는 `GamesModule`의 `GameKeyGuard`를 적용한다. 경로에 `:gameId`가 있으면 가드가 키의 게임 ID와 일치하는지 검사한다. 핸들러는 `@CurrentGame()`에서 읽은 ID를 DB 조회·저장 조건에 쓰고, 함께 받은 `scoreOrder`와 `maxScore`를 점수 검증과 랭킹에 쓴다.
