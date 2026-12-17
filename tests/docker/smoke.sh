#!/usr/bin/env bash
# 로컬 Docker 배포 스모크 테스트 (pnpm test:docker). #120
#
# 격리 원칙 (개발 DB 와 실제 .env 를 절대 건드리지 않는다):
# - 전용 compose 프로젝트 dart-api-smoke-<pid> + 전용 포트(DB 54349, 웹 3390). 개발 컨테이너 dart-api-db-1 과
#   볼륨 dart_api_pgdata 는 읽기 전용으로만 확인한다 (스크립트 전후 컨테이너 ID 비교).
# - 합성 env 파일을 저장소 밖 임시 디렉터리에 만들고 --env-file(보간용)과 DART_ENV_FILE(서비스 env_file)로만 넘긴다.
#   저장소의 실제 .env 는 읽지 않는다. 비밀값은 실행 시점에 무작위로 만든다 (파일에 리터럴로 쓰지 않는다).
# - 이미지 태그도 전용(DART_IMAGE_TAG=smoke-<pid>)이다: 배포용 :local 이미지를 덮어쓰지 않고, 정리 때 smoke- 태그만 지운다.
#   스크립트 전후로 :local 이미지 ID 가 같은지도 확인한다.
# - OpenDART 는 닿지 않는 주소(127.0.0.1:9)로 막는다: 실제 외부 호출 0회.
# - 정리는 항상 trap 에서 한다: 프로젝트 이름이 dart-api-smoke- 로 시작할 때만 `down -v` 를 실행한다.
#
# 종료 코드: 0 통과, 1 검증 실패, 2 환경 문제(docker 없음, 포트 사용 중, 빌드 실패 등).
# 저장소 루트의 어느 복사본에서든(깨끗한 clone 포함) 이 파일의 위치를 기준으로 동작한다.

set -Eeuo pipefail

# 셸에서 물려받은 compose 보간 변수가 --env-file 값을 덮어쓰지 않게 지운다 (실제 .env·:local 이미지 보호)
unset DART_ENV_FILE DART_DB_PORT DART_WEB_PORT DART_IMAGE_TAG DART_OLLAMA_BASE_URL

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PROJECT="dart-api-smoke-$$"
# 스모크 전용 이미지 태그: 배포용 dart-api-web:local / dart-api-worker:local 을 덮어쓰지 않는다 (compose 의 DART_IMAGE_TAG)
IMAGE_TAG="smoke-$$"
WEB_IMAGE="dart-api-web:${IMAGE_TAG}"
WORKER_IMAGE="dart-api-worker:${IMAGE_TAG}"
DB_PORT=54349
WEB_PORT=3390
BASE="http://127.0.0.1:${WEB_PORT}"
DEV_CONTAINER="dart-api-db-1"

TMP=""
PASS=0
FAIL=0
FAILED=()
STARTED=0

log() { printf '[smoke] %s\n' "$*"; }
ok() {
  PASS=$((PASS + 1))
  printf '[smoke] PASS  %s\n' "$*"
}
bad() {
  FAIL=$((FAIL + 1))
  FAILED+=("$*")
  printf '[smoke] FAIL  %s\n' "$*" >&2
}
# check "설명" 명령... : 명령이 성공하면 통과
check() {
  local desc="$1"
  shift
  if "$@" >/dev/null 2>&1; then ok "$desc"; else bad "$desc"; fi
}
env_problem() {
  printf '[smoke] ENV   %s\n' "$*" >&2
  exit 2
}

# ---------------------------------------------------------------------------
# compose 래퍼: 항상 전용 프로젝트 + 합성 보간 파일. 실제 .env 는 --env-file 로 대체되어 읽히지 않는다
# ---------------------------------------------------------------------------
dc() {
  docker compose -p "$PROJECT" --project-directory "$ROOT" -f "$ROOT/docker-compose.yml" \
    --env-file "$TMP/interp.env" "$@"
}
dcg() { # 미적용 마이그레이션이 있는 drizzle/ 를 migrate 에 읽기 전용으로 마운트한 구성
  docker compose -p "$PROJECT" --project-directory "$ROOT" -f "$ROOT/docker-compose.yml" \
    -f "$TMP/guard-override.yml" --env-file "$TMP/interp.env" "$@"
}

dev_container_id() { docker ps -aq --no-trunc --filter "name=^${DEV_CONTAINER}\$" | head -n1 || true; }
dev_container_running() {
  [ -n "$1" ] && [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = "true" ]
}
image_id() { docker image inspect -f '{{.Id}}' "$1" 2>/dev/null || true; }
dev_volume_names() { docker volume ls -q --filter 'name=dart_api_pgdata' | grep -v "^${PROJECT}" | sort || true; }

cid() { dc ps -aq "$1" | head -n1; }
health_of() { docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$1" 2>/dev/null || echo none; }
exit_code_of() { docker inspect -f '{{.State.ExitCode}}' "$1" 2>/dev/null || echo -1; }
running_of() { docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null || echo false; }

# 컨테이너 상태 판정 함수 (wait_for 가 매번 다시 평가하도록 함수로 둔다)
health_is() { [ "$(health_of "$1")" = "$2" ]; }
is_stopped() { [ "$(running_of "$1")" = "false" ]; }
is_running() { [ "$(running_of "$1")" = "true" ]; }
svc_healthy() { health_is "$(cid "$1")" healthy; }
svc_running() { is_running "$(cid "$1")"; }
migrate_stopped() { is_stopped "$(cid migrate)"; }

# wait_for 초 설명 명령... : 명령이 성공할 때까지 1초 간격으로 기다린다
wait_for() {
  local secs="$1" desc="$2"
  shift 2
  local i
  for ((i = 0; i < secs; i++)); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  log "시간 초과(${secs}초): ${desc}"
  return 1
}

# 로그에 고정 문자열이 있는지. `로그 | grep -q` 는 grep 이 일찍 끝나면 앞 명령이 SIGPIPE 로 실패해 pipefail 때문에
# 있는 문자열을 "없다"고 오판한다 — 출력을 먼저 변수에 담고 here-string 으로 검사한다
svc_log_has() {
  local out
  out="$(dc logs "$1" 2>&1 || true)"
  grep -qF -- "$2" <<<"$out"
}
ctr_log_has() {
  local out
  out="$(docker logs "$1" 2>&1 || true)"
  grep -qF -- "$2" <<<"$out"
}

psql_db() { dc exec -T db psql -U dart -d dart_api -Atq -c "$1"; }

# ---------------------------------------------------------------------------
# 정리: 항상 실행된다. 개발 스택은 건드리지 않는다
# ---------------------------------------------------------------------------
cleanup() {
  local rc=$?
  set +e
  if [ "$STARTED" = "1" ]; then
    case "$PROJECT" in
      dart-api-smoke-*)
        log "정리: ${PROJECT} 프로젝트(컨테이너·네트워크·볼륨)를 제거합니다"
        if [ -f "$TMP/interp.env" ]; then
          dc down -v --remove-orphans >/dev/null 2>&1
        else
          docker compose -p "$PROJECT" down -v --remove-orphans >/dev/null 2>&1
        fi
        ;;
      *) log "프로젝트 이름이 안전하지 않아 down -v 를 실행하지 않습니다: ${PROJECT}" ;;
    esac
    # 스모크 전용 이미지만 지운다 (smoke- 태그일 때만)
    case "$IMAGE_TAG" in
      smoke-*) docker image rm "$WEB_IMAGE" "$WORKER_IMAGE" >/dev/null 2>&1 ;;
    esac
    if [ -z "$(image_id "$WEB_IMAGE")" ] && [ -z "$(image_id "$WORKER_IMAGE")" ]; then
      ok "정리: 스모크 이미지(${IMAGE_TAG})가 모두 제거되었다"
    else
      bad "정리 후에도 스모크 이미지(${IMAGE_TAG})가 남아 있다"
    fi
    # 배포용 :local 이미지는 스모크 전후로 그대로여야 한다
    if [ "$(image_id dart-api-web:local)" = "${LOCAL_WEB_ID_BEFORE:-}" ] && [ "$(image_id dart-api-worker:local)" = "${LOCAL_WORKER_ID_BEFORE:-}" ]; then
      ok "배포용 dart-api-web:local / dart-api-worker:local 이미지 ID 가 그대로이다"
    else
      bad "배포용 :local 이미지 ID 가 바뀌었다"
    fi
    # 남은 smoke 볼륨 확인
    if docker volume ls -q | grep -q "^${PROJECT}_"; then
      bad "정리 후에도 ${PROJECT} 볼륨이 남아 있다"
      docker volume ls -q | grep "^${PROJECT}_" | while read -r v; do docker volume rm "$v" >/dev/null 2>&1; done
    else
      ok "정리: ${PROJECT} 볼륨이 모두 제거되었다"
    fi
    if [ -n "${DEV_ID_BEFORE:-}" ]; then
      local after
      after="$(dev_container_id)"
      if [ "$after" = "$DEV_ID_BEFORE" ] && dev_container_running "$after"; then
        ok "개발 컨테이너 ${DEV_CONTAINER} 의 ID 가 그대로이고 계속 실행 중이다"
      else
        bad "개발 컨테이너 ${DEV_CONTAINER} 가 바뀌었거나 멈췄다"
      fi
      if [ "$(dev_volume_names)" = "${DEV_VOLUMES_BEFORE:-}" ]; then
        ok "개발 볼륨 목록이 그대로이다"
      else
        bad "개발 볼륨 목록이 바뀌었다"
      fi
    fi
  fi
  [ -n "$TMP" ] && rm -rf "$TMP"
  log "결과: 통과 ${PASS}, 실패 ${FAIL}"
  if [ "$FAIL" -gt 0 ]; then
    printf '[smoke] 실패 항목:\n' >&2
    printf '  - %s\n' "${FAILED[@]}" >&2
    [ "$rc" -eq 0 ] && rc=1
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# ---------------------------------------------------------------------------
# 0. 사전 점검
# ---------------------------------------------------------------------------
command -v docker >/dev/null 2>&1 || env_problem "docker 가 없습니다"
docker info >/dev/null 2>&1 || env_problem "docker 데몬에 연결할 수 없습니다"
docker compose version >/dev/null 2>&1 || env_problem "docker compose v2 가 필요합니다"
command -v curl >/dev/null 2>&1 || env_problem "curl 이 필요합니다"
command -v openssl >/dev/null 2>&1 || env_problem "openssl 이 필요합니다 (무작위 비밀값 생성)"
command -v node >/dev/null 2>&1 || env_problem "node 가 필요합니다 (미적용 마이그레이션 폴더 생성)"
[ -f "$ROOT/docker-compose.yml" ] && [ -f "$ROOT/Dockerfile" ] || env_problem "저장소 루트를 찾지 못했습니다: ${ROOT}"
for p in "$DB_PORT" "$WEB_PORT"; do
  if (exec 3<>"/dev/tcp/127.0.0.1/${p}") 2>/dev/null; then
    env_problem "포트 ${p} 가 이미 사용 중입니다 (이전 스모크 실행이 남았는지 확인하세요)"
  fi
done

TMP="$(mktemp -d "${TMPDIR:-/tmp}/dart-api-smoke.XXXXXX")"
chmod 700 "$TMP"
case "$TMP" in "$ROOT"/*) env_problem "임시 디렉터리가 저장소 안에 있습니다" ;; esac

LOCAL_WEB_ID_BEFORE="$(image_id dart-api-web:local)"
LOCAL_WORKER_ID_BEFORE="$(image_id dart-api-worker:local)"
DEV_ID_BEFORE="$(dev_container_id)"
DEV_VOLUMES_BEFORE="$(dev_volume_names)"
if [ -n "$DEV_ID_BEFORE" ]; then
  log "개발 컨테이너 ${DEV_CONTAINER} 확인 (읽기 전용): ${DEV_ID_BEFORE:0:12}"
else
  log "개발 컨테이너 ${DEV_CONTAINER} 없음 (비교 생략)"
fi

# ---------------------------------------------------------------------------
# 1. 합성 env (저장소 밖, 비밀값은 실행 시점에 무작위)
# ---------------------------------------------------------------------------
ADMIN_PW="$(openssl rand -hex 16)"
SESSION_SECRET_VAL="$(openssl rand -hex 32)"
ENC_KEY_VAL="$(openssl rand -base64 32)"
DART_KEY_VAL="$(openssl rand -hex 20)" # 40자 영숫자 (실제 키가 아니다)
printf '%s' "$ADMIN_PW" >"$TMP/pw"
chmod 600 "$TMP/pw"

# 비밀값 줄은 printf 서식으로만 만든다 (저장소에 'KEY=값' 형태의 줄을 두지 않는다)
write_env() {
  : >"$TMP/service.env"
  chmod 600 "$TMP/service.env"
  printf '%s=%s\n' ADMIN_USERNAME smoke-admin >>"$TMP/service.env"
  printf '%s=%s\n' SESSION_SECRET "$SESSION_SECRET_VAL" >>"$TMP/service.env"
  printf '%s=%s\n' APP_ENCRYPTION_KEY "$ENC_KEY_VAL" >>"$TMP/service.env"
  printf '%s=%s\n' OPENDART_API_KEY "$DART_KEY_VAL" >>"$TMP/service.env"
  # 닿지 않는 주소: 컨테이너 안의 127.0.0.1:9 (연결 거부). 실제 OpenDART 호출 0회
  printf '%s=%s\n' OPENDART_BASE_URL http://127.0.0.1:9 >>"$TMP/service.env"
  printf '%s=%s\n' DART_MAX_RETRIES 0 >>"$TMP/service.env"
  printf '%s=%s\n' DART_HTTP_TIMEOUT_MS 2000 >>"$TMP/service.env"
  printf '%s=%s\n' WORKER_TICK_SEC 5 >>"$TMP/service.env"
  printf '%s=%s\n' LLM_PROVIDER none >>"$TMP/service.env"
  for off in REPORT_INDEX_ENABLED REPORT_DISCOVERY_ENABLED FIN_BULK_ENABLED FIN_FULL_ENABLED OWNERSHIP_ENABLED; do
    printf '%s=%s\n' "$off" false >>"$TMP/service.env"
  done
  [ -z "${1:-}" ] || printf '%s=%s\n' ADMIN_PASSWORD_HASH "$1" >>"$TMP/service.env"
}
write_env ""

{
  printf '%s=%s\n' DART_ENV_FILE "$TMP/service.env"
  printf '%s=%s\n' DART_DB_PORT "$DB_PORT"
  printf '%s=%s\n' DART_WEB_PORT "$WEB_PORT"
  printf '%s=%s\n' DART_IMAGE_TAG "$IMAGE_TAG"
  printf '%s=%s\n' DART_OLLAMA_BASE_URL http://host.docker.internal:11434
} >"$TMP/interp.env"

check "compose 설정이 유효하다 (docker compose config --quiet)" dc config --quiet

# ---------------------------------------------------------------------------
# 2. 빌드 (네트워크 필요)
# ---------------------------------------------------------------------------
STARTED=1
log "이미지 빌드 (${WEB_IMAGE}, ${WORKER_IMAGE})"
if ! dc build >"$TMP/build.log" 2>&1; then
  tail -n 30 "$TMP/build.log" >&2
  env_problem "docker compose build 실패 (네트워크·레지스트리 문제인지 확인하세요)"
fi
ok "docker compose build 성공"

# 관리자 비밀번호 해시는 worker 이미지의 도구로 만든다 (호스트에 pnpm·node_modules 불필요, 표준 입력으로 전달)
HASH="$(docker run --rm -i --network none "$WORKER_IMAGE" node dist/hash-password.js <"$TMP/pw" 2>/dev/null | tail -n1)"
case "$HASH" in
  scrypt*) ok "컨테이너에서 관리자 비밀번호 해시를 만들었다" ;;
  *) env_problem "해시 생성 실패" ;;
esac
write_env "$HASH"

# ---------------------------------------------------------------------------
# 3. 첫 기동: db → migrate → web + worker
# ---------------------------------------------------------------------------
log "docker compose up -d (프로젝트 ${PROJECT}, 웹 ${BASE})"
if ! dc up -d >"$TMP/up.log" 2>&1; then
  tail -n 30 "$TMP/up.log" >&2
  bad "docker compose up -d 가 실패했다"
fi

MIGRATE_CID="$(cid migrate)"
wait_for 120 "migrate 종료" is_stopped "$MIGRATE_CID" || true
[ "$(exit_code_of "$MIGRATE_CID")" = "0" ] && ok "migrate 종료 코드 0 (빈 DB 에 전체 적용)" || bad "migrate 종료 코드가 0 이 아니다: $(exit_code_of "$MIGRATE_CID")"
svc_log_has migrate 'fresh' && ok "migrate 로그: 빈 DB(fresh) 적용" || bad "migrate 로그에 fresh 가 없다"

WEB_CID="$(cid web)"
WORKER_CID="$(cid worker)"
# 컨테이너가 스모크 전용 태그의 이미지로 만들어졌다
[ "$(docker inspect -f '{{.Config.Image}}' "$WEB_CID" 2>/dev/null)" = "$WEB_IMAGE" ] && ok "web 컨테이너가 ${WEB_IMAGE} 로 만들어졌다" || bad "web 컨테이너 이미지가 ${WEB_IMAGE} 가 아니다"
[ "$(docker inspect -f '{{.Config.Image}}' "$WORKER_CID" 2>/dev/null)" = "$WORKER_IMAGE" ] && ok "worker 컨테이너가 ${WORKER_IMAGE} 로 만들어졌다" || bad "worker 컨테이너 이미지가 ${WORKER_IMAGE} 가 아니다"
# web·worker·migrate 가 같은 APP_BASE_URL(127.0.0.1:<웹 포트>)을 받는다 (Slack 링크가 브라우저 주소와 같다)
for svc_cid in "$WEB_CID" "$WORKER_CID" "$MIGRATE_CID"; do
  base_url="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$svc_cid" 2>/dev/null | grep '^APP_BASE_URL=' | head -n1)"
  [ "$base_url" = "APP_BASE_URL=${BASE}" ] && ok "컨테이너 ${svc_cid:0:12} 의 APP_BASE_URL 이 ${BASE} 이다" || bad "컨테이너 ${svc_cid:0:12} 의 APP_BASE_URL 이 다르다: ${base_url}"
done
wait_for 120 "web healthy" health_is "$WEB_CID" healthy && ok "web 컨테이너 healthy" || bad "web 컨테이너가 healthy 가 되지 않았다 ($(health_of "$WEB_CID"))"
wait_for 120 "worker healthy" health_is "$WORKER_CID" healthy && ok "worker 컨테이너 healthy (생존 신호 파일)" || bad "worker 컨테이너가 healthy 가 되지 않았다 ($(health_of "$WORKER_CID"))"

# ---------------------------------------------------------------------------
# 4. 웹: health / 보안 헤더 / 로그인 / 인증 화면
# ---------------------------------------------------------------------------
code=$(curl -sS --max-time 20 -o "$TMP/health.json" -D "$TMP/health.hdr" -w '%{http_code}' "$BASE/api/health" || echo 000)
[ "$code" = "200" ] && ok "GET /api/health → 200" || bad "GET /api/health → ${code}"
[ "$(cat "$TMP/health.json")" = '{"status":"ok"}' ] && ok "/api/health 본문이 정확히 {\"status\":\"ok\"}" || bad "/api/health 본문이 다르다"
grep -qi '^cache-control: no-store' "$TMP/health.hdr" && ok "/api/health Cache-Control: no-store" || bad "/api/health 에 no-store 가 없다"

code=$(curl -sS --max-time 20 -o /dev/null -D "$TMP/login-page.hdr" -w '%{http_code}' "$BASE/login" || echo 000)
[ "$code" = "200" ] && ok "GET /login → 200" || bad "GET /login → ${code}"
grep -qi '^content-security-policy:.*nonce-' "$TMP/login-page.hdr" && ok "/login 응답에 nonce CSP 가 있다" || bad "/login 응답에 CSP 가 없다"
grep -qi '^x-content-type-options: nosniff' "$TMP/login-page.hdr" && ok "/login 응답에 nosniff 가 있다" || bad "/login 응답에 nosniff 가 없다"

# 로그인: Origin 은 브라우저로 여는 주소와 같다 (APP_BASE_URL 고정). 비밀번호는 파일로만 전달한다
printf '{"username":"smoke-admin","password":"%s"}' "$ADMIN_PW" >"$TMP/login.json"
chmod 600 "$TMP/login.json"
code=$(curl -sS --max-time 30 -o /dev/null -D "$TMP/login.hdr" -w '%{http_code}' -X POST \
  -H "Origin: ${BASE}" -H 'X-Requested-With: fetch' -H 'Content-Type: application/json' \
  --data-binary @"$TMP/login.json" "$BASE/api/auth/login" || echo 000)
[ "$code" = "204" ] && ok "POST /api/auth/login (Origin ${BASE}) → 204" || bad "POST /api/auth/login → ${code} (기대 204)"
COOKIE_LINE="$(grep -i '^set-cookie: dart_session=' "$TMP/login.hdr" | head -n1 | tr -d '\r' || true)"
[ -n "$COOKIE_LINE" ] && ok "세션 쿠키 dart_session 이 발급되었다" || bad "세션 쿠키가 없다"
if printf '%s' "$COOKIE_LINE" | grep -qi 'secure'; then bad "http 에서 쿠키에 Secure 속성이 붙었다"; else ok "쿠키에 Secure 속성이 없다 (http 로컬 접속)"; fi
if printf '%s' "$COOKIE_LINE" | grep -qi '__Host-'; then bad "쿠키 이름에 __Host- 접두가 붙었다"; else ok "쿠키 이름에 __Host- 접두가 없다"; fi
printf '%s' "$COOKIE_LINE" | grep -qi 'httponly' && ok "쿠키가 HttpOnly 이다" || bad "쿠키가 HttpOnly 가 아니다"
SESSION_VALUE="$(printf '%s' "$COOKIE_LINE" | sed -E 's/^[Ss]et-[Cc]ookie: dart_session=([^;]*).*/\1/')"

code=$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' -b "dart_session=${SESSION_VALUE}" "$BASE/status" || echo 000)
[ "$code" = "200" ] && ok "GET /status (세션 쿠키) → 200 (DB 경로 동작)" || bad "GET /status → ${code}"
code=$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' -b "dart_session=${SESSION_VALUE}" -X POST \
  -H "Origin: ${BASE}" -H 'X-Requested-With: fetch' "$BASE/api/auth/logout" || echo 000)
case "$code" in 204 | 200) ok "POST /api/auth/logout → ${code}" ;; *) bad "POST /api/auth/logout → ${code}" ;; esac

# 잘못된 비밀번호는 거부된다 (세션 비발급)
code=$(curl -sS --max-time 30 -o /dev/null -w '%{http_code}' -X POST \
  -H "Origin: ${BASE}" -H 'X-Requested-With: fetch' -H 'Content-Type: application/json' \
  --data '{"username":"smoke-admin","password":"wrong-password-0123456789"}' "$BASE/api/auth/login" || echo 000)
[ "$code" = "401" ] && ok "틀린 비밀번호 → 401" || bad "틀린 비밀번호 → ${code} (기대 401)"
# 교차 출처 Origin 은 거부된다
code=$(curl -sS --max-time 30 -o /dev/null -w '%{http_code}' -X POST \
  -H 'Origin: http://evil.example' -H 'X-Requested-With: fetch' -H 'Content-Type: application/json' \
  --data-binary @"$TMP/login.json" "$BASE/api/auth/login" || echo 000)
[ "$code" = "403" ] && ok "교차 출처 Origin 로그인 → 403" || bad "교차 출처 Origin 로그인 → ${code} (기대 403)"

# 잘못된 퍼센트 인코딩은 500 이 아니라 400
for p in '/ownership/%E0%A4%A' '/ownership/%ZZ' '/filings/%ZZ' '/qa/%ZZ'; do
  code=$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' "${BASE}${p}" || echo 000)
  [ "$code" = "400" ] && ok "GET ${p} → 400" || bad "GET ${p} → ${code} (기대 400)"
done
code=$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' "${BASE}/ownership/%ED%95%9C" || echo 000)
case "$code" in 400 | 5*) bad "올바른 인코딩 /ownership/%ED%95%9C → ${code}" ;; *) ok "올바른 인코딩 경로는 막히지 않는다 (${code})" ;; esac

# ---------------------------------------------------------------------------
# 5. 워커: 작업 처리(≥1, 닿지 않는 OpenDART), 로그, 우아한 종료
# ---------------------------------------------------------------------------
jobs_attempted() { [ "$(psql_db "SELECT count(*) FROM jobs WHERE attempts >= 1")" -ge 1 ]; }
wait_for 90 "worker 가 작업을 한 번 이상 시도" jobs_attempted && ok "jobs 에 attempts ≥ 1 인 행이 있다 (워커가 작업을 처리했다)" || bad "90초 안에 워커가 작업을 시도하지 않았다"
svc_log_has worker 'worker.started' && ok "worker 로그에 worker.started 가 있다" || bad "worker 로그에 worker.started 가 없다"
# 호출 원장에는 닿지 않는 주소로의 시도만 있다 (실제 OpenDART 도메인 호출 0)
if svc_log_has worker 'opendart.fss.or.kr'; then bad "worker 로그에 실제 OpenDART 도메인이 나타났다"; else ok "worker 로그에 실제 OpenDART 도메인 호출이 없다"; fi

start=$(date +%s)
dc stop worker >/dev/null 2>&1 || true
elapsed=$(($(date +%s) - start))
[ "$elapsed" -le 40 ] && ok "docker compose stop worker 가 ${elapsed}초에 끝났다 (≤ 40초)" || bad "worker 종료에 ${elapsed}초 걸렸다 (> 40초)"
[ "$(exit_code_of "$WORKER_CID")" = "0" ] && ok "worker 종료 코드 0 (SIGTERM 우아한 종료)" || bad "worker 종료 코드 $(exit_code_of "$WORKER_CID") (기대 0)"
svc_log_has worker 'worker.stopped' && ok "worker 로그에 worker.stopped 가 있다" || bad "worker 로그에 worker.stopped 가 없다"

# ---------------------------------------------------------------------------
# 6. 이미지·컨테이너 보안: 비 root, 포트 바인딩, 비밀값 비포함
# ---------------------------------------------------------------------------
dc up -d worker >/dev/null 2>&1 || true
wait_for 90 "worker 재기동" svc_running worker || true
for svc in web worker; do
  uid="$(dc exec -T "$svc" id -u 2>/dev/null | tr -d '\r' || echo "")"
  [ -n "$uid" ] && [ "$uid" != "0" ] && ok "${svc} 컨테이너는 비 root 이다 (uid ${uid})" || bad "${svc} 컨테이너 uid 확인 실패 또는 root (${uid})"
done

[ "$(dc port web 3000 2>/dev/null | head -n1)" = "127.0.0.1:${WEB_PORT}" ] && ok "web 포트는 127.0.0.1:${WEB_PORT} 에만 게시된다" || bad "web 게시 포트가 다르다: $(dc port web 3000 2>&1 | head -n1)"
[ "$(dc port db 5432 2>/dev/null | head -n1)" = "127.0.0.1:${DB_PORT}" ] && ok "db 포트는 127.0.0.1:${DB_PORT} 에만 게시된다" || bad "db 게시 포트가 다르다"
published="$(docker ps -a --filter "label=com.docker.compose.project=${PROJECT}" --format '{{.Names}} {{.Ports}}')"
if grep -Eq '(^|[ ,])(0\.0\.0\.0|\[::\]|:::)[:0-9]*->' <<<"$published"; then bad "0.0.0.0 또는 :: 로 게시된 포트가 있다: ${published}"; else ok "프로젝트의 모든 게시 포트가 루프백에만 바인딩된다"; fi
for svc in worker migrate; do
  [ -z "$(docker inspect -f '{{json .NetworkSettings.Ports}}' "$(cid "$svc")" 2>/dev/null | grep -v '^{}$' | grep -v 'null' || true)" ] && ok "${svc} 에는 게시 포트가 없다" || bad "${svc} 에 포트가 게시되어 있다"
done
[ "$(docker inspect -f '{{.HostConfig.SecurityOpt}}' "$(cid web)")" = "[no-new-privileges:true]" ] && ok "web 에 no-new-privileges 가 적용되었다" || bad "web 에 no-new-privileges 가 없다"
docker inspect -f '{{.HostConfig.CapDrop}}' "$(cid worker)" | grep -q ALL && ok "worker 에 cap_drop ALL 이 적용되었다" || bad "worker 에 cap_drop ALL 이 없다"

# 이미지 안에 .env* 가 없다
for img in "$WEB_IMAGE" "$WORKER_IMAGE"; do
  found="$(docker run --rm --network none --entrypoint find "$img" / -xdev -name '.env*' -not -path '/proc/*' 2>/dev/null || true)"
  [ -z "$found" ] && ok "${img} 안에 .env* 파일이 없다" || bad "${img} 안에 .env* 파일이 있다: ${found}"
done
# 이미지 레이어(docker history)에 이번에 만든 합성 비밀값이 없다
hist="$(docker history --no-trunc "$WEB_IMAGE" 2>/dev/null; docker history --no-trunc "$WORKER_IMAGE" 2>/dev/null)"
leak=0
for secret in "$ADMIN_PW" "$SESSION_SECRET_VAL" "$ENC_KEY_VAL" "$DART_KEY_VAL" "$HASH"; do
  if grep -qF -- "$secret" <<<"$hist"; then leak=1; fi
done
[ "$leak" = 0 ] && ok "docker history 에 합성 비밀값이 없다" || bad "docker history 에 비밀값이 있다"
# 우리 Dockerfile 이 만든 레이어에 ARG 및 비밀 변수 이름이 없다 (업스트림 node 이미지의 GPG 키 줄은 제외)
arg_hits="$(grep -E 'ARG |OPENDART_API_KEY|SESSION_SECRET|ADMIN_PASSWORD_HASH|APP_ENCRYPTION_KEY' <<<"$hist" | grep -v 'ARG TARGETARCH\|ARG TARGETPLATFORM\|ARG BUILDKIT' || true)"
if [ -n "$arg_hits" ]; then bad "docker history 에 ARG 또는 비밀 변수 이름이 있다"; else ok "docker history 에 ARG·비밀 변수 이름이 없다"; fi
# 비밀값은 런타임 env 로만 있다 (inspect 에서만 보이고 이미지 설정(Config.Env)에는 없다)
for img in "$WEB_IMAGE" "$WORKER_IMAGE"; do
  if docker image inspect -f '{{json .Config.Env}}' "$img" | grep -qF -e "$SESSION_SECRET_VAL" -e "$DART_KEY_VAL" -e "$HASH"; then bad "${img} 이미지 설정에 비밀값이 있다"; else ok "${img} 이미지 설정(Config.Env)에 비밀값이 없다"; fi
done
# 로그에 비밀값이 없다
logs_all="$(dc logs --no-color 2>&1 || true)"
leak=0
for secret in "$ADMIN_PW" "$SESSION_SECRET_VAL" "$ENC_KEY_VAL" "$DART_KEY_VAL" "$HASH"; do
  if grep -qF -- "$secret" <<<"$logs_all"; then leak=1; fi
done
[ "$leak" = 0 ] && ok "컨테이너 로그에 비밀값이 없다" || bad "컨테이너 로그에 비밀값이 있다"
# 선택: gitleaks 가 있으면 이미지 파일 시스템을 검사한다
if command -v gitleaks >/dev/null 2>&1; then
  for svc in web worker; do
    mkdir -p "$TMP/fs-$svc"
    docker export "$(cid "$svc")" | tar -x -C "$TMP/fs-$svc" 2>/dev/null || true
    if gitleaks dir --redact --no-banner "$TMP/fs-$svc" >/dev/null 2>&1; then ok "gitleaks: ${svc} 파일 시스템에 비밀값이 없다"; else bad "gitleaks 가 ${svc} 파일 시스템에서 발견했다"; fi
  done
else
  log "gitleaks 가 설치되어 있지 않아 파일 시스템 검사를 건너뜁니다"
fi

# ---------------------------------------------------------------------------
# 7. 두 번째 up: migrate 가 다시 실행되어 "no pending" 으로 0 종료
# ---------------------------------------------------------------------------
dc up -d >/dev/null 2>&1 || bad "두 번째 docker compose up -d 가 실패했다"
wait_for 90 "migrate 재실행 종료" migrate_stopped || true
[ "$(exit_code_of "$(cid migrate)")" = "0" ] && ok "두 번째 up: migrate 종료 코드 0" || bad "두 번째 up: migrate 종료 코드 $(exit_code_of "$(cid migrate)")"
svc_log_has migrate 'no pending' && ok "두 번째 up: migrate 로그에 no pending" || bad "migrate 로그에 no pending 이 없다"
wait_for 90 "web healthy" svc_healthy web && ok "두 번째 up 후에도 web healthy" || bad "두 번째 up 후 web 이 healthy 가 아니다"

# ---------------------------------------------------------------------------
# 8. 보호 모드: 미적용 마이그레이션 → migrate 종료 코드 3, web·worker 는 기동하지 않는다
# ---------------------------------------------------------------------------
MIG_BEFORE="$(psql_db "SELECT count(*) FROM drizzle.__drizzle_migrations")"

# 8-a. DB 가 이미지 저널보다 앞서 있으면(더 나중의 적용 기록) 보호 모드는 종료 코드 3 으로 거부하고 DB 를 바꾸지 않는다
JOURNAL_LAST_WHEN="$(node -e 'const j=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));console.log(Math.max(...j.entries.map(e=>e.when)))' "$ROOT/drizzle/meta/_journal.json")"
psql_db "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('smoke-ahead', $((JOURNAL_LAST_WHEN + 60000)))" >/dev/null
dc run --rm migrate >"$TMP/ahead.log" 2>&1 && ahead_rc=0 || ahead_rc=$?
[ "$ahead_rc" = "3" ] && ok "DB 가 이미지보다 앞서면 보호 모드 migrate 종료 코드 3" || bad "DB-ahead 보호 모드 종료 코드 ${ahead_rc} (기대 3)"
grep -q '저널에 없는' "$TMP/ahead.log" && ok "DB-ahead 안내에 이미지 재빌드 설명이 있다" || bad "DB-ahead 안내가 없다"
[ "$(psql_db "SELECT count(*) FROM drizzle.__drizzle_migrations")" = "$((MIG_BEFORE + 1))" ] && ok "DB-ahead 거부는 DB 를 바꾸지 않는다" || bad "DB-ahead 거부 중에 DB 가 바뀌었다"
psql_db "DELETE FROM drizzle.__drizzle_migrations WHERE hash = 'smoke-ahead'" >/dev/null
[ "$(psql_db "SELECT count(*) FROM drizzle.__drizzle_migrations")" = "$MIG_BEFORE" ] && ok "DB-ahead 시험 행을 지웠다" || bad "DB-ahead 시험 행을 지우지 못했다"

cp -R "$ROOT/drizzle" "$TMP/drizzle-future"
node -e '
  const fs = require("node:fs");
  const dir = process.argv[1];
  const p = dir + "/meta/_journal.json";
  const j = JSON.parse(fs.readFileSync(p, "utf8"));
  const last = j.entries[j.entries.length - 1];
  j.entries.push({ idx: j.entries.length, version: last.version, when: last.when + 60000, tag: "9999_smoke_future", breakpoints: true });
  fs.writeFileSync(p, JSON.stringify(j, null, 2));
  fs.writeFileSync(dir + "/9999_smoke_future.sql", "SELECT 1;\n");
' "$TMP/drizzle-future"
{
  printf 'services:\n  migrate:\n    volumes:\n      - "%s:/app/drizzle:ro"\n' "$TMP/drizzle-future"
} >"$TMP/guard-override.yml"

dcg stop web worker >/dev/null 2>&1 || true
dcg rm -f web worker migrate >/dev/null 2>&1 || true
dcg up -d web worker >"$TMP/guard-up.log" 2>&1 && guard_up_rc=0 || guard_up_rc=$?
[ "$guard_up_rc" -ne 0 ] && ok "미적용 마이그레이션이 있으면 docker compose up 이 실패한다 (종료 코드 ${guard_up_rc})" || bad "미적용 마이그레이션이 있는데 up 이 성공했다"
GCID="$(docker ps -aq --filter "label=com.docker.compose.project=${PROJECT}" --filter 'label=com.docker.compose.service=migrate' | head -n1)"
[ "$(exit_code_of "$GCID")" = "3" ] && ok "보호 모드 migrate 종료 코드 3" || bad "보호 모드 migrate 종료 코드 $(exit_code_of "$GCID") (기대 3)"
ctr_log_has "$GCID" '9999_smoke_future' && ok "거부 안내에 미적용 마이그레이션 태그가 있다" || bad "거부 안내에 태그가 없다"
ctr_log_has "$GCID" 'pg_dump' && ok "거부 안내에 pg_dump 백업 명령이 있다" || bad "거부 안내에 pg_dump 가 없다"
running_web="$(docker ps -q --filter "label=com.docker.compose.project=${PROJECT}" --filter 'label=com.docker.compose.service=web' --filter status=running)"
running_worker="$(docker ps -q --filter "label=com.docker.compose.project=${PROJECT}" --filter 'label=com.docker.compose.service=worker' --filter status=running)"
[ -z "$running_web" ] && [ -z "$running_worker" ] && ok "migrate 가 3 으로 끝나면 web 과 worker 는 실행되지 않는다" || bad "migrate 거부 뒤에 web/worker 가 실행 중이다"
code=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$BASE/api/health" 2>/dev/null || true)
[ "$code" != "200" ] && ok "거부 상태에서는 웹이 응답하지 않는다 (${code:-000})" || bad "거부 상태에서 웹이 200 으로 응답했다"
[ "$(psql_db "SELECT count(*) FROM drizzle.__drizzle_migrations")" = "$MIG_BEFORE" ] && ok "거부된 DB 의 마이그레이션 기록이 그대로이다 (${MIG_BEFORE}개)" || bad "거부 중에 마이그레이션 기록이 바뀌었다"

# 복구: 마운트 없이 다시 up → migrate 0 종료, web·worker healthy
dc rm -f migrate >/dev/null 2>&1 || true
dc up -d >/dev/null 2>&1 || bad "복구 up 이 실패했다"
wait_for 120 "복구 후 web healthy" svc_healthy web && ok "마운트를 풀고 다시 up 하면 web 이 healthy 로 복구된다" || bad "복구 후 web 이 healthy 가 아니다"
wait_for 120 "복구 후 worker healthy" svc_healthy worker && ok "복구 후 worker 도 healthy 이다" || bad "복구 후 worker 가 healthy 가 아니다"

log "스모크 검증 끝"
[ "$FAIL" -eq 0 ]
