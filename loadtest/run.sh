#!/usr/bin/env bash
# 준비 → 부하 → 검증을 한 번에 돌린다. 결과는 loadtest/results/{RUN_ID}/에 남는다(커밋하지 않는다).
#
#   BASE_URL=http://localhost:3100 ADMIN_TOKEN=… \
#   DATABASE_URL=postgres://… REDIS_URL=redis://… npm run loadtest
#
# 배포 서버에서는 BASE_URL만 바꾼다. DATABASE_URL·REDIS_URL은 검증이 원본을 직접 읽는 데 쓴다
# (배포 서버라면 SSH 터널 등으로 연다). k6는 설치하지 않고 docker 이미지로 돈다.
#
# 선택: VUS(1000) ITERATIONS(10) RESEND_EVERY(5) MAX_SCORE(1000000)
#       MODE(mixed: 제출+조회, submit: 제출만, read: 조회만)
#       RETRIES(0): 성공을 받지 못한 제출을 같은 requestId로 다시 보내는 횟수
#       GAME_ID·GAME_KEY를 주면 게임을 새로 등록하지 않고 그 게임을 쓴다(MODE=read용)
set -euo pipefail
cd "$(dirname "$0")/.."

: "${BASE_URL:?BASE_URL이 없다}" "${DATABASE_URL:?DATABASE_URL이 없다}" "${REDIS_URL:?REDIS_URL이 없다}"
export RUN_ID="${RUN_ID:-$(date +%Y%m%d%H%M%S)}"
export VUS="${VUS:-1000}" ITERATIONS="${ITERATIONS:-10}" RESEND_EVERY="${RESEND_EVERY:-5}"
export MAX_SCORE="${MAX_SCORE:-1000000}" MODE="${MODE:-mixed}" RETRIES="${RETRIES:-0}"
export OUT="loadtest/results/$RUN_ID"
K6_IMAGE="grafana/k6:1.4.2"
mkdir -p "$OUT"

echo "== 준비: 테스트용 게임 등록 ($RUN_ID)"
if [[ -z "${GAME_KEY:-}" ]]; then
  : "${ADMIN_TOKEN:?ADMIN_TOKEN이 없다}"
  node loadtest/prepare.mjs >"$OUT/game.env"
  # shellcheck disable=SC1091 # 방금 만든 파일이다
  source "$OUT/game.env"
fi
export GAME_ID GAME_KEY
echo "게임: ${GAME_ID}, VU ${VUS}명 × ${ITERATIONS}회, 모드 ${MODE}, 재시도 ${RETRIES}"
node loadtest/verify.mjs snapshot

echo "== 부하: k6"
# 컨테이너 안에서 localhost는 k6 자신이다. 호스트의 서버를 가리키게 바꾼다
K6_BASE_URL="$(sed -E 's#//(localhost|127\.0\.0\.1)([:/]|$)#//host.docker.internal\2#' <<<"$BASE_URL")"
docker run --rm --add-host=host.docker.internal:host-gateway \
  -v "$PWD/loadtest:/loadtest:ro" -v "$PWD/$OUT:/out" \
  -e BASE_URL="$K6_BASE_URL" -e GAME_KEY -e RUN_ID -e VUS -e ITERATIONS \
  -e RESEND_EVERY -e MAX_SCORE -e MODE -e RETRIES \
  "$K6_IMAGE" run --quiet --summary-export /out/summary.json \
  --log-output=file=/out/k6-console.log /loadtest/scenario.js |
  tee "$OUT/k6.txt"

echo "== 검증"
node loadtest/verify.mjs check
echo "결과: $OUT"
