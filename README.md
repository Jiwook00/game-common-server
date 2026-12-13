# game-common-server

여러 게임이 함께 쓰는 공통 게임 서버다. 새 게임이 생겨도 서버 코드를 고치지 않고 "등록 → 키 발급 → 몇 줄 연결"로 랭킹을 붙이는 것이 목표다.

- 스택: NestJS(TypeScript) · PostgreSQL · Redis · Docker Compose
- 원본 데이터는 PostgreSQL이고, Redis는 빨라야 하는 곳(랭킹, 키 확인 캐시)에만 쓴다
- 계획과 진행: [에픽 #1](https://github.com/Jiwook00/game-common-server/issues/1)

지금은 뼈대 단계다. 서버·PostgreSQL·Redis가 함께 뜨고, `GET /health`가 연결 상태를 알려 준다. 기능 API는 이슈 순서대로 더한다.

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
```

테스트는 모의 객체 없이 실제 PostgreSQL·Redis에 붙는다. 접속 주소는 `DATABASE_URL`, `REDIS_URL`이고 기본값은 `compose.yaml`의 로컬 값이다(`.env.example`).

## 새 게임 붙이기

새 게임은 서버 코드를 고치지 않고 "등록 → 키 → 클라이언트 파일 하나"로 붙인다. [`examples/sample-game`](examples/sample-game)(반응 속도, 낮을수록 1등인 `asc` 게임)이 그 예이고, 순서는 [`docs/connect-a-game.md`](docs/connect-a-game.md)에 있다.

![샘플 게임: 반응 속도](docs/images/sample-game-1280.png)

**등록부터 첫 점수가 랭킹에 뜨기까지 24초.** 서버가 떠 있는 상태에서 문서의 1~3단계 명령(등록, `config.js` 만들기, 정적 서버 실행)을 이어 실행하고 샘플 게임 3라운드를 눌러 평균 점수가 랭킹에 나타날 때까지다(2026-12-13, 로컬 Docker Compose, 서버를 처음 빌드해 띄우는 데는 14초가 따로 든다). 명령은 한 번에 이어 실행했으므로 사람이 복사·붙여넣는 시간은 빠져 있다. 이 PR의 `src/` 변경은 0줄이다.

## 다시 배포하기

[처음 배포](docs/deploy.md)를 마쳤다면 EC2에 SSH로 접속해 저장소 디렉터리에서 `git switch main && git pull --ff-only`를 실행한다. 이어 `sudo docker compose -p gcs-prod -f compose.prod.yaml up --build -d --wait`로 갱신한다. 새 서버 컨테이너는 시작할 때 마이그레이션을 적용한다. 마지막으로 내 컴퓨터에서 `curl -fsS https://game-server.dwook.co/health`를 실행해 `status: "ok"`가 돌아오는지 확인한다.

```mermaid
flowchart LR
    Internet["인터넷"] -->|"HTTPS 443"| Proxy["Caddy"]
    subgraph EC2["EC2 · Docker Compose"]
        Proxy --> Server["NestJS"]
        Server --> PostgreSQL
        Server --> Redis
    end
```

외부 API는 443으로 접속한다. Caddy의 80은 인증서 검증과 HTTPS 리다이렉트에 쓰인다. 서버·PostgreSQL·Redis는 Compose 네트워크에서 통신한다.

## 문서

| 문서                                               | 내용                                                    |
| -------------------------------------------------- | ------------------------------------------------------- |
| [`docs/acceptance.md`](docs/acceptance.md)         | 합격 기준. 테스트 이름에 붙은 ID가 여기를 가리킨다      |
| [`docs/connect-a-game.md`](docs/connect-a-game.md) | 새 게임을 붙이는 순서(등록 → 키 → 클라이언트 → 첫 점수) |
| [`docs/scores.md`](docs/scores.md)                 | 점수 제출과 랭킹 API, 처리 흐름                         |
| [`docs/deploy.md`](docs/deploy.md)                 | EC2 첫 배포, 검증, 비용 정리                            |
| [`docs/decisions/`](docs/decisions/README.md)      | 결정 기록(ORM, 테스트 방식 등)                          |
| [`AGENTS.md`](AGENTS.md)                           | 작업 방식과 규칙(사람과 AI 에이전트 공통)               |

작업 방식은 [workflow-kit](https://github.com/Jiwook00/workflow-kit)을 따른다. 합격 기준 먼저, 실패하는 테스트 먼저, 이슈 하나가 PR 하나다.
