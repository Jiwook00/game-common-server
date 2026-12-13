#!/usr/bin/env bash
# 준비 → 부하 → 검증을 한 번에 돌린다. 결과는 loadtest/results/{RUN_ID}/에 남는다(커밋하지 않는다).
#
#   BASE_URL=http://localhost:3100 ADMIN_TOKEN=… \
#   DATABASE_URL=postgres://… REDIS_URL=redis://… npm run loadtest
#
# 배포 서버에서는 BASE_URL만 바꾼다. DATABASE_URL·REDIS_URL은 검증이 원본을 직접 읽는 데 쓴다
# (배포 서버라면 SSH 터널 등으로 연다). k6는 설치하지 않고 docker 이미지로 돈다.
#
# SCENARIO로 시험을 고른다.
#   arrival(기본): 열린 부하. 한 게임에 초당 RATES건씩 꾸준히 보내며 단계별로 올린다(T3, E10)
#   stress: 한계 시험. VUS명이 쉬지 않고 ITERATIONS번 반복하는 닫힌 부하(npm run loadtest:stress)
#
# 공통: MAX_SCORE(1000000) RETRIES(0): 성공을 받지 못한 제출을 같은 requestId로 다시 보내는 횟수
#       GAME_ID·GAME_KEY를 주면 게임을 새로 등록하지 않고 그 게임을 쓴다(stress의 MODE=read용)
# arrival: RATES(50,100,…,400) STAGE_SECONDS(60) GAP_SECONDS(10) PLAYERS(1000)
#          READ_EVERY(1: 제출 한 건마다 조회 한 건, 0이면 조회 없음) RESEND_EVERY(20: 5%) PRE_VUS(300) MAX_VUS(800)
# stress:  VUS(1000) ITERATIONS(10) RESEND_EVERY(5)
#          MODE(mixed: 제출+조회, submit: 제출만, read: 조회만)
set -euo pipefail
cd "$(dirname "$0")/.."

: "${BASE_URL:?BASE_URL이 없다}" "${DATABASE_URL:?DATABASE_URL이 없다}" "${REDIS_URL:?REDIS_URL이 없다}"
export RUN_ID="${RUN_ID:-$(date +%Y%m%d%H%M%S)}"
export SCENARIO="${SCENARIO:-arrival}"
export MAX_SCORE="${MAX_SCORE:-1000000}" RETRIES="${RETRIES:-0}"
case "$SCENARIO" in
  stress)
    export MODE="${MODE:-mixed}"
    export VUS="${VUS:-1000}" ITERATIONS="${ITERATIONS:-10}" RESEND_EVERY="${RESEND_EVERY:-5}"
    K6_SCRIPT=scenario.js
    DESCRIPTION="VU ${VUS}명 × ${ITERATIONS}회, 모드 ${MODE}, 재시도 ${RETRIES}"
    ;;
  arrival)
    # MODE는 한계 시험에만 있다. 남아 있는 MODE=read로 제출 검증이 빠지지 않게 거절한다
    if [[ -n "${MODE:-}" ]]; then
      echo "MODE는 SCENARIO=stress에서만 쓴다(열린 부하는 항상 제출과 조회를 함께 보낸다). MODE를 비우고 다시 실행하라: MODE=$MODE" >&2
      exit 1
    fi
    export MODE=mixed
    export RATES="${RATES:-50,100,150,200,250,300,350,400}" STAGE_SECONDS="${STAGE_SECONDS:-60}"
    export GAP_SECONDS="${GAP_SECONDS:-10}" PLAYERS="${PLAYERS:-1000}" READ_EVERY="${READ_EVERY:-1}"
    export RESEND_EVERY="${RESEND_EVERY:-20}" PRE_VUS="${PRE_VUS:-300}" MAX_VUS="${MAX_VUS:-800}"
    K6_SCRIPT=arrival.js
    DESCRIPTION="초당 ${RATES}건, 단계마다 ${STAGE_SECONDS}초, 조회 ${READ_EVERY}건마다 1번, 재시도 ${RETRIES}"
    ;;
  *)
    echo "SCENARIO는 arrival 또는 stress여야 한다: $SCENARIO" >&2
    exit 1
    ;;
esac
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
echo "게임: ${GAME_ID}, 시험 ${SCENARIO}: ${DESCRIPTION}"
node loadtest/verify.mjs snapshot

echo "== 부하: k6"
# 컨테이너 안에서 localhost는 k6 자신이다. 호스트의 서버를 가리키게 바꾼다
K6_BASE_URL="$(sed -E 's#//(localhost|127\.0\.0\.1)([:/]|$)#//host.docker.internal\2#' <<<"$BASE_URL")"
docker run --rm --add-host=host.docker.internal:host-gateway \
  -v "$PWD/loadtest:/loadtest:ro" -v "$PWD/$OUT:/out" \
  -e BASE_URL="$K6_BASE_URL" -e GAME_KEY -e RUN_ID -e MAX_SCORE -e MODE -e RETRIES -e RESEND_EVERY \
  -e VUS -e ITERATIONS \
  -e RATES -e STAGE_SECONDS -e GAP_SECONDS -e PLAYERS -e READ_EVERY -e PRE_VUS -e MAX_VUS \
  "$K6_IMAGE" run --quiet --summary-export /out/summary.json \
  --log-output=file=/out/k6-console.log "/loadtest/$K6_SCRIPT" |
  tee "$OUT/k6.txt"

if [[ "$SCENARIO" == arrival ]]; then
  echo "== 단계별 결과"
  node loadtest/summary.mjs
fi

echo "== 검증"
node loadtest/verify.mjs check
echo "결과: $OUT"
