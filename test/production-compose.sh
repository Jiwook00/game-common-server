#!/bin/sh
set -eu

compose() {
  docker compose -f compose.prod.yaml "$@"
}

for service in server postgres redis; do
  container=$(compose "$@" ps -q "$service")
  if [ "$(docker inspect --format '{{len .HostConfig.PortBindings}}' "$container")" != 0 ]; then
    echo "F2 실패: $service 포트가 호스트에 게시되어 있다" >&2
    exit 1
  fi
done

# 저장소의 마지막 마이그레이션까지 적용됐는지 본다(개수와 마지막 항목의 시각).
# 이력이 한 건만 있어도 /health의 SELECT 1은 성공하므로 /health만으로는 알 수 없다
expected=$(node -e '
  const { entries } = require("./src/db/migrations/meta/_journal.json");
  process.stdout.write(`${entries.length}|${entries.at(-1).when}`);
')
migrated=$(compose "$@" exec -T postgres psql -U gcs -d gcs -Atq \
  -c "SELECT count(*) || '|' || max(created_at) FROM drizzle.__drizzle_migrations;")
if [ "$migrated" != "$expected" ]; then
  echo "F4 실패: 마이그레이션 이력(개수|마지막) $migrated, 저장소 $expected" >&2
  exit 1
fi

root_ca=$(mktemp)
trap 'rm -f "$root_ca"' EXIT
compose "$@" exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > "$root_ca"

redirect=$(curl -q --fail --silent --show-error --max-time 5 -o /dev/null \
  -w '%{http_code} %{redirect_url}' http://localhost/health)
test "$redirect" = '308 https://localhost/health'

health=$(curl -q --fail --silent --show-error --max-time 5 \
  --cacert "$root_ca" https://localhost/health)
test "$health" = '{"status":"ok","checks":{"database":"up","redis":"up"}}'
echo "$health"
echo 'F2 통과: 서버·PostgreSQL·Redis의 호스트 포트 게시 없음'

# P6: 첫 화면과 /play/는 Caddy가 정적 파일로 내고, API 경로는 서버가 답한다
https_get() {
  curl -q --fail --silent --show-error --max-time 5 --cacert "$root_ca" "$@"
}
https_get https://localhost/ | grep -q '<title>game-common-server</title>'
https_get -I https://localhost/ | grep -qi '^content-security-policy:'
https_get https://localhost/assets/landing.js | grep -q '/public/games/'
https_get -o /dev/null https://localhost/assets/fonts/gcs-sans.woff2
https_get https://localhost/play/ | grep -q '<title>반응 속도 게임</title>'
for file in index.html style.css game.js gcs-client.js outbox.js; do
  https_get -o /dev/null "https://localhost/play/$file"
done
# 게임 실행에 필요 없는 파일은 내지 않는다
for file in config.example.js .gitignore config.js.bak README.md; do
  status=$(curl -q --silent --show-error --max-time 5 --cacert "$root_ca" -o /dev/null \
    -w '%{http_code}' "https://localhost/play/$file")
  if [ "$status" != 404 ]; then
    echo "P6 실패: /play/$file 이 $status 다(404여야 한다)" >&2
    exit 1
  fi
done
play=$(curl -q --silent --show-error --max-time 5 --cacert "$root_ca" -o /dev/null \
  -w '%{http_code} %{redirect_url}' https://localhost/play)
test "$play" = '308 https://localhost/play/'
public=$(curl -q --silent --show-error --max-time 5 --cacert "$root_ca" -o /dev/null \
  -w '%{http_code}' https://localhost/public/games/no-such-game/rankings)
test "$public" = '404'
echo 'P6 통과: /, /play/는 정적 파일(게임 실행 파일만), /health와 공개 랭킹은 서버'

# B12: 클라이언트가 제시한 주소를 바꿔도 Caddy 경유 요청은 같은 한도를 쓴다.
game_id="rate-limit-$(openssl rand -hex 8)"
key=$(compose "$@" exec -T server node -e '
  fetch("http://localhost:3000/admin/games", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + process.env.ADMIN_TOKEN,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ id: process.argv[1], name: "CI", scoreOrder: "desc", maxScore: 10 }),
  }).then(async (response) => {
    if (response.status !== 201) process.exit(1);
    process.stdout.write((await response.json()).gameKey);
  }).catch(() => process.exit(1));
' "$game_id")
submit_score() {
  curl -q --silent --show-error --max-time 5 --cacert "$root_ca" \
    -o /dev/null -w '%{http_code} %{header_json}' \
    -H "X-Game-Key: $key" -H "X-Forwarded-For: $2" \
    -H 'Content-Type: application/json' \
    --data "{\"playerId\":\"player\",\"score\":1,\"requestId\":\"$1\"}" \
    https://localhost/scores
}
limit=$(compose "$@" exec -T server printenv RATE_LIMIT_PER_MINUTE)
index=1
while [ "$index" -le "$limit" ]; do
  result=$(submit_score "$index" 192.0.2.1)
  test "${result%% *}" = 201
  index=$((index + 1))
done
result=$(submit_score "$index" 192.0.2.2)
test "${result%% *}" = 429
printf '%s\n' "$result" | grep -qi '"retry-after":\["[1-9][0-9]*"\]'
proxy_ip=$(compose "$@" exec -T server printenv TRUSTED_PROXY_IP)
counter=$(compose "$@" exec -T redis redis-cli --scan --pattern "gcs:rate-limit:scores:$game_id:*")
test -n "$counter"
client_ip=${counter#"gcs:rate-limit:scores:$game_id:"}
test "$client_ip" != "$proxy_ip"
test "$client_ip" != "::ffff:$proxy_ip"
test "$client_ip" != 192.0.2.1
echo 'B12 통과: Caddy가 보낸 실제 접속 주소를 집계하고 외부 전달 헤더는 무시한다'
