# 점수 제출과 랭킹

게임은 [게임 키](game-registration.md)(`X-Game-Key`)로 자기 게임의 점수를 제출하고 랭킹을 읽는다. 게임 ID는 요청에 넣지 않는다. 키가 곧 게임이다. 점수는 PostgreSQL `scores`에 쌓고, 랭킹 순서는 Redis Sorted Set에서 읽는다. [점수 기록 결정](decisions/005-점수-기록과-요청-id.md) · [Redis 랭킹 결정](decisions/006-redis-랭킹.md)

| 요청                             | 인증                    | 성공 응답                                    |
| -------------------------------- | ----------------------- | -------------------------------------------- |
| `POST /sessions`                 | `X-Game-Key: <게임 키>` | 201과 판 시작 토큰(토큰을 켠 게임만)         |
| `POST /scores`                   | `X-Game-Key: <게임 키>` | 새 기록은 201, 같은 요청 ID의 재전송은 200   |
| `GET /rankings?limit=&playerId=` | `X-Game-Key: <게임 키>` | 200과 Top N, `playerId`를 주면 내 순위(`me`) |

## 점수 제출

```json
{
  "playerId": "player-1",
  "requestId": "3f2a9c1e-0b7d-4c55-9a43-2d6f8e1b7a10",
  "score": 8200,
  "metadata": { "stage": 3, "character": "바리스타" }
}
```

| 항목        | 규칙                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `playerId`  | 1~64자. 영문, 숫자, `_ . : @ -`                                                                         |
| `requestId` | 1~128자. 같은 글자 규칙. 게임 안에서 고유하다. 제출마다 새로 만들고, 네트워크 재전송에는 같은 값을 쓴다 |
| `score`     | 0 이상 게임의 `maxScore` 이하인 정수                                                                    |
| `metadata`  | 선택. JSON 객체, 직렬화한 크기 1,024바이트 이하. 서버는 내용을 해석하지 않고 그대로 저장해 돌려준다     |

응답은 저장된 기록(`playerId`, `requestId`, `score`, `metadata`, `createdAt`)이다. 점수 DTO가 입력 형태를 검사하고 서비스가 게임의 점수 상한과 판 시작 토큰을 확인한다. 규칙을 어기면 400과 문자열 `message`를 돌려준다. [요청 검증 결정](decisions/017-요청-검증.md) 같은 `requestId`를 다른 플레이어·점수·메타데이터로 다시 쓰면 409이고 처음 기록은 그대로 남는다.

접속 IP와 게임별로 기본 60초에 120회까지 제출할 수 있다. 한도를 넘기면 429와 남은 초를 담은 `Retry-After`를 받는다. 다시 보낼 때는 같은 `requestId`를 쓴다. [점수 제출 요청 제한 결정](decisions/014-점수-제출-요청-제한.md)

## 판 시작 토큰

게임을 `sessionMinMs`(최소 판 시간, ms)로 켜면 점수를 낼 때마다 서버가 시작시킨 판의 토큰이 있어야 한다. 키만으로는 점수를 못 낸다. 끈 게임(기본)은 위의 설명 그대로 동작한다. [판 시작 토큰 결정](decisions/015-판-시작-토큰.md)

1. 판을 시작할 때 `POST /sessions`를 부른다. 201과 `{ "sessionToken": "...", "sessionId": "...", "startedAt": "..." }`를 받는다. 끈 게임은 404, 접속 IP·게임별 한도(제출과 따로 센다, 기본 분당 120회)를 넘기면 429다.
2. 판이 끝나면 `POST /scores`에 `sessionToken`을 함께 보낸다. 판 ID가 `requestId`가 되므로 `requestId`는 생략하거나 `sessionId`와 같게 보낸다.
3. 토큰이 없거나 다른 게임의 것이거나 서명이 틀리면, 시작한 지 `sessionMinMs`가 안 지났거나 1시간이 넘었으면 400이다. 같은 토큰을 다시 보내면 처음 기록을 200으로 돌려준다(한 판에 한 번).

서버는 키·출처·요청 제한을 먼저 확인한다. 본문이 JSON 객체이면 토큰을 켠 게임의 토큰과 요청 ID를 먼저 대조하고, 이후 플레이어 ID·점수·메타데이터를 검사한다. 점수 오류는 게임별 범위를 안내하고 메타데이터 오류보다 먼저 응답한다. 추가 바디 필드는 무시한다.

`SESSION_TOKEN_SECRET`이 없는 서버에서 켠 게임의 시작·제출은 503이다. 켜고 끄는 방법은 [게임 등록](game-registration.md#판-시작-토큰-켜기)에 있다.

## 랭킹 조회

플레이어별 최고점 하나로 순위를 매긴다. 최고점은 게임의 `scoreOrder`에서 앞선 기록이다(`desc`는 높은 점수, `asc`는 낮은 점수). 동점이면 먼저 기록한 쪽이 앞서고 순위는 겹치지 않는다. `limit`은 기본 10, 1~100이다.

```json
{
  "rankings": [
    { "rank": 1, "playerId": "player-2", "score": 9100, "metadata": null },
    {
      "rank": 2,
      "playerId": "player-1",
      "score": 8200,
      "metadata": { "stage": 3 }
    }
  ],
  "me": {
    "rank": 2,
    "playerId": "player-1",
    "score": 8200,
    "metadata": { "stage": 3 }
  }
}
```

`me`는 `playerId`를 줬을 때만 있고, Top N 밖이어도 그 플레이어의 순위를 준다. 점수 기록이 없으면 `null`이다. `metadata`는 그 플레이어의 최고점 기록에 붙은 값이다.

## Redis 랭킹 다시 채우기

마이그레이션을 적용한 상태에서 서버와 같은 `DATABASE_URL`, `REDIS_URL`을 설정하고 `npm run rankings:rebuild`를 실행한다. 등록된 게임마다 PostgreSQL에서 최고 기록을 골라 Redis의 랭킹 키 두 개를 함께 교체한다. 실행 중 제출이 겹쳐도 최신 Redis 랭킹을 이전 스냅샷으로 덮지 않는다. Redis 연결에 실패하면 명령은 0이 아닌 종료 코드를 반환한다.

Compose로 서버가 실행 중이면 `docker compose exec server node dist/scores/rebuild-rankings.js`로 같은 명령을 실행할 수 있다.

Redis가 끊겨도 제출은 PostgreSQL에 기록된다. 조회는 PostgreSQL에서 랭킹을 계산해 답한다. Redis가 돌아온 뒤 갱신이 누락됐다면 다음 조회가 빠진 기록만 DB에서 읽어 따라잡고, 키가 비었다면 해당 게임을 다시 채운다. Redis 명령을 직접 실습할 수 있다. [Redis 공부 노트](learning/redis-sorted-set.md) · [재구성과 따라잡기](learning/redis-rebuild-catchup.md)

## 흐름

```mermaid
sequenceDiagram
    actor Game as 게임
    actor Operator as 운영자
    participant API as 게임 서버
    participant DTO as ValidationPipe와 DTO
    participant Scores as ScoresService
    participant DB as PostgreSQL
    participant Redis

    Game->>API: POST /scores (X-Game-Key, playerId, requestId, score, metadata)
    API->>DB: 키 해시로 게임 조회
    alt 키 누락, 오류 또는 폐기
        API-->>Game: 401
    else 유효한 키
        API->>Redis: 접속 IP와 게임별 요청 수 증가
        alt 한도 초과
            API-->>Game: 429와 Retry-After
        else 한도 이하 또는 Redis 장애
            API->>DTO: 본문이 JSON 객체인지 확인
            opt 토큰을 켠 게임
                API->>Scores: 판 시작 토큰과 요청 ID 확인
            end
            API->>DTO: 입력 형식과 metadata 검사
            API->>Scores: 게임별 점수 상한 확인
            alt 검증 실패
                API-->>Game: 400
            else 통과
                API->>DB: INSERT … ON CONFLICT (game_id, request_id) DO NOTHING
                alt 새 기록
                    DB-->>API: 점수 기록 커밋
                    API->>Redis: 이전 기록 ID가 맞으면 최고점과 버전 갱신
                    API-->>Game: 201과 저장된 기록
                else 같은 요청 ID가 이미 있음
                    API->>DB: 처음 기록 조회
                    alt 플레이어·점수·메타데이터가 같음
                        API-->>Game: 200과 처음 기록
                    else 내용이 다름
                        API-->>Game: 409
                    end
                end
            end
        end
    end

    Game->>API: GET /rankings?limit=10&playerId=player-1 (X-Game-Key)
    API->>DB: 키 해시로 게임 조회
    API->>DTO: limit과 playerId 검증
    API->>DB: 마지막 기록 ID 확인
    alt Redis에 최신 랭킹이 있음
        API->>Redis: Top N과 내 순위 읽기
        API->>DB: 기록 ID로 원점수와 메타데이터 읽기
    else 최신 랭킹을 Redis에서 읽지 못함
        opt Redis가 비었거나 뒤처짐
            API->>DB: 한 스냅샷에서 최고 기록과 마지막 기록 ID 읽기
            API->>Redis: 게임 랭킹을 교체하고 순위를 읽기
        end
        alt Redis에서 최신 랭킹을 읽음
            API->>DB: 기록 ID로 원점수와 메타데이터 읽기
        else Redis 조회 실패
            API->>DB: 플레이어별 최고점 → 순위 → Top N과 내 순위
        end
    end
    API-->>Game: 200과 rankings, me

    Operator->>API: npm run rankings:rebuild
    loop 등록된 게임마다
        API->>DB: 최고 기록과 마지막 기록 ID 읽기
        API->>Redis: 게임 랭킹 키 교체
    end
```

같은 요청 ID가 동시에 와도 `INSERT`는 고유 제약 때문에 한 요청만 성공한다. 나머지는 먼저 커밋된 기록을 읽어 200으로 돌려준다.
