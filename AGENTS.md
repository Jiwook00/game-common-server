# game-common-server — 에이전트 공통 지침

Claude Code, Codex 등 여러 에이전트가 이 파일을 공통 지침으로 쓴다(`CLAUDE.md`는 이 파일을 불러온다). 한국어로 쓰고 답한다.

## 프로젝트

여러 게임이 함께 쓰는 공통 게임 서버다. 새 게임이 생겨도 서버 코드를 고치지 않고 "등록 → 키 발급 → 몇 줄 연결"로 랭킹을 붙인다. 포트폴리오용 데모이고 공개 저장소다. 상위 계획은 에픽 #1에 있다.

- 스택: NestJS(TypeScript) · PostgreSQL · Redis · Docker Compose
- 원본 데이터는 PostgreSQL이다. Redis는 빨라야 하는 곳(랭킹, 키 확인 캐시)에만 쓰고, 비어도 PostgreSQL로 다시 채울 수 있어야 한다
- 서버는 EC2 한 대에 Docker Compose로 올린다

## 일하는 방식

코드는 대부분 AI가 쓴다. 사람이 모든 줄을 읽는 대신 테스트와 자동 검사가 먼저 확인하고, 사람은 합격 기준(`docs/acceptance.md`)·결정 기록(`docs/decisions/`)을 본다.

## 구조

| 경로                 | 내용                                                               |
| -------------------- | ------------------------------------------------------------------ |
| `src/`               | NestJS 앱. 기능마다 모듈 폴더 하나(`health/`, `db/` 등)            |
| `src/db/`            | Drizzle 스키마, 마이그레이션 실행기, `migrations/`(SQL)            |
| `loadtest/`          | k6 부하 시나리오와 준비·검증 스크립트([리포트](docs/load-test.md)) |
| `examples/`          | 게임을 붙이는 예(`sample-game/`). 서버 코드와 별개다               |
| `test/`              | 실제 PostgreSQL·Redis에 붙는 테스트와 `support/` 도우미            |
| `docs/acceptance.md` | 합격 기준(영역 ID)                                                 |
| `docs/decisions/`    | 결정 기록                                                          |
| `scripts/`           | 시크릿 검사, 훅 설치                                               |
| `compose.yaml`       | 서버·PostgreSQL·Redis를 한 번에 띄운다                             |

## 안전 규칙 (반드시)

- 키·시크릿은 환경 변수로만 둔다. `.env*`는 커밋하지 않는다(`.env.example`만)
- 공개 저장소다. 실제 운영 주소, 개인정보, 접속 정보를 코드·문서·이슈·PR에 쓰지 않는다

## 작업 순서

1. **합격 기준을 먼저**: `docs/acceptance.md`나 이슈의 "합격 기준" 칸에서 이번 작업의 ID를 찾는다. 없으면 "무엇이 통과해야 하는가"를 먼저 적고 확인받는다
2. **실패하는 테스트를 먼저**: 테스트를 쓰고 실패하는 것을 확인한다. 처음부터 통과하는 테스트는 아무것도 지키지 않는다
3. 구현한다
4. `npm run check`가 통과해야 커밋한다
5. 작은 PR을 연다. CI가 통과하면 조율자에게 알려 다른 에이전트 리뷰를 요청하고(아래 "PR"), 리뷰 답글까지 달아 병합 가능한 상태로 만든다. 병합은 사람이 맡긴 조율자가 한다

테스트를 쓰지 않아도 되는 변경: 문구, 스타일, 문서만 바꾸는 변경.

## 명령어

| 명령                        | 하는 일                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------- |
| `npm run check`             | 포맷 검사 → 린트 → 타입 → 시크릿 검사 → 테스트(커밋 전에). 테스트는 PostgreSQL·Redis가 떠 있어야 한다   |
| `npm run format`            | Prettier로 전체 포맷                                                                                    |
| `npm run db:up`             | PostgreSQL·Redis만 띄운다(테스트·로컬 개발용)                                                           |
| `npm run build`             | `dist/`로 컴파일한다                                                                                    |
| `npm start`                 | 컴파일한 서버를 띄운다. 환경 변수는 `.env.example` 참고                                                 |
| `npm run db:generate`       | `src/db/schema.ts`의 변경으로 마이그레이션 SQL을 만든다                                                 |
| `npm run db:migrate`        | 마이그레이션을 적용한다                                                                                 |
| `docker compose up --build` | 서버·PostgreSQL·Redis를 한 번에 띄운다(서버가 뜰 때 마이그레이션을 적용)                                |
| `npm run loadtest`          | 부하 테스트(준비 → k6 → 정합성 검증). 손으로 돌리고 CI에는 없다. [docs/load-test.md](docs/load-test.md) |
| `npm run loadtest:stress`   | 한계 시험(1,000명이 쉬지 않고 제출). 기본 `loadtest`는 한 게임에 초당 N건을 단계별로 올린다             |

## 자동 검사

- TypeScript `strict`, `noUncheckedIndexedAccess`. HTTP 요청은 DTO와 전역 `ValidationPipe`로 검증한다. 외부 응답처럼 DTO로 검증하지 않는 경계에서는 `any` 대신 `unknown`을 받아 검증한다
- ESLint(typescript-eslint `strictTypeChecked`). 규칙을 끄려면 그 줄에 이유를 쓴다
- 포맷은 Prettier가 정한다. 줄바꿈을 손으로 맞추지 않는다
- 커밋 전 훅(husky + lint-staged)이 바뀐 파일의 포맷·린트와 시크릿을 검사한다. 훅을 건너뛰지 않는다(`--no-verify` 금지). CI가 같은 검사를 다시 한다
- `main`은 PR로만 바꾸고, CI(`check`, `compose`) 통과가 필수다

## 테스트 규칙

- 테스트 이름에 합격 기준 ID를 붙인다(`H2 DB가 내려가 있으면 …`)
- 테스트를 지우거나 `skip`하거나 기대값을 느슨하게 바꿔 통과시키지 않는다. 기준을 바꿔야 하면 **별도 PR**로 이유를 적는다
- 버그를 고칠 때는 그 버그를 재현하는 테스트부터 쓴다
- PostgreSQL·Redis는 실제로 띄워서 붙는다. 흉내 내지 않는다. CI에서는 서비스 컨테이너를 쓴다
- 연결 실패는 닫힌 포트를 가리켜서 재현한다(실제 클라이언트가 실제로 실패한다)
- 테스트가 DB를 바꾸면 테스트마다 새 데이터베이스를 만들고 끝나면 지운다(`test/support/test-database.ts`)
- 외부 서비스는 모의 서버나 주입한 `fetch`로 대신한다. 실제 키 없이 CI가 통과해야 한다

## 코드 규칙

- 설정은 환경 변수에서 `src/config/`가 한 번 읽고 검증한다. 다른 곳에서 `process.env`를 직접 읽지 않는다
- 정합성이 걸린 규칙(중복 제출, 순위)은 서버가 DB와 Redis에서 다시 확인한다. 클라이언트가 보낸 값을 믿지 않는다
- 스키마 변경은 `src/db/schema.ts`를 고치고 `npm run db:generate`로 SQL을 만든다. 만들어진 SQL 파일을 손으로 고치지 않는다
- 마이그레이션을 생성할 때 `npm run db:generate -- --name ranking_records`처럼 변경 내용을 나타내는 이름을 지정한다
- 새 의존성은 PR 본문에 이유를 쓴다
- 설계 선택은 `docs/decisions/NNN-제목.md`에 남긴다

## 브랜치와 배포

- 브랜치는 `main` 하나에서 따고, PR로만 병합한다(병합 커밋)
- 배포는 #7(EC2 한 대 + Docker Compose)에서 정한다. 그 전에는 배포하지 않는다

## 커밋

- 형식은 Conventional Commits(`타입(범위): 설명`)다. 타입·범위는 영어로, **설명과 본문은 한국어로** 쓴다. 코드 식별자, 명령어, 경로만 원래 표기로 둔다
- 타입: `feat` `fix` `refactor`(동작은 그대로, 구조만 변경) `test` `docs` `chore` `ci` `build` `perf`
- 한 커밋에 한 의도를 담는다. 제목은 한 줄(50자 안팎, 마침표 없음)로 쓰고, 한 줄 띄운 뒤 본문에 왜 바꿨는지와 영향을 적는다
- 관련 합격 기준 ID는 본문 첫 줄에 적는다. 위치만 바꾼 커밋은 `refactor`이고 본문에 "내용 변경 없음"을 적는다
- AI가 함께 쓴 커밋은 `Co-Authored-By` 트레일러를 남긴다

## PR

- PR 제목은 커밋과 같은 형식이고 본문은 한국어로 쓴다. 템플릿(`.github/pull_request_template.md`)을 채운다
- 이슈 하나가 PR 하나다. 본문에 `Closes #이슈`와 `Refs #에픽`을 쓰고, 작업 모델과 "임시 결정" 표(고른 것 / 다른 선택지 / 이유)를 남긴다
- 리뷰할 변경은 400줄 안팎이다(테스트, 잠금 파일, 순수 이동은 세지 않는다). 넘으면 나눈다
- **위치 이동·이름 바꾸기와 내용 수정은 다른 PR**로 올린다
- 병합은 병합 커밋(`gh pr merge --merge`)으로 한다
- **병합 전 리뷰**: PR을 연 에이전트가 아닌 다른 에이전트(Codex)가 GitHub 리뷰를 남긴다(본문 첫 줄 `**Codex 리뷰**`). 리뷰는 자동으로 오지 않는다. CI가 통과하면 조율자에게 요청을 부탁한다
- 리뷰 줄마다 답글을 단다. 고쳤으면 `고침: <커밋>`, 안 고치면 `고치지 않음: <이유>`. PR을 연 에이전트가 CI 통과, 리뷰 답글, 충돌 해소까지 맡는다
- 이번 PR에서 안 고치는 리뷰 항목과 병합된 PR의 리뷰는 이슈 하나로 모은다

## 도구별

- Claude Code: 커맨드는 `/…`로 부른다
- Codex: 스킬은 `$…`로 부른다
