# 점수 제출과 랭킹

게임은 [게임 키](game-registration.md)(`X-Game-Key`)로 자기 게임의 점수를 제출하고 랭킹을 읽는다. 게임 ID는 요청에 넣지 않는다. 키가 곧 게임이다. 점수는 PostgreSQL `scores`에 원본으로 쌓고, 랭킹은 요청마다 DB 정렬로 계산한다(#5에서 Redis로 옮길 때 비교 기준이 된다). 규칙의 이유는 [결정 기록 005](decisions/005-점수-기록과-요청-id.md)에 있다.

| 요청                             | 인증                    | 성공 응답                                    |
| -------------------------------- | ----------------------- | -------------------------------------------- |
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

응답은 저장된 기록(`playerId`, `requestId`, `score`, `metadata`, `createdAt`)이다. 규칙을 어기면 400이다. 같은 `requestId`를 다른 플레이어·점수·메타데이터로 다시 쓰면 409이고 처음 기록은 그대로 남는다.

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

## 흐름

```mermaid
sequenceDiagram
    actor Game as 게임
    participant API as 게임 서버
    participant DB as PostgreSQL

    Game->>API: POST /scores (X-Game-Key, playerId, requestId, score, metadata)
    API->>DB: 키 해시로 게임 조회
    alt 키 누락, 오류 또는 폐기
        API-->>Game: 401
    else 유효한 키
        API->>API: 형식 검증, score ≤ maxScore, metadata ≤ 1,024바이트
        alt 검증 실패
            API-->>Game: 400
        else 통과
            API->>DB: INSERT … ON CONFLICT (game_id, request_id) DO NOTHING
            alt 새 기록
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

    Game->>API: GET /rankings?limit=10&playerId=player-1 (X-Game-Key)
    API->>DB: 키 해시로 게임 조회(scoreOrder 확인)
    API->>DB: 플레이어별 최고점 → 순위 → Top N과 내 순위 (SQL 한 번)
    API-->>Game: 200과 rankings, me
```

같은 요청 ID가 동시에 와도 `INSERT`는 고유 제약 때문에 한 요청만 성공한다. 나머지는 먼저 커밋된 기록을 읽어 200으로 돌려준다.
