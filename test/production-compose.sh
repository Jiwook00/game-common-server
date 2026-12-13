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

migrated=$(compose "$@" exec -T postgres psql -U gcs -d gcs -Atq \
  -c 'SELECT count(*) > 0 FROM drizzle.__drizzle_migrations;')
test "$migrated" = t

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
