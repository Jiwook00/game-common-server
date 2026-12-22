# game-common-server

여러 게임이 함께 쓰는 공통 게임 서버다. 게임마다 랭킹 서버를 새로 만들지 않도록, 새 게임은 서버 코드를 고치지 않고 "등록 → 키 발급 → 몇 줄 연결"로 랭킹을 붙인다.

- 데모: [https://game-server.dwook.co](https://game-server.dwook.co) — 이 서버를 같이 쓰는 두 게임(반응 속도 게임, 피자 게임)의 랭킹 Top 5가 실시간으로 나란히 뜨고, [`/play`](https://game-server.dwook.co/play/)에서 반응 속도 게임을 바로 해 볼 수 있다. 첫 화면은 동의한 게임만 키 없이 읽는 공개 경로를 쓰며, 게임을 붙이는 방식과는 별개다([결정 013](docs/decisions/013-첫-화면과-공개-랭킹.md))
- 스택: NestJS(TypeScript) · PostgreSQL · Redis · Docker Compose. 원본은 PostgreSQL이고, Redis는 빨라야 하는 곳(랭킹, 키 확인 캐시)에만 쓰며 비어도 PostgreSQL로 다시 채운다
- 계획과 진행: [에픽 #1](https://github.com/Jiwook00/game-common-server/issues/1)

```sh
curl -fsS https://game-server.dwook.co/health
```

| 숫자                                | 값                                                                               | 측정                                                                                                                                                                                                                                             |
| ----------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 새 게임을 붙이는 서버 코드          | **0줄**, 등록부터 첫 점수가 랭킹에 뜨기까지 24초                                 | 샘플 게임, 로컬 Docker Compose ([#19](https://github.com/Jiwook00/game-common-server/pull/19), [아래](#새-게임-붙이기))                                                                                                                          |
| 재시도했을 때 누락·중복             | **0건**                                                                          | 1,000명이 동시에 10,000건을 제출하고 실패하면 같은 `requestId`로 재시도, 모두 한 번씩 기록됨. 로컬                                                                                                                                               |
| 100명이 동시에 제출·조회            | 오류 0%, 제출 p95 256~301ms                                                      | 로컬([부하 리포트](docs/load-test.md#재구성-공유와-제출-대기열-22-2단계))                                                                                                                                                                        |
| 한 게임에 초당 몇 건까지 안정적인가 | 배포 서버 **225건/s**(2회 모두 통과, 제출 p95 229~368ms), 관측 포화는 약 230건/s | 맥의 k6(최대 800 VU)에서 인터넷을 통해 서울 배포 서버의 한 게임에 열린 부하를 보냈다. 배포 서버도 합격선 **100건/s**를 2회 모두 통과했다. 한가한 로컬은 안정 250건/s, 포화 약 400건/s. [배포·로컬 부하 리포트](docs/load-test.md#배포-서버-결과) |
| 1,000명이 쉬지 않고 제출(한계 시험) | 성공 제출 293~378건/s, 오류율 중앙값 2.43%(이전 5회)                             | 로컬. 닫힌 부하라 환경에 따라 크게 갈린다(이번엔 바쁠 때 오류 10.1%, 한가할 때 0%). 목표가 아니라 기록이다([설계 문서](docs/architecture.md#한-게임-처리량-천장))                                                                                |

**어디까지 검증했나.** 점수 제출·랭킹·키 캐시는 실제 PostgreSQL·Redis에 붙는 자동 테스트로 확인하고 PR마다 CI가 돌린다([합격 기준](docs/acceptance.md)). 같은 점수 제출과 랭킹 검증을 [배포 서버](docs/load-test.md#배포-서버-결과)에서도 실행했다. 배포 수치는 맥에서 인터넷을 거쳐 쟀다.

## 서버 구성

EC2 한 대 안에서 Caddy·서버·PostgreSQL·Redis가 Docker Compose로 돈다. 바깥에는 Caddy의 80·443만 연다. Caddy는 첫 화면(`/`)과 반응 속도 게임(`/play/`)의 정적 파일을 직접 내고, 나머지 요청은 서버로 넘긴다. API는 443(HTTPS)으로 받고, 80은 인증서 발급 확인과 HTTPS로 넘기는 리다이렉트에만 쓴다. SSH(22)는 관리자 IP에만 연다([배포 절차](docs/deploy.md)). PostgreSQL·Redis 포트는 바깥에 게시하지 않는다.

```mermaid
flowchart LR
    subgraph Outside["바깥"]
        Browser["브라우저 게임"]
        Backend["게임 서버·CLI"]
        Admin["관리자"]
    end
    subgraph EC2["EC2 한 대 · Docker Compose"]
        Caddy["Caddy<br/>HTTPS 443 · 80은 리다이렉트"] --> Server["NestJS 서버"]
        Server -->|"원본: 게임, 점수"| PostgreSQL[("PostgreSQL")]
        Server -->|"랭킹, 키 확인 캐시"| Redis[("Redis")]
    end
    Browser -->|"X-Game-Key"| Caddy
    Backend -->|"X-Game-Key"| Caddy
    Admin -->|"관리자 토큰"| Caddy
    Admin -.->|"SSH 22 · 관리자 IP만"| EC2
```

## 점수 제출과 랭킹 조회

게임은 `X-Game-Key`로 자기 게임을 알린다. 서버는 키를 확인하고, 점수를 PostgreSQL에 먼저 기록한 뒤 Redis 랭킹을 고친다.

```mermaid
sequenceDiagram
    actor Game as 게임
    participant API as 서버
    participant Redis
    participant DB as PostgreSQL

    Game->>API: POST /scores (X-Game-Key, requestId, score)
    API->>Redis: 키 확인(캐시 60초)
    Note over API,DB: 캐시에 없으면 DB에서 키 해시로 확인
    API->>API: 점수 DTO 검증 및 게임별 상한·판 시작 토큰 확인
    API->>DB: 점수 기록. 같은 requestId는 한 건만
    API->>Redis: 랭킹 갱신(실패해도 제출은 성공)
    API-->>Game: 201 (재전송은 200)

    Game->>API: GET /rankings?playerId=…
    API->>API: 랭킹 쿼리 DTO 검증
    API->>DB: 게임의 마지막 기록 ID
    alt Redis가 최신이다
        API->>Redis: Top N과 내 순위
    else Redis가 뒤처졌다
        API->>DB: 빠진 기록만 읽어 Redis에 더한다(따라잡기)
        API->>Redis: Top N과 내 순위
    else Redis가 비었다
        API->>DB: 게임 전체를 한 번 다시 채운다(재구성)
    else Redis 장애
        API->>DB: 순위를 직접 계산한다(폴백)
    end
    API-->>Game: Top N과 내 순위
```

- 같은 `requestId`로 다시 보내도 기록은 하나다. DB의 고유 제약이 지킨다([결정 005](docs/decisions/005-점수-기록과-요청-id.md))
- Redis가 죽어도 점수는 기록되고 조회는 DB로 답한다. 붐벼서 못 받으면 `503 + Retry-After`를 주고, 같은 `requestId`로 다시 보내면 된다([결정 010](docs/decisions/010-과부하-응답.md))
- 요청·응답 규칙은 [`docs/scores.md`](docs/scores.md), 테이블과 Redis 키 이름은 [`docs/architecture.md`](docs/architecture.md#데이터-구조)에 있다

## 새 게임 붙이기

새 게임은 서버 코드를 고치지 않고 "등록 → 키 → 클라이언트 파일 하나"로 붙인다. [`examples/sample-game`](examples/sample-game)(반응 속도 게임, 낮을수록 1등인 `asc` 게임)이 그 예이고, 순서는 [`docs/connect-a-game.md`](docs/connect-a-game.md)에 있다.

```mermaid
flowchart LR
    A["1. 관리자 API로 등록<br/>(정렬 방향, 최대 점수, 허용 출처)"] --> B["2. 게임 키를 한 번 받는다"]
    B --> C["3. 게임에<br/>gcs-client.js와 키를 넣는다"]
    C --> D["4. 첫 점수가 랭킹에 뜬다"]
```

![샘플 게임: 반응 속도 게임](docs/images/sample-game-1280.png)

**등록부터 첫 점수가 랭킹에 뜨기까지 24초.** 서버가 떠 있는 상태에서 문서의 1~3단계 명령(등록, `config.js` 만들기, 정적 서버 실행)을 이어 실행하고 샘플 게임 3라운드를 눌러 평균 점수가 랭킹에 나타날 때까지다(2026-12-13, 로컬 Docker Compose, 서버를 처음 빌드해 띄우는 데는 14초가 따로 든다). 명령은 한 번에 이어 실행했으므로 사람이 복사·붙여넣는 시간은 빠져 있다. 이 작업([#19](https://github.com/Jiwook00/game-common-server/pull/19))의 `src/` 변경은 0줄이다.

## 이 저장소는 이렇게 만들었다

코드는 대부분 AI가 쓴다. 그래서 사람이 모든 줄을 읽는 대신, 테스트와 자동 검사가 먼저 확인하고 사람은 합격 기준과 결정 기록을 본다. 작업 방식은 [`AGENTS.md`](AGENTS.md)에 있다. 이 방식은 여러 저장소에서 같이 쓰려고 정리해 둔 [workflow-kit](https://github.com/Jiwook00/workflow-kit)에서 가져왔다. 저장소를 처음 만들 때 키트의 기본 틀(AGENTS.md, 합격 기준, PR 템플릿, 커밋 전 검사와 CI)을 [#13](https://github.com/Jiwook00/game-common-server/pull/13)의 첫 커밋들로 깔고 시작했고, 여기서 효과를 본 방식(병합 전 다른 에이전트 리뷰, 공개 저장소에 남길 기록 나누기)은 다시 키트에 넣었다.

| 순서                          | 하는 일                                                                                                                                                               | 예                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. 합격 기준 먼저             | 만들기 전에 "무엇이 통과해야 하는가"를 [`docs/acceptance.md`](docs/acceptance.md)에 ID로 적는다                                                                       | 영역 A~H, 항목 60여 개. 테스트 이름에 ID가 붙는다                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2. 실패하는 테스트 먼저       | 테스트를 쓰고 실패하는 것을 본 뒤 구현한다. 모의 객체 없이 실제 PostgreSQL·Redis에 붙는다                                                                             | [#13](https://github.com/Jiwook00/game-common-server/pull/13): `/health` 테스트가 대상이 없어 실패하는 것을 확인했고, 구현 뒤 일부러 망가뜨려 보니 H2~H4가 잡아냈다                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 3. 작은 PR로 나눠 병합        | 이슈를 작은 PR(400줄 안팎)로 나누고 병합 커밋으로 병합한다. 병합은 사람이 맡긴 코디네이터 에이전트가 사람 계정으로 한다. CI(`check`, `compose`)가 필수다              | #13~#29(PR 14개, 모두 병합 커밋). 보통 이슈 하나에 PR 하나이고, 이슈 #22는 [#23](https://github.com/Jiwook00/game-common-server/pull/23)·[#24](https://github.com/Jiwook00/game-common-server/pull/24)·[#28](https://github.com/Jiwook00/game-common-server/pull/28) 세 PR로, 반대로 [#29](https://github.com/Jiwook00/game-common-server/pull/29) 하나가 #9·#10·#26을 닫았다                                                                                                                                                                                                                                                                                                                        |
| 4. 결정 기록                  | 설계 선택은 [`docs/decisions/`](docs/decisions/README.md)에 대안과 트레이드오프를 적는다                                                                              | 13개. 예: 대기열을 구현해 쟀지만 나빠서 넣지 않은 이유([011](docs/decisions/011-재구성-공유와-제출-대기열.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 5. PR마다 작업 모델 표기      | 계획·결정과 구현을 어떤 모델이 했는지 PR 본문에 남긴다. Claude와 Codex 워커가 이슈를 나눠 맡는다                                                                      | Redis 랭킹 [#16](https://github.com/Jiwook00/game-common-server/pull/16)은 Codex, 샘플 게임 [#19](https://github.com/Jiwook00/game-common-server/pull/19)과 따라잡기 [#24](https://github.com/Jiwook00/game-common-server/pull/24)는 Claude                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 6. 병합 전 다른 에이전트 리뷰 | PR을 쓴 에이전트가 아닌 다른 에이전트(Codex)가 GitHub 리뷰를 남기고(첫 줄 `**Codex 리뷰**`), 작성자가 줄마다 고친 커밋이나 고치지 않은 이유를 답글로 남긴 뒤 병합한다 | [#27](https://github.com/Jiwook00/game-common-server/pull/27)·[#28](https://github.com/Jiwook00/game-common-server/pull/28)·[#29](https://github.com/Jiwook00/game-common-server/pull/29)의 리뷰와 답글. 이미 병합된 PR에 남긴 리뷰 중 당시 `main`에 남아 고쳐야 할 항목은 후속 이슈 [#26](https://github.com/Jiwook00/game-common-server/issues/26)에 모아 [#27](https://github.com/Jiwook00/game-common-server/pull/27)·[#28](https://github.com/Jiwook00/game-common-server/pull/28)·[#29](https://github.com/Jiwook00/game-common-server/pull/29)에서 처리했다. 고치지 않은 항목은 사유를 답글로 남겼다([#27 예](https://github.com/Jiwook00/game-common-server/pull/27#discussion_r4904797958)) |

### 부하 테스트로 문제를 찾아 고친 흐름

로컬에서 1,000명이 한 게임에 동시에 10번씩 제출·조회하게 했다(재시도 없음). 숫자는 모두 로컬이다. 정합성(조용한 누락·중복·Redis와 DB 순서 불일치)은 모든 측정에서 0건이었고, 고친 것은 "붐빌 때 어떻게 실패하고 얼마나 빨리 받는가"다.

| PR                                                                        | 찾은 것과 한 일                                                                                                                                                               | 숫자                                                                                |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [#21](https://github.com/Jiwook00/game-common-server/pull/21) 측정        | 제출의 20~42%가 500으로 실패한다. DB 연결 10개 중 7~8개가 같은 게임의 행 잠금을 기다렸고, 서버 로그의 오류는 모두 연결 대기 2초 초과였다. 재시도하면 10,000건이 모두 기록된다 | 제출 오류 20.9~41.7%                                                                |
| [#23](https://github.com/Jiwook00/game-common-server/pull/23) 과부하 응답 | 500을 `503 + Retry-After`로 바꾸고, 통계가 없는 새 게임에서 인덱스를 못 타던 쿼리(1.1~1.4ms → 0.05~0.07ms)와 왕복을 줄였다. 그러나 조회 오류가 늘었고 원인을 카운터로 좁혔다  | 제출 오류 40.25% → 4.66%, 조회 오류 2.07% → 44.97%, Redis 전체 재구성 175 → 3,641번 |
| [#24](https://github.com/Jiwook00/game-common-server/pull/24) 따라잡기    | 제출 10,000건 중 8,336건의 Redis 갱신이 순서가 바뀌어 버려졌고, 조회가 게임 전체를 다시 채우는 일이 3,611번이었다. 빠진 기록만 읽어 더하는 방식으로 바꿨다                    | 재구성 0~1번, 조회 오류 중앙값 0.62%, 성공 제출 179 → 293~378건/s                   |

서버 안 제출 대기열도 구현해 쟀지만 모든 설정에서 오류율이 나빠 넣지 않았다. 남은 것은 한 게임의 커밋 처리량 천장이다. 1,000명이 쉬지 않고 제출하는 시험은 응답을 받자마자 다시 보내는 닫힌 부하라 실제 트래픽과 다르고 환경에 크게 흔들려서, 목표를 "한 게임에 초당 몇 건이 꾸준히 들어올 때까지 안정적인가"로 다시 정했다([결정 012](docs/decisions/012-부하-목표.md)). 한가한 로컬에서 안정한 가장 높은 단계는 **초당 250건**, 포화는 약 400건이고, 호스트가 바쁠 때도 매번 통과한 합격선은 **초당 100건**이다. 맥에서 인터넷을 통해 배포 서버의 한 게임에 열린 부하를 보냈을 때 **초당 225건**까지 안정했고(제출 p95 229~368ms), k6 최대 800 VU 구성에서 관측한 포화 처리량은 약 230건/s였다. 처리량을 더 올리는 후속 선택지(제출 묶어 저장, 줄 세우기 없애기, 대기열, DB 나누기)와 각각 언제 필요해지는지는 [설계 문서](docs/architecture.md#한-게임-처리량-천장)에 있다. 전체 숫자와 해석은 [`docs/load-test.md`](docs/load-test.md)에 있다.

## 알려진 한계

- **게임 키가 공개되면 점수를 꾸며 보낼 수 있다.** 웹 게임에 넣은 키는 누구나 볼 수 있다. 지금은 점수 범위 검사, 재전송 방지, 키 폐기·재발급, 게임별 허용 출처까지 막는다. 플레이어 인증, 요청 제한, 이상 점수 탐지는 실제 서비스라면 더할 것이다([설계 문서](docs/architecture.md#알려진-한계))
- 서버·PostgreSQL·Redis가 한 호스트에 있어 호스트가 멈추면 서비스도 멈춘다. 커질 때의 구조와 바꾸는 시점은 [설계 문서](docs/architecture.md#커질-때의-구조)에 있다

## 실행

Docker가 필요하다.

```sh
docker compose up --build
curl localhost:3000/health
# {"status":"ok","checks":{"database":"up","redis":"up"}}
```

PostgreSQL이나 Redis가 내려가 있으면 503이고, 어느 쪽이 문제인지 `checks`에 나온다.

```json
{ "status": "error", "checks": { "database": "up", "redis": "down" } }
```

## 개발

Node 22가 필요하다(`.nvmrc`).

```sh
npm ci
npm run db:up      # PostgreSQL·Redis만 띄운다
npm run check      # 포맷 → 린트 → 타입 → 시크릿 → 테스트
npm run loadtest   # 부하 테스트: 한 게임에 초당 N건을 단계별로(손으로 돌린다). 한계 시험은 loadtest:stress. 방법은 docs/load-test.md
```

테스트는 모의 객체 없이 실제 PostgreSQL·Redis에 붙는다. 접속 주소는 `DATABASE_URL`, `REDIS_URL`이고 기본값은 `compose.yaml`의 로컬 값이다(`.env.example`).

## 다시 배포하기

[처음 배포](docs/deploy.md)를 마쳤다면 EC2에 SSH로 접속해 저장소 디렉터리에서 `git switch main && git pull --ff-only`를 실행한다. 이어 `sudo docker compose -p gcs-prod -f compose.prod.yaml up --build -d --wait`로 갱신한다. 새 서버 컨테이너는 시작할 때 마이그레이션을 적용한다. 첫 화면과 `/play/`는 저장소 폴더를 그대로 내보내므로 `git pull`로 바뀌고, 배포 때 만든 `examples/sample-game/config.js`는 커밋하지 않는 파일이라 그대로 남는다. 마지막으로 내 컴퓨터에서 `curl -fsS https://game-server.dwook.co/health`를 실행해 `status: "ok"`가 돌아오는지 확인한다.

외부 API는 443으로 접속한다. Caddy의 80은 인증서 검증과 HTTPS 리다이렉트에 쓰인다. 서버·PostgreSQL·Redis는 Compose 네트워크에서 통신한다.

## 문서

| 문서                                               | 내용                                                             |
| -------------------------------------------------- | ---------------------------------------------------------------- |
| [`docs/architecture.md`](docs/architecture.md)     | 설계: 지금 구조와 이유, 데이터 구조, 커질 때의 구조, 알려진 한계 |
| [`docs/acceptance.md`](docs/acceptance.md)         | 합격 기준. 테스트 이름에 붙은 ID가 여기를 가리킨다               |
| [`docs/decisions/`](docs/decisions/README.md)      | 결정 기록 13개(ORM, 테스트 방식, Redis 랭킹, 과부하 응답 등)     |
| [`docs/load-test.md`](docs/load-test.md)           | 부하 테스트와 정합성 검증 리포트(로컬 측정)                      |
| [`docs/connect-a-game.md`](docs/connect-a-game.md) | 새 게임을 붙이는 순서(등록 → 키 → 클라이언트 → 첫 점수)          |
| [`docs/scores.md`](docs/scores.md)                 | 점수 제출과 랭킹 API, 처리 흐름                                  |
| [`docs/deploy.md`](docs/deploy.md)                 | EC2 첫 배포, 검증, 비용 정리                                     |
| [`AGENTS.md`](AGENTS.md)                           | 작업 방식과 규칙(사람과 AI 에이전트 공통)                        |

### Redis를 처음 쓰며 남긴 노트

Redis를 처음 쓰면서 명령을 직접 입력해 보며 정리한 노트다. 순서대로 읽으면 캐시, 랭킹, 어긋남의 복구까지 이어진다.

1. [Redis로 캐시 맛보기](docs/learning/redis-cache.md): 캐시 적중·만료·무효화와 게임 키 캐시
2. [Redis Sorted Set으로 랭킹 맛보기](docs/learning/redis-sorted-set.md): 점수 정렬과 내 순위
3. [Redis 랭킹의 재구성과 따라잡기](docs/learning/redis-rebuild-catchup.md): DB와 어긋나는 이유와 빠진 것만 채우는 방법
