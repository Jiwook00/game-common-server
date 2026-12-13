# Redis Sorted Set으로 랭킹 맛보기

Redis는 데이터를 주로 메모리에 두고 명령으로 읽고 쓰는 서버다. PostgreSQL 랭킹은 조회할 때마다 제출 기록에서 플레이어별 최고점을 골라 정렬한다. Redis Sorted Set은 최고점과 정렬 순서를 갱신할 때 유지하므로 조회할 때는 맨 앞 몇 개나 특정 플레이어의 위치를 바로 꺼낼 수 있다.

Sorted Set에는 중복 없는 멤버와 멤버마다 붙는 숫자 점수가 있다. 점수가 같으면 멤버 문자열의 바이트 순서로 정렬한다. 멤버가 N명이고 M개를 꺼낸다면 추가·갱신과 한 명의 순위 조회는 대략 O(log N), 범위 조회는 O(log N + M)이다. [Redis ZADD 문서](https://redis.io/docs/latest/commands/zadd/) · [ZRANGE 문서](https://redis.io/docs/latest/commands/zrange/) · [ZRANK 문서](https://redis.io/docs/latest/commands/zrank/)

## 직접 입력해 보기

로컬에서 `npm run db:up`을 실행한 뒤 `docker compose exec redis redis-cli`로 접속한다. 아래 명령은 앱과 분리한 실습 키만 사용한다. 각 줄을 순서대로 입력한다.

```text
DEL gcs:learning:{pizza}:order
ZADD gcs:learning:{pizza}:order 100 barista 120 baker
ZADD gcs:learning:{pizza}:order GT 90 barista
ZADD gcs:learning:{pizza}:order GT 130 barista
ZREVRANGE gcs:learning:{pizza}:order 0 1 WITHSCORES
ZREVRANK gcs:learning:{pizza}:order barista
ZSCORE gcs:learning:{pizza}:order baker
ZCARD gcs:learning:{pizza}:order
DEL gcs:learning:{pizza}:order
```

- 처음 `ZADD`는 두 멤버를 추가해 `2`를 반환한다. `GT`는 기존 점수보다 클 때만 바꾸므로 barista는 90을 무시하고 130을 저장한다. 두 갱신 모두 새 멤버가 없어 반환값은 `0`이다.
- `ZREVRANGE`는 높은 점수부터 barista, 130, baker, 120을 반환한다. 범위 끝은 포함되므로 `0 1`은 두 명이다.
- `ZREVRANK`의 결과는 `0`이다. Redis의 위치는 0부터 시작해서 API 순위에는 1을 더한다. `ZSCORE`는 baker의 점수 120, `ZCARD`는 멤버 수 2를 반환한다. 마지막 `DEL`은 실습 키 하나를 지운다.

```text
DEL gcs:learning:{race}:order
ZADD gcs:learning:{race}:order 80 runner
ZADD gcs:learning:{race}:order LT 70 runner
ZRANGE gcs:learning:{race}:order 0 0 WITHSCORES
ZRANK gcs:learning:{race}:order runner
DEL gcs:learning:{race}:order
```

`LT`는 기존 점수보다 작을 때만 바꾼다. `ZRANGE`와 `ZRANK`는 낮은 점수부터 읽으므로 runner의 점수 70과 위치 0을 얻는다. `GT`와 `LT` 모두 새 멤버는 추가할 수 있다.

## 동점이면 먼저 기록한 쪽이 앞선다

멤버를 플레이어 ID로 두면 동점 순서도 ID 철자대로 정해진다. 점수에 시간을 섞어 숫자 하나로 만드는 방법은 Redis의 점수가 배정밀도 실수라 큰 정수나 작은 차이를 잃을 수 있다.

여기서는 높은 점수가 좋은 게임의 점수에 마이너스를 붙여 모든 게임을 작은 값부터 읽는다. 멤버에는 PostgreSQL 기록 ID를 앞에 0을 채운 고정 길이 문자열로 넣는다. 같은 점수에서 `0000000000000000042`가 `0000000000000000043`보다 먼저 온다. 플레이어별로 최고 기록 하나만 남겨 같은 점수에도 순위가 겹치지 않는다.

PostgreSQL이 원본이다. Redis 키를 잃으면 원본 기록에서 플레이어별 최고점을 골라 랭킹을 다시 채울 수 있다.
