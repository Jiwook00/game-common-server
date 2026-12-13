# Redis로 캐시 맛보기

게임 서버는 점수 제출과 랭킹 조회마다 `X-Game-Key`가 어느 게임의 키인지 확인한다. 지금은 요청마다 PostgreSQL에서 `games` 행을 읽는다. 키는 거의 바뀌지 않는데 매번 같은 답을 DB에 묻는 셈이다. 캐시는 이렇게 자주 읽고 드물게 바뀌는 답을 가까운 곳에 잠깐 적어 두고 다시 쓰는 것이다.

캐시는 원본이 아니다. 원본은 PostgreSQL이고, 캐시는 지워져도 원본에서 다시 채울 수 있는 사본이다. 그래서 캐시에서 가장 중요한 질문은 "얼마나 빠른가"보다 "원본이 바뀌었을 때 사본이 언제 틀리게 되는가"다.

## 세 가지 말

- **캐시 적중(hit)과 실패(miss)**: 캐시에 답이 있으면 적중, 없으면 실패다. 실패하면 원본(DB)에서 읽고 캐시에 적어 둔다. 다음 요청부터 적중한다
- **만료 시간(TTL)**: 캐시에 적을 때 "몇 초 뒤에 저절로 지워라"를 같이 정한다. 원본이 바뀐 것을 놓쳐도 사본이 틀린 채로 남는 시간이 TTL로 묶인다
- **무효화(invalidation)**: 원본을 바꾼 쪽이 캐시도 직접 지우거나 고친다. TTL을 기다리지 않고 바로 반영된다

## 직접 입력해 보기

로컬에서 `npm run db:up`을 실행한 뒤 `docker compose exec redis redis-cli`로 접속한다. 아래는 앱과 분리한 실습 키만 쓴다. 한 줄씩 입력한다.

```text
SET gcs:learning:key:abc pizza EX 30
GET gcs:learning:key:abc
TTL gcs:learning:key:abc
```

- `SET 키 값 EX 30`은 값을 적고 30초 뒤 지워지게 한다. 응답은 `OK`다
- `GET`은 `"pizza"`를 돌려준다. 캐시 적중이다
- `TTL`은 남은 초를 돌려준다(예: `27`). 30초가 지난 뒤 다시 `GET`하면 `(nil)`, `TTL`은 `-2`(키 없음)다. 만료가 없는 키는 `-1`이다

```text
SET gcs:learning:key:abc pizza EX 30
DEL gcs:learning:key:abc
GET gcs:learning:key:abc
```

`DEL`은 지운 키 수 `1`을 돌려주고, 이어지는 `GET`은 `(nil)`이다. 키를 폐기한 관리자 요청이 하는 일이 이것이다. TTL을 기다리지 않고 바로 캐시 실패로 만든다.

```text
SET gcs:learning:key:abc pizza EX 30 NX
SET gcs:learning:key:abc race EX 30 NX
GET gcs:learning:key:abc
SET gcs:learning:key:abc - EX 30
SET gcs:learning:key:abc pizza EX 30 NX
GET gcs:learning:key:abc
DEL gcs:learning:key:abc
```

- `NX`는 "키가 없을 때만 적어라"다. 첫 줄은 `OK`, 둘째 줄은 이미 있어서 `(nil)`이고 값은 그대로 `"pizza"`다
- 넷째 줄은 `NX` 없이 값을 `-`로 덮어쓴다. 이어지는 `NX` 쓰기는 실패하고 값은 `"-"`로 남는다. 이 서버는 처음에 이 "캐시 금지 표시"로 폐기를 반영했고, 지금은 세대로 바꿨다(아래 "지우기만으로는 모자랄 때")

## 왜 서버 메모리가 아니라 Redis인가

서버 프로세스 안의 `Map`에 적어 두면 네트워크도 거치지 않아 더 빠르다. 그런데 서버가 두 대가 되면 문제가 생긴다.

| 질문                | 서버 메모리 캐시                                                    | Redis 캐시                                      |
| ------------------- | ------------------------------------------------------------------- | ----------------------------------------------- |
| 서버가 여러 대일 때 | 서버마다 사본이 따로 있다. 같은 키를 서버 수만큼 DB에서 읽는다      | 모든 서버가 같은 사본 하나를 본다               |
| 키를 폐기하면       | 폐기 요청을 받은 서버만 지운다. 다른 서버는 TTL 동안 옛 키를 믿는다 | 한 번 지우면 모든 서버에 바로 반영된다          |
| 서버를 재시작하면   | 사본이 사라진다(다시 채우면 되니 문제는 아니다)                     | 남아 있다                                       |
| 속도                | 가장 빠르다                                                         | 네트워크 왕복 한 번. 그래도 DB 조회보다 가볍다  |
| 캐시가 죽으면       | 서버와 같이 죽는다                                                  | Redis만 죽을 수 있다. 그때는 DB로 확인해야 한다 |

지금은 EC2 한 대지만, 키 폐기는 보안 동작이라 "한 번 지우면 모두에게 바로"가 중요하다. 서버 메모리 캐시로 이 성질을 얻으려면 서버끼리 폐기를 알리는 장치가 따로 필요하다. Redis는 이 서버가 이미 랭킹에 쓰고 있어 새로 들일 것도 없다.

## 흐름

```mermaid
sequenceDiagram
    participant G as 게임
    participant S as 서버
    participant R as Redis
    participant P as PostgreSQL
    participant A as 관리자

    Note over G,P: 캐시 없음(처음 요청)
    G->>S: X-Game-Key
    S->>R: MGET 세대 키해시
    R-->>S: 세대 e1, (nil)
    S->>P: SELECT games WHERE key_hash
    P-->>S: 게임 설정
    S->>R: SET 키해시 {e1, 게임설정} EX 60
    S-->>G: 처리

    Note over G,P: 캐시 있음(다음 요청)
    G->>S: X-Game-Key
    S->>R: MGET 세대 키해시
    R-->>S: 세대 e1, {e1, 게임설정}
    S-->>G: 처리(세대가 같다. DB는 묻지 않는다)

    Note over G,P: 폐기
    A->>S: DELETE /admin/games/:id/key
    S->>P: key_hash = null (커밋)
    S->>R: SET 세대 e2
    G->>S: 옛 X-Game-Key
    S->>R: MGET 세대 옛키해시
    R-->>S: 세대 e2, {e1, 게임설정}(세대가 달라 무효)
    S->>P: SELECT games WHERE key_hash
    P-->>S: 없음
    S-->>G: 401
```

## 캐시를 못 믿을 때의 위험

캐시가 틀리면 "원본에는 없는 사실"로 요청을 처리하게 된다. 게임 키 캐시에서는 그 결과가 보안 문제다.

- **폐기한 키가 계속 통한다**: 유출된 키를 폐기했는데 캐시에 남아 있으면 TTL 동안 그 키로 점수를 올릴 수 있다. 그래서 폐기는 TTL을 기다리지 않고 캐시를 바로 고친다
- **바뀐 설정이 늦게 반영된다**: 허용 출처를 바꿨는데 캐시가 옛 목록을 들고 있으면 새 출처가 403을 받는다. 설정을 바꾸는 쪽도 캐시를 고쳐야 한다
- **캐시가 죽었다고 서비스가 죽는다**: 캐시는 빠르게 하려고 둔 것이다. Redis에 닿지 않으면 DB로 확인하고 계속 동작해야 한다
- **없는 것까지 캐시하면 메모리가 찬다**: 틀린 키를 "없음"으로 캐시하면 무작위 키를 퍼붓는 요청이 그 수만큼 Redis 메모리를 채운다

### 지우기만으로는 모자랄 때

`DEL`만 하면 아주 짧은 틈이 남는다. 요청 A가 폐기 직전에 DB에서 키를 읽고(아직 유효), 관리자가 폐기하고 캐시를 지운 다음, A가 늦게 "유효하다"를 캐시에 적으면 폐기한 키가 TTL 동안 다시 살아난다.

```mermaid
sequenceDiagram
    participant A as 요청 A
    participant M as 관리자
    participant R as Redis
    participant P as PostgreSQL
    A->>P: 키 확인(아직 유효)
    M->>P: 폐기 커밋
    M->>R: DEL 키 해시
    A->>R: SET 키 해시 게임설정(늦게 도착)
    Note over R: 폐기한 키가 캐시에 다시 산다
```

그래서 이 서버는 캐시에 "세대"를 둔다. 세대는 Redis 키 하나(`gcs:game-key-epoch`)에 든 임의 값이다. 캐시를 채우는 요청은 DB를 읽기 **전에** 본 세대를 항목에 함께 적고, 읽을 때는 항목의 세대가 지금 세대와 같을 때만 믿는다. 폐기·설정 변경은 세대를 새 값으로 바꾼다. 위 그림의 A는 폐기 전 세대를 적으므로 늦게 도착해도 무효다.

세대를 바꾸는 쓰기 자체가 실패하면(Redis 일시 장애) 이 서버는 세대를 다시 바꿀 때까지 캐시를 믿지 않고 DB로 확인한다. Redis와 연결이 끊겼다가 붙어도 같다. 끊긴 사이 Redis가 어떤 상태로 돌아왔는지 모르기 때문이다. 자세한 선택과 이유는 [결정 기록 008](../decisions/008-게임-키-캐시.md)에 있다.
