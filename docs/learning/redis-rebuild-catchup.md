# Redis 랭킹의 재구성과 따라잡기

[Sorted Set 노트](redis-sorted-set.md)에서 랭킹을 Redis에 두는 방법을 봤다. 이 노트는 그 랭킹이 PostgreSQL(원본)과 **어긋나는 이유**와, 어긋났을 때 **전부 다시 채우는 대신 빠진 것만 채우는 방법**을 다룬다. #22 2단계에서 고친 내용이다.

## 왜 Redis가 DB와 어긋나나

점수 하나를 제출하면 서버는 두 곳에 쓴다.

1. PostgreSQL에 기록을 넣고 커밋한다. 같은 게임의 제출은 게임 행 잠금으로 한 줄로 서므로 기록 ID가 커밋 순서대로 커진다
2. 커밋이 끝나면 Redis 랭킹을 고친다

두 단계 사이에는 틈이 있다. 1번은 줄을 서지만 2번은 줄을 서지 않는다. 기록 101과 102가 차례로 커밋돼도, 102를 처리한 요청이 Redis에 먼저 도착할 수 있다.

```mermaid
sequenceDiagram
    participant A as 제출 A (기록 101)
    participant B as 제출 B (기록 102)
    participant PG as PostgreSQL
    participant R as Redis (반영한 마지막 기록 100)

    A->>PG: 커밋 → 101
    B->>PG: 커밋 → 102
    B->>R: "이전이 101이면 102를 더해라"
    R-->>B: 지금은 100이다. 버린다
    A->>R: "이전이 100이면 101을 더해라"
    R-->>A: 반영. 이제 101
    Note over R: DB는 102까지, Redis는 101에 멈춘다
```

Redis는 "반영한 마지막 기록 ID"(`!revision`)를 같이 적어 두고, **바로 앞 기록까지 반영했을 때만** 새 기록을 더한다. 중간 기록을 건너뛰면 그 플레이어의 최고점이 틀릴 수 있기 때문이다. 그래서 102는 버려진다.

문제는 그다음이다. 103의 갱신은 "이전이 102면"이라고 묻는데 Redis는 101이다. 또 버려진다. **한 번 순서가 어긋나면 그 뒤 갱신이 모두 버려진다.** 1,000명 부하에서 제출 10,000건 중 8,336건의 Redis 갱신이 이렇게 버려졌다.

## 예전 방식: 어긋나면 전부 다시 채운다

조회는 DB에서 마지막 기록 ID를 읽고 Redis의 `!revision`과 비교했다. 같지 않으면 그 게임의 플레이어별 최고점 **전체**를 DB에서 읽어 Redis를 새로 채웠다(재구성). 두 가지가 문제였다.

- **Redis가 앞서도 다시 채웠다.** 조회가 DB를 읽은 뒤 Redis를 읽기 전에 새 기록이 반영되면 Redis가 더 최신이다. 그래도 "같지 않다"로 보고 재구성했다. 1,394번이 이 경우였다
- **동시에 여러 조회가 같은 게임을 다시 채웠다.** 1,000명 부하에서 재구성이 3,611번 일어났다. 한 번마다 플레이어 1,000명의 최고점을 읽어 제출과 같은 DB 연결 풀을 썼다

## 지금 방식

```mermaid
flowchart TD
    Q[조회] --> V[DB의 마지막 기록 ID 읽기 = N]
    V --> RR{Redis가 반영한 마지막 기록 ID}
    RR -->|N 이상| H[Redis로 답한다]
    RR -->|N보다 작다| F{이 서버에서 같은 게임을<br/>이미 따라잡는 중?}
    F -->|예| W[그 결과를 같이 기다린다]
    F -->|아니오| C[Redis 기록 ID 뒤의 기록만<br/>DB에서 읽어 더한다]
    C --> RR
    W --> RR
    RR -->|키가 없거나 깨짐| L{SET NX PX 잠금}
    L -->|얻음| B[전체 재구성 후 잠금 해제]
    L -->|다른 서버가 쥠| D[이번에는 DB로 계산해 답한다]
    B --> RR
```

1. **앞서 있으면 그대로 쓴다.** 조회가 본 기록까지 Redis가 반영했으면 그 뒤 기록이 더 있어도 맞는 답이다
2. **뒤처졌으면 따라잡는다.** Redis가 101에 있고 DB가 105면 기록 102~105만 `(game_id, id)` 인덱스로 읽어 더한다. 전체가 아니라 빠진 몇 건이다
3. **같은 서버의 조회는 하나만 따라잡는다.** 진행 중인 작업(Promise)을 게임별로 기억해 두고 나머지 조회는 그 결과를 기다린다. 부하 중 뒤처진 Redis를 본 조회 7,344번이 따라잡기 30번으로 해결됐다
4. **키가 아예 없으면 전체 재구성을 하되, 서버 여러 대 중 한 곳만 한다.** Redis의 짧은 잠금으로 정한다. 잠금을 못 얻은 서버는 그동안 DB로 계산해 답한다

따라잡기는 기록 ID가 커밋 순서대로 커지기 때문에 맞다. DB가 105까지 커밋했다면 그 게임의 102~104도 모두 커밋돼 있다. 같은 스냅샷에서 "마지막 기록 ID"와 "그 앞 기록들"을 함께 읽으므로 사이에 빠지는 기록이 없다.

## 직접 입력해 보기: 짧은 잠금 (SET NX PX)

로컬에서 `npm run db:up` 뒤 `docker compose exec redis redis-cli`로 접속한다. 실습 키만 쓴다. 터미널 두 개를 열어 서버 두 대처럼 해 보면 더 잘 보인다.

```text
SET gcs:learning:{race}:rebuild server-a NX PX 5000
SET gcs:learning:{race}:rebuild server-b NX PX 5000
GET gcs:learning:{race}:rebuild
PTTL gcs:learning:{race}:rebuild
```

- 첫 `SET`은 `OK`다. `NX`는 "키가 없을 때만", `PX 5000`은 "5,000ms 뒤 저절로 지워라"다. server-a가 잠금을 얻었다
- 두 번째 `SET`은 `(nil)`이다. 이미 키가 있어 server-b는 잠금을 못 얻는다
- `GET`은 `"server-a"`, `PTTL`은 남은 ms(예: `3712`)다. 5초 안에 다시 해 보고, 5초 뒤에도 해 보자. 시간이 지나면 `GET`이 `(nil)`이 되고 누구든 다시 얻을 수 있다

만료 시간을 붙이는 이유는 잠금을 쥔 서버가 재구성 도중 죽어도 잠금이 영원히 남지 않게 하려는 것이다. 풀 때는 **내가 건 잠금인지 확인하고** 지운다. 그냥 `DEL`하면 내 잠금이 이미 만료되고 다른 서버가 새로 건 잠금을 지울 수 있다. 확인과 삭제를 한 번에 하려고 Lua를 쓴다.

```text
SET gcs:learning:{race}:rebuild server-a NX PX 5000
EVAL "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('UNLINK', KEYS[1]) end return 0" 1 gcs:learning:{race}:rebuild server-b
EVAL "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('UNLINK', KEYS[1]) end return 0" 1 gcs:learning:{race}:rebuild server-a
```

server-b의 해제는 `0`(지우지 않음), server-a의 해제는 `1`(지움)이다. 서버 코드는 `server-a` 대신 무작위 토큰을 쓴다.

이 잠금은 **일을 한 번만 하게 하는 장치**이지 정합성 장치가 아니다. 잠금이 풀린 뒤 두 서버가 동시에 재구성해도 Redis 쪽 Lua가 "이미 더 최신이면 덮지 않는다"를 확인하므로 순위는 틀리지 않는다. 비용만 두 번 든다.

## 직접 입력해 보기: 따라잡기

Redis에 기록 1·2까지 반영된 랭킹을 만들고, 3·4를 놓친 상황을 흉내 낸다. 점수가 낮을수록 앞서는 레이스 게임이다. 멤버는 19자리 기록 ID, Hash에는 플레이어 → 최고 기록과 `!revision`을 둔다.

```text
DEL gcs:learning:{race}:order gcs:learning:{race}:players
ZADD gcs:learning:{race}:order 80 0000000000000000001 75 0000000000000000002
HSET gcs:learning:{race}:players runner 0000000000000000001 walker 0000000000000000002 !revision 0000000000000000002
HGET gcs:learning:{race}:players !revision
```

`!revision`은 `"0000000000000000002"`다. 이제 DB에는 기록 3(runner, 70)과 4(walker, 90)가 더 있다고 하자. DB에서 "기록 ID가 2보다 크고 4 이하"인 것만 읽어 온 뒤 Redis에 더한다.

```text
ZREM gcs:learning:{race}:order 0000000000000000001
ZADD gcs:learning:{race}:order 70 0000000000000000003
HSET gcs:learning:{race}:players runner 0000000000000000003
HSET gcs:learning:{race}:players !revision 0000000000000000004
ZRANGE gcs:learning:{race}:order 0 -1 WITHSCORES
```

- runner는 70이 80보다 좋아 최고 기록을 3으로 바꾼다
- walker의 90은 기존 75보다 나빠 아무것도 바꾸지 않는다. 그래도 기록 4까지 **봤으므로** `!revision`은 4로 올린다
- `ZRANGE`는 기록 3(70), 기록 2(75) 순서다

서버는 이 과정을 Lua 스크립트 하나로 한다. 스크립트가 도는 동안 다른 명령이 끼어들지 않으므로, "지금 `!revision`이 따라잡기를 시작한 위치 이상인가"를 확인하고 그 뒤 기록만 더하는 일이 한 번에 끝난다. 확인에 실패하면(그사이 키가 지워졌다면) 아무것도 바꾸지 않고 전체 재구성으로 넘어간다.

```text
DEL gcs:learning:{race}:order gcs:learning:{race}:players gcs:learning:{race}:rebuild
```

마지막 줄로 실습 키를 지운다.

## 남은 것

- 제출이 많은 동안 Redis 갱신은 대부분 버려지고 조회의 따라잡기가 채운다. 맞지만 버려지는 갱신만큼 Redis 명령을 헛쓴다
- DB를 백업에서 되돌리면 Redis가 DB보다 "앞선" 상태가 된다. 이때는 Redis 랭킹 키를 지우고 다시 채워야 한다([결정 기록 011](../decisions/011-재구성-공유와-제출-대기열.md))
