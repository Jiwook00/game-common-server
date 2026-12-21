# EC2에 처음 배포하기

AWS 계정과 Cloudflare의 `dwook.co` DNS 편집 권한이 필요하다. EC2와 DNS는 아래 순서로 준비한다.

## 1. 서울에 인스턴스 만들기

EC2 콘솔에서 **아시아 태평양(서울), `ap-northeast-2`**를 선택하고 **인스턴스 시작**을 누른다.

- AMI는 Ubuntu Server 24.04 LTS **64비트 Arm**, 인스턴스는 온디맨드 `t4g.small`(2 vCPU, 2 GiB RAM)로 고른다. 시작 설정의 **크레딧 사양**은 **Standard**로 둔다.
- 루트 볼륨은 암호화한 `gp3` 20 GiB로 설정하고 **종료 시 삭제**를 켠다.
- 인터넷 게이트웨이로 연결된 퍼블릭 서브넷을 선택하고 **퍼블릭 IP 자동 할당**을 켠다. 재시작 때 주소가 바뀔 수 있으므로, 시작 후 콘솔에서 현재 퍼블릭 IPv4를 확인한다.
- SSH 키 페어를 만들거나 사용할 수 있는 키 페어를 선택한다. 새로 만든 키 파일은 다운로드한 컴퓨터에 보관한다.

인바운드 보안 그룹 규칙은 다음 세 개를 둔다. 기본 아웃바운드 규칙은 Docker 이미지 다운로드와 인증서 발급에 사용한다.

| 프로토콜 | 포트 | 소스                        | 용도                                   |
| -------- | ---- | --------------------------- | -------------------------------------- |
| TCP      | 80   | 모든 IPv4                   | Caddy의 인증서 검증과 HTTPS 리다이렉트 |
| TCP      | 443  | 모든 IPv4                   | HTTPS API                              |
| TCP      | 22   | 내 IP (`<내-공인-IPv4>/32`) | SSH 관리                               |

월 예상 비용은 **약 21 USD**다(2026-12-13 서울 공개 요금, 730시간). Linux `t4g.small`은 시간당 $0.0208로 $15.18, `gp3` 20 GiB는 GiB당 월 $0.0912로 $1.82, 퍼블릭 IPv4는 시간당 $0.005로 $3.65다. 세금, 인터넷 전송량, 별도 스냅샷 비용은 사용량에 따라 추가될 수 있다. [서울 EC2 요금표](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/ap-northeast-2/index.csv) · [퍼블릭 IPv4 요금](https://aws.amazon.com/vpc/pricing/)

## 2. SSH로 접속해 Docker 설치하기

내 컴퓨터에서 자리표시를 내려받은 키 파일 경로와 EC2 콘솔의 퍼블릭 IPv4로 바꾼다.

```sh
chmod 400 '<키-파일-경로>'
ssh -i '<키-파일-경로>' ubuntu@'<EC2-퍼블릭-IPv4>'
```

아래부터는 SSH로 접속한 Ubuntu에서 실행한다. Docker 공식 APT 저장소에서 엔진과 Compose 플러그인을 설치한다. [Ubuntu 설치 안내](https://docs.docker.com/engine/install/ubuntu/)

```sh
sudo apt-get update
sudo apt-get install -y ca-certificates curl git openssl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
printf 'Types: deb\nURIs: https://download.docker.com/linux/ubuntu\nSuites: %s\nComponents: stable\nArchitectures: %s\nSigned-By: /etc/apt/keyrings/docker.asc\n' \
  "$VERSION_CODENAME" "$(dpkg --print-architecture)" | sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker compose version
```

## 3. 저장소를 받고 .env 만들기

```sh
git clone https://github.com/Jiwook00/game-common-server.git
cd game-common-server
```

다음 명령은 현재 디렉터리에 권한이 `600`인 `.env`를 만든다. 비밀번호, 관리자 토큰, 판 시작 토큰 서명 비밀키([결정 015](decisions/015-판-시작-토큰.md))에는 각각 새로 생성한 32바이트 난수를 16진수로 넣는다. 기존 `.env`가 있으면 파일 생성을 거절한다.

```sh
(set -euC; umask 077; db_password=$(openssl rand -hex 32); admin_token=$(openssl rand -hex 32); session_secret=$(openssl rand -hex 32); printf 'DEPLOY_DOMAIN=game-server.dwook.co\nPOSTGRES_PASSWORD=%s\nADMIN_TOKEN=%s\nSESSION_TOKEN_SECRET=%s\n' "$db_password" "$admin_token" "$session_secret" > .env)
```

이미 `.env`가 있는 서버(판 시작 토큰 도입 전에 만든 서버)는 다음 순서로 `SESSION_TOKEN_SECRET`을 더한다. `.env`는 셸이 아니라 Compose가 읽으므로 `$(…)`를 줄에 적으면 명령이 실행되지 않고 글자 그대로 들어가 서버가 뜨지 않는다. 셸에서 값을 만든 뒤 넣는다. 값은 출력하지 않는다.

1. 아직 없을 때만 추가한다. 있는 줄은 덮어쓰지 않는다(바꾸면 이미 나간 토큰이 모두 무효가 된다).

   ```sh
   (set -eu; if grep -q '^SESSION_TOKEN_SECRET=.' .env; then echo "이미 있다. 그대로 둔다"; else (umask 077; printf 'SESSION_TOKEN_SECRET=%s\n' "$(openssl rand -hex 32)" >> .env); fi)
   ```

2. 5단계의 `up --build -d --wait`로 서버를 다시 만들고, `/health`가 200인지 확인한다.
3. 켠 게임이 있으면 그다음에 켠다. 이미 등록한 `reaction`은 `PATCH /admin/games/reaction/session`에 `{"sessionMinMs":3000}`을 보낸다([게임 등록](game-registration.md#판-시작-토큰-켜기)). 비밀키 없이 켜면 그 게임의 시작·제출이 503이므로 서버가 뜬 것을 확인한 뒤에 켠다.

값이 없어도 서버는 뜨지만 판 시작 토큰을 켠 게임의 시작·제출은 503이다. 끈 게임은 영향이 없다.

PostgreSQL은 새 볼륨을 초기화할 때 이 비밀번호를 적용한다. 운영 중 비밀번호를 바꾸려면 PostgreSQL 역할의 비밀번호와 `.env`를 같이 갱신해야 한다. 평소 재배포에는 기존 `.env`를 그대로 쓴다. 구성을 확인할 때는 값이 출력되지 않는 `config --quiet`를 사용한다.

```sh
sudo docker compose -p gcs-prod -f compose.prod.yaml config --quiet
```

## 4. Cloudflare에 DNS 레코드 만들기

Cloudflare의 `dwook.co` 영역에서 **DNS → Records → Add record**를 연다. `A` 레코드의 이름은 `game-server`, 값은 `<EC2-퍼블릭-IPv4>`, 프록시 상태는 **DNS only**(회색 구름), TTL은 **Auto**로 저장한다. ARM 인스턴스에 퍼블릭 IPv4만 구성했으므로 이 이름에는 `AAAA` 레코드를 추가하지 않는다. 이 레코드로 접속하는 클라이언트는 EC2에 직접 연결되고, HTTPS 인증서는 Caddy가 발급하고 갱신한다. [Cloudflare 프록시 상태](https://developers.cloudflare.com/dns/proxy-status/) · [Caddy 자동 HTTPS](https://caddyserver.com/docs/automatic-https)

내 컴퓨터에서 `dig +short A game-server.dwook.co`를 실행해 현재 EC2 퍼블릭 IPv4가 나오는지 확인한다.

## 5. 서버 띄우고 외부에서 확인하기

EC2의 저장소 디렉터리에서 실행한다.

```sh
sudo docker compose -p gcs-prod -f compose.prod.yaml up --build -d --wait
sudo docker compose -p gcs-prod -f compose.prod.yaml ps
```

PostgreSQL·Redis가 준비되면 서버 컨테이너가 시작된다. 컨테이너는 마이그레이션을 한 번 실행하고 성공하면 앱을 시작한다. 이미 적용된 마이그레이션은 건너뛴다. 서버가 정상 응답하면 Caddy가 시작된다. `--wait`는 컨테이너 상태를 확인하며, 공개 인증서 발급은 아래 HTTPS 요청으로 확인한다.

EC2 밖에 있는 컴퓨터에서 다음 명령을 실행한다. HTTPS는 200과 `status: "ok"`를 반환해야 한다. 3000·5432·6379에는 연결이 실패하거나 시간 초과가 나야 한다.

```sh
curl -fsS -w '\nHTTP %{http_code}\n' https://game-server.dwook.co/health
nc -vz -w 3 game-server.dwook.co 3000
nc -vz -w 3 game-server.dwook.co 5432
nc -vz -w 3 game-server.dwook.co 6379
```

HTTPS가 실패하면 먼저 DNS 응답과 보안 그룹의 80·443을 확인한 뒤, EC2에서 `sudo docker compose -p gcs-prod -f compose.prod.yaml logs --tail=100 caddy server`를 실행해 인증서와 서버 상태를 확인한다.

### 실제 접속 IP 확인

배포 후 외부 네트워크에서 등록한 테스트 게임에 HTTPS로 점수를 제출한다. 6단계에서 게임을 먼저 등록한 뒤 확인해도 된다. EC2에서 해당 게임의 카운터가 만료되기 전에 아래 명령을 실행한다. `<테스트-게임-ID>`를 제출에 사용한 게임 ID로 바꾼다.

```sh
sudo docker compose -p gcs-prod -f compose.prod.yaml exec -T redis \
  redis-cli --scan --pattern 'gcs:rate-limit:scores:<테스트-게임-ID>:*'
```

키 끝의 IP를 외부 요청을 보낸 네트워크의 공인 출구 IP와 비교한다. 가능하면 서로 다른 두 외부 네트워크에서 확인한다. Docker가 IPv6나 userland-proxy 경로에서 게이트웨이 주소를 전달하면 Caddy도 그 주소를 보게 되고, 사용자들이 같은 한도를 쓴다. 게이트웨이 주소가 나오면 Docker의 포트 게시 경로를 확인한다.

## 6. 첫 화면과 반응 속도 게임 열기

`/`(첫 화면)와 `/play/`(반응 속도 게임)는 Caddy가 저장소의 `web/`과 `examples/sample-game/`을 읽기 전용으로 붙여 내보낸다. 5단계로 서버를 띄웠다면 두 주소는 이미 열려 있다. 남은 것은 반응 속도 게임을 등록해 `/play/`의 설정 파일을 만들고, 첫 화면에 보일 두 게임의 공개를 켜는 일이다([결정 013](decisions/013-첫-화면과-공개-랭킹.md)). EC2의 저장소 디렉터리에서 실행한다.

반응 속도 게임을 등록하고, 응답의 게임 키로 `examples/sample-game/config.js`를 만든다. 키는 화면에 출력하지 않는다. 이 파일은 브라우저가 받아 가는 설정이라 커밋하지 않고(`.gitignore`) 서버에만 둔다. 같은 출처에서 점수를 보내므로 허용 출처에 데모 주소를 넣는다. 등록하기 전에 `config.js`가 이미 있는지 먼저 보고, 있으면 등록하지 않고 멈춘다. 파일은 임시 파일에 쓴 뒤 옮겨, 중간에 실패해도 반쯤 쓴 `config.js`가 남지 않는다.

```sh
(set -eu; config=examples/sample-game/config.js
if [ -e "$config" ]; then echo "$config 가 이미 있다. 아래 복구 명령을 쓴다" >&2; exit 1; fi
admin_token=$(sed -n 's/^ADMIN_TOKEN=//p' .env)
response=$(curl -fsS -X POST https://game-server.dwook.co/admin/games \
  -H "Authorization: Bearer $admin_token" -H 'Content-Type: application/json' \
  -d '{"id":"reaction","name":"반응 속도 게임","scoreOrder":"asc","maxScore":10000,"allowedOrigins":["https://game-server.dwook.co"],"sessionMinMs":3000}')
game_key=$(printf '%s' "$response" | python3 -c 'import json, sys; print(json.load(sys.stdin)["gameKey"])')
printf 'export default {\n  baseUrl: "https://game-server.dwook.co",\n  gameKey: "%s",\n};\n' "$game_key" > "$config.tmp"
mv "$config.tmp" "$config")
```

**복구.** 등록은 됐는데 `config.js`를 만들지 못했거나(같은 명령을 다시 돌리면 409), 키를 잃었거나, 파일이 이미 있어 멈췄다면 키를 재발급해 `config.js`를 새로 만든다. 이전 키는 바로 401이 된다.

```sh
(set -eu; config=examples/sample-game/config.js
admin_token=$(sed -n 's/^ADMIN_TOKEN=//p' .env)
response=$(curl -fsS -X POST https://game-server.dwook.co/admin/games/reaction/key \
  -H "Authorization: Bearer $admin_token")
game_key=$(printf '%s' "$response" | python3 -c 'import json, sys; print(json.load(sys.stdin)["gameKey"])')
printf 'export default {\n  baseUrl: "https://game-server.dwook.co",\n  gameKey: "%s",\n};\n' "$game_key" > "$config.tmp"
mv "$config.tmp" "$config")
```

첫 화면에 보일 두 게임의 공개를 켠다. 반응 속도 게임은 이 페이지에서 직접 하는 게임이라 닉네임을 그대로(`full`), 피자 게임은 유저가 이 페이지에 이름이 나오는 데 동의한 적이 없으므로 앞 2글자만(`masked`, 2자 이하 이름은 더 가린다) 보여 준다. 피자 게임의 `playerId`는 UUID이고 화면에 보이는 이름은 기록의 `metadata.nickname`이므로 `nameKey`를 `nickname`으로 둔다. 닉네임이 없는 기록은 "이름 없음"으로 보인다. 반응 속도 게임은 `playerId`가 곧 이름이라 `nameKey`를 두지 않는다. 끄려면 같은 주소에 `DELETE`를 보낸다.

```sh
(set -eu; admin_token=$(sed -n 's/^ADMIN_TOKEN=//p' .env)
put() {
  curl -fsS -X PUT "https://game-server.dwook.co/admin/games/$1/public-rankings" \
    -H "Authorization: Bearer $admin_token" -H 'Content-Type: application/json' -d "$2"; echo
}
put reaction '{"playerIds":"full"}'
put bogle-4th-pizza '{"playerIds":"masked","nameKey":"nickname"}')
```

내 컴퓨터에서 확인한다. 첫 화면과 `/play/`는 200이고, 공개 경로는 두 게임 모두 200과 `Cache-Control: no-cache`다. `/play/config.example.js`는 404다. 브라우저로 `/play/`에서 한 판 하면 12초 안에 첫 화면의 반응 속도 게임 랭킹에 그 줄이 칠해져 나타난다.

```sh
curl -fsS -o /dev/null -w '%{http_code} /\n' https://game-server.dwook.co/
curl -fsS -o /dev/null -w '%{http_code} /play/\n' https://game-server.dwook.co/play/
curl -fsS -D - -o /dev/null https://game-server.dwook.co/public/games/reaction/rankings | grep -i '^cache-control'
curl -sS -o /dev/null -w '%{http_code} /play/config.example.js\n' https://game-server.dwook.co/play/config.example.js
curl -fsS https://game-server.dwook.co/public/games/bogle-4th-pizza/rankings
```

## 7. 중지하거나 비용 정리하기

- **앱만 중지**하려면 `sudo docker compose -p gcs-prod -f compose.prod.yaml down`을 실행한다. 데이터와 인증서 볼륨은 남고, EC2 비용도 계속 청구된다. 같은 디렉터리에서 5단계의 명령으로 앱을 다시 띄울 수 있다.
- **잠시 쉬려면** EC2 콘솔에서 **인스턴스 상태 → 인스턴스 중지**를 누른다. 중지 중에는 컴퓨팅 요금이 멈추고 EBS 요금은 계속 발생한다. 다시 시작하면 퍼블릭 IPv4를 확인해 바뀐 경우 Cloudflare의 A 레코드를 갱신한다. [EC2 중지와 시작](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/Stop_Start.html)
- **완전히 내리려면** 보존할 데이터가 있을 때 먼저 백업하고, **인스턴스 상태 → 인스턴스 종료**를 누른다. 콘솔에서 남은 EBS 볼륨·스냅샷과 별도로 할당한 퍼블릭 주소가 있는지 확인해 필요 없는 항목을 삭제하거나 해제한다. Cloudflare에서도 A 레코드를 삭제한다.
