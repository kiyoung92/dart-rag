# API 명세

최종 수정: 2026-12-17

상태: 2026-12-17 이슈 #120으로 공개 `GET /api/health`를 추가했다(라우트 파일 28 → 29개, [ADR-129](DECISIONS.md)). 같은 변경으로 프록시가 깨진 퍼센트 인코딩 경로에 400을 돌려주고, `AlertDTO.isFormer`·`FilingDetailDTO.isFormer`의 의미가 좁혀졌다([ADR-130](DECISIONS.md)). 이하 이력: 2026-12-17 P4-M3(이슈 #117)로 공개 `GET /api/ownership/export`(CSV 내려받기)를 추가했다(라우트 파일 27 → 28개, [ADR-126](DECISIONS.md)). 같은 변경으로 `AlertDTO`·`FilingDetailDTO`에 `ownershipHref`(비파괴, [ADR-127](DECISIONS.md))를 더했다. 이하 이력: 2026-12-17 P4-M1로 관리자 `POST /api/admin/ownership/refresh`를 추가했다(라우트 파일 26 → 27개, [ADR-123](DECISIONS.md)). 이하 이력: 2026-12-16 P3-M4로 공개 `GET /api/compare/export`(CSV 내려받기)를 추가했다(라우트 파일 25 → 26개, [ADR-108](DECISIONS.md)). 2026-12-16 P3-M3로 관리자 `POST /api/admin/financials/full-statements`(라우트 파일 24 → 25개)와 공개 페이지 `GET /compare/statements`를 추가했다. 2026-12-12 P2-M4로 Q&A 페이지 `GET /qa`와 `GET /qa/{questionId}`를 추가했다(새 JSON 라우트 없음, 라우트 파일 22개 그대로). 2026-12-11 P2-M3로 `POST /api/admin/qa/questions`와 `DELETE /api/admin/qa/questions/{questionId}`를 구현했다(라우트 파일 20 → 22개, Q&A 화면은 P2-M4). 2026-12-10 P2-M2로 `POST /api/admin/reports/{reportId}/reindex`를 구현했다(라우트 파일 19 → 20개). 2026-12-10 M6로 `POST /api/admin/poll/run-now`와 `POST /api/admin/system/clear-halt`를 구현했다(라우트 파일 17 → 19개, [ADR-049](DECISIONS.md)). 2026-12-05 M4로 관리자 알림 라우트 3개(`GET /api/admin/alerts/unread-count`, `POST /api/admin/alerts/{id}/read`, `POST /api/admin/alerts/read-all`)를 구현했다(라우트 파일 14 → 17개, 공개 `GET /api/alerts/unread-count` 계획은 폐기, [ADR-041](DECISIONS.md)). 2026-12-03 하드닝 배치로 관리자 변경 요청에 요청 제한(429 `rate_limited`)을 추가했다([ADR-035](DECISIONS.md)). 2026-12-03 관심 회사 전환으로 워크스페이스 라우트 교체(라우트 파일 삭제 3 + 추가 2, 라우트 파일 15 → 14개, 연산은 삭제 3 + 추가 3, [ADR-033](DECISIONS.md)). M3까지 15개 라우트 구현(M3에서 `/api/admin/llm/*` 5개 라우트 파일, 7개 연산 추가). M2까지 10개 라우트 구현(M2에서 `POST /api/admin/master/market-sync` 추가). M1에서 9개 라우트 구현(아래 `구현됨(M1)` 표시). 나머지는 승인된 Phase 1 계약(계획)이다. 모든 라우트는 외부 호출(OpenDART/LLM/Slack)을 수행하지 않으며 요청/응답은 JSON이고 zod로 검증한다.

## 공통 규칙

- 오류 본문(모든 라우트): `{ "error": { "code": string, "message": string } }`, `message`는 한국어.
- 인증: 관리자 세션 쿠키(HttpOnly, SameSite=Strict). 인증이 필요한 라우트에서 세션이 없거나 무효이면 401.
- CSRF(구현됨, ADR-024): `Sec-Fetch-Site`가 `same-origin`이 아니거나(GET은 `none`도 허용) `Origin`이 `APP_BASE_URL`/요청 origin과 다르면 403 `forbidden`. **GET/HEAD가 아닌 모든 요청(로그인/로그아웃 포함)은 `X-Requested-With: fetch` 헤더가 필수이며 없으면 403 `forbidden`.** curl 등 비브라우저 클라이언트도 이 헤더를 붙여야 한다. 앱의 `src/components/api-client.ts`는 모든 요청에 자동으로 붙인다.
- 모든 응답은 `Cache-Control: no-store`. 본문은 `application/json`, 최대 16 KiB, zod 검증 실패는 400 `invalid_input`. 알 수 없는 오류는 500 `internal_error`(상세는 로그에만), 설정 오류는 500 `config_error`.
- 오류 코드(`ApiErrorCode`, `src/server/contracts.ts`): `invalid_input`, `unauthorized`, `forbidden`, `invalid_credentials`, `too_many_attempts`, `server_busy`, `conflict` 등 + 라우트별 코드. 2026-12-03: 워크스페이스 역할 오류 코드 6개(`is_current_peer`, `already_our_company`, `duplicate_peer`, `is_our_company`, `peer_limit_reached`, `not_a_peer`) 삭제, `already_watched`(409), `watchlist_limit_reached`(409), `not_watched`(404) 추가. M3 추가: `model_not_available`(409), `encryption_not_configured`(412). 2026-12-03 추가: `rate_limited`(429, 아래 "요청 제한").
- 요청 제한(2026-12-03, [ADR-035](DECISIONS.md)): 관리자 변경(GET/HEAD가 아닌) 요청은 DB 기반 고정 창 카운터로 제한한다. 모든 `requireAdmin` 보호 변경 라우트에 적용된다.
  - 전역 버킷 `admin.mutation`: 세션과 무관하게 1분당 `ADMIN_MUTATION_RATE_LIMIT_PER_MIN`회(기본 60, 1–100000).
  - 연결 테스트 `POST /api/admin/llm/providers/{provider}/test`는 위에 더해 제공자별 버킷 `llm.connection_test:<provider>`로 1시간당 `LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR`회(기본 10, 제공자마다 따로).
  - 초과 시 429 `rate_limited`, 본문 `{"error":{"code":"rate_limited","message":"요청이 너무 많습니다. 잠시 후 다시 시도하세요."}}`, 헤더 `Retry-After: <초, ≥1>`(창이 끝날 때까지 남은 시간)와 `Cache-Control: no-store`. 로그 `http.rate_limited {bucket, retryAfterSec}`(IP/세션 없음).
  - 판정 순서: 401 → 403(교차 출처/`X-Requested-With` 누락) → 429(`admin.mutation`) → 라우트 검사(예: 제공자 404) → 429(`llm.connection_test:<p>`) → 409/202. 401, 403, GET/HEAD는 횟수에 포함하지 않는다. 연결 테스트의 409 `already_running`은 제공자 버킷에 포함된다. 429이면 작업이 enqueue되지 않는다.
  - 창은 고정 창이라 경계에서 최대 2배 버스트가 가능하다(수용). 로그인/로그아웃은 대상이 아니다(로그인은 별도 throttle, ADR-023).
  - fail closed: 카운터 문장이 실패하면(DB 중단, 테이블 없음) 500 `internal_error`이고 핸들러는 실행되지 않는다. `0005` 마이그레이션을 먼저 적용해야 한다.
  - 비상 해제: `DELETE FROM rate_limit_bucket;`(README "Request limits").
- 페이지네이션: 읽기 모델(RSC)에서 오프셋 방식, 페이지당 50건. 피드 URL 파라미터: `company`(반복), `category`(반복), `amend=1`, `from`, `to`(YYYY-MM-DD KST), `alertOnly=1`, `former=1`, `page`. 알 수 없는 `role` 파라미터(과거 `our|peer`)는 무시되고 정규 URL 리다이렉트로 제거된다(2026-12-03). `parseFeedQuery`/`serializeFeedQuery`는 `src/lib/feed-query.ts`.
- 버전 관리: 없음(Phase 1).
- 깨진 퍼센트 인코딩 경로(2026-12-17, 이슈 #120, [ADR-129](DECISIONS.md)): 페이지·API를 가리지 않고 `src/proxy.ts`가 경로 세그먼트를 디코딩해 보고 `URIError`이면 라우트에 닿기 전에 400을 돌려준다. 응답은 `Content-Type: text/plain; charset=utf-8`, 본문 `잘못된 주소입니다.`(JSON 오류 형식이 아님), `Cache-Control: no-store`, 그리고 CSP(nonce)·`X-Content-Type-Options: nosniff`·`X-Frame-Options: DENY`·`Referrer-Policy`·`Permissions-Policy` 같은 보안 헤더(HSTS는 `APP_BASE_URL`이 https일 때만)다. 쿼리 문자열은 검사하지 않는다(예: `/api/ownership/export?corpCode=%ZZ`는 라우트가 400 `invalid_input`). 정상 인코딩(`%ED%95%9C`, `%25`)은 영향이 없다.
- 읽기 모델은 HTTP API가 아니라 `src/server/queries/*` 서버 함수이며 DTO는 `src/server/contracts.ts`에 정의한다: `getFeed`, `getAlerts`, `getFilingDetail`, `getSource`, `getWorkspace`, `getStatus`, `getBanners`, `getUnreadCount`, `getSession`.

## 엔드포인트

### POST /api/auth/login (구현됨, M1)

- 인증: 없음 (동일 출처 + `X-Requested-With: fetch` 필요)
- 요청: `{username, password}` (strict, 비밀번호 최대 길이 제한)
- 응답: 204 + Set-Cookie (세션 쿠키, `APP_BASE_URL`이 https이면 Secure)
- 에러: 400 `invalid_input`, 401 `invalid_credentials`, 403 `forbidden`(교차 출처 또는 헤더 누락), 429 `too_many_attempts`(+ `Retry-After: 900`), 503 `server_busy`(scrypt 동시 검증 2건 초과, `Retry-After: 5`)
- 제한: `TRUSTED_PROXY_HOPS=0`(기본)이면 IP별 제한 없음, 전역 15분 100회 실패 상한만 적용. ≥1이면 `X-Forwarded-For` 오른쪽에서 N번째 항목 기준 IP별 15분 5회 + 전역 100회([ADR-023](DECISIONS.md)). 해제: `pnpm auth:clear-throttle [--all]`.
- 예시: `curl -X POST -H 'Content-Type: application/json' -H 'X-Requested-With: fetch' --data-binary @"$HOME/login.json" $APP_BASE_URL/api/auth/login` (레포 폴더 밖의 `$HOME/login.json`에 `{"username":"...","password":"..."}`를 담는다)
- 주의: 비밀번호를 명령행 인자로 넘기지 않는다(셸 히스토리와 프로세스 목록에 남는다). `login.json`은 레포 밖에 권한 600(`chmod 600 "$HOME/login.json"`)으로 만들고 사용 후 삭제한다.

### POST /api/auth/logout (구현됨, M1)

- 인증: 세션 없어도 됨(세션이 없으면 no-op). 동일 출처 + `X-Requested-With: fetch` 필요
- 요청: 없음
- 응답: 204 (세션 삭제, 쿠키 제거)
- 에러: 403 `forbidden`
- 예시: 위와 같은 헤더로 POST

### GET /api/auth/session (구현됨, M1)

- 인증: 없음
- 요청: 없음
- 응답: 200 `{authenticated: boolean}`
- 에러: 없음
- 예시: `curl $APP_BASE_URL/api/auth/session` → `{"authenticated":false}`

### GET /api/alerts/unread-count

대체됨 (2026-12-05, [ADR-041](DECISIONS.md)): 읽음 상태는 관리자에게만 보이므로 공개 엔드포인트는 만들지 않았다(구현된 적 없음). 아래 `GET /api/admin/alerts/unread-count`를 사용한다.

### GET /api/admin/companies/search (구현됨, M1)

- 인증: 관리자
- 요청: 쿼리 `q`(trim 후 1–50자), `limit`(1–20, 기본 20)
- 응답: 200 `{items: [{corpCode, corpName, stockCode: string|null, corpCls: 'Y'|'K'|'N'|'E'|null, isListed, isWatched: boolean}]}`(2026-12-03: `membership` 삭제, `isWatched` 추가) — 정확 일치 > 접두 > 포함 순, 상장사 우선. `corpCls`는 M2 전까지 대부분 null.
- 에러: 400 `invalid_input`, 401 `unauthorized`, 403 `forbidden`
- 예시: (구현 후 기록)

### POST /api/admin/workspace/companies (구현됨, 2026-12-03)

- 인증: 관리자 (`X-Requested-With: fetch` 필요)
- 요청: `{corpCode}` (strict, 8자리 숫자)
- 응답: 201 `WorkspaceDTO` (새 멤버십은 `largeHoldingAlert=false`. 같은 트랜잭션에서 `backfill.company` 작업 enqueue, dedupe `backfill:<memberId>`)
- 에러: 400 `invalid_input`, 401, 403, 404 `corp_not_found`, 409 `already_watched`(이미 활성), 409 `watchlist_limit_reached`(활성 11곳 이상. 추가 시에만 검사하며 기존 행은 줄이지 않음), 409 `conflict`(동시성 유니크 경쟁). 검사 순서: 회사 존재 → 이미 활성 → 한도
- 예시: `curl -X POST -H 'Content-Type: application/json' -H 'X-Requested-With: fetch' -b <세션 쿠키> -d '{"corpCode":"00000000"}' $APP_BASE_URL/api/admin/workspace/companies` (값은 예시)

### DELETE /api/admin/workspace/companies/{corpCode} (구현됨, 2026-12-03)

- 인증: 관리자 (`X-Requested-With: fetch` 필요)
- 요청: 경로 `corpCode`(8자리 숫자)
- 응답: 200 `WorkspaceDTO` (이력은 보존, `effective_to`로 종료. 모든 활성 회사를 제외할 수 있다)
- 에러: 400 `invalid_input`, 401, 403, 404 `not_watched`
- 예시: 위와 같은 헤더로 DELETE

### PATCH /api/admin/workspace/companies/{corpCode} (구현됨, 2026-12-03)

- 인증: 관리자 (`X-Requested-With: fetch` 필요, PATCH도 비 GET/HEAD라 CSRF 헤더 대상)
- 요청: `{largeHoldingAlert: boolean}` (strict, 다른 키/비불리언은 400)
- 응답: 200 `WorkspaceDTO` (멱등: 같은 값이면 200이며 쓰기/로그 없음). 변경은 이후 처리되는 공시부터 적용되고 기존 알림은 바뀌지 않는다.
- 에러: 400 `invalid_input`, 401, 403, 404 `not_watched`(활성 멤버십 없음)
- 예시: `{"largeHoldingAlert":true}`

삭제된 라우트(2026-12-03, 호출하면 404): `PUT /api/admin/workspace/our-company`, `POST /api/admin/workspace/peers`, `DELETE /api/admin/workspace/peers/{corpCode}`. 대체됨 (2026-12-03, [ADR-033](DECISIONS.md)). 이전 설계(M1)는 변경 이력 참고.

### POST /api/admin/workspace/seed-demo (구현됨, M1)

- 인증: 관리자 (`X-Requested-With: fetch` 필요)
- 요청: 없음
- 응답: 200 `{workspace: WorkspaceDTO, resolved: [{name, corpCode}](2026-12-03: `role` 없음), unresolved: [{name, reason: 'not_found'|'ambiguous', candidates}]}`
- 에러: 401, 403, 409 `workspace_not_empty`, 412 `master_empty`
- 예시: (구현 후 기록). 시드 이름(모두 동등, 대량보유 알림 꺼짐): 엘앤에프, 에코프로비엠, 포스코퓨처엠, 코스모신소재, 에코프로, LG화학 — 상장사 중 정확한 이름으로 해석.

### POST /api/admin/master/sync (구현됨, M1)

- 인증: 관리자 (`X-Requested-With: fetch` 필요)
- 요청: 없음
- 응답: 202 `{jobId}` (enqueue만, 외부 호출은 워커가 수행)
- 에러: 401, 403, 409 `already_running`(대기/실행 중 `master.sync` 존재)
- 예시: (구현 후 기록)

### POST /api/admin/master/market-sync (구현됨, M2)

- 인증: 관리자 (`X-Requested-With: fetch` 필요)
- 요청: 없음
- 응답: 202 `{jobId}` (`master.market_sync` enqueue만, 웹은 OpenDART를 호출하지 않음. 실행은 워커가 Phase A/B로 수행, ADR-025)
- 에러: 401, 403, 409 `already_running`(대기/실행 중인 `master.market_sync` 존재)
- 예시: `curl -X POST -H 'X-Requested-With: fetch' -H 'Origin: <APP_BASE_URL>' -b <세션 쿠키> <APP_BASE_URL>/api/admin/master/market-sync` → `202 {"jobId": <number>}`

### GET /api/admin/llm/settings (구현됨, M3)

- 인증: 관리자(세션 없으면 401, 교차 출처 403). 변경(비 GET) 요청은 `X-Requested-With: fetch` 필수. 응답은 `Cache-Control: no-store`.
- 요청: 없음
- 응답: 200 `LlmSettingsDTO` = `{activeProvider, activeProviderSource: 'db'|'env', encryptionConfigured, anthropicDefaultModel, providers: {ollama, anthropic, openai}, ollamaModels}`. 제공자별로 `model`(DB 값, null이면 env/기본값), `apiKey`(`isSet`, `last4`, `updatedAt`, `needsReentry`; Ollama는 null), `lastTest`(결과 + 한국어 `errorLabel`), `testJob`(진행 중인 작업)을 포함한다. API 키 평문/암호문은 어디에도 나오지 않는다. 방문자용 읽기 모델 `LlmPublicSettingsDTO`는 제공자/모델만(서버 함수 `getLlmPublicSettings`).
- 에러: 401, 403
- 예시: `curl -H 'X-Requested-With: fetch' --cookie ... $APP_BASE_URL/api/admin/llm/settings`

### PUT /api/admin/llm/settings (구현됨, M3)

- 인증: 관리자(세션 없으면 401, 교차 출처 403). 변경(비 GET) 요청은 `X-Requested-With: fetch` 필수. 응답은 `Cache-Control: no-store`.
- 요청: `{"activeProvider": "none"|"ollama"|"anthropic"|"openai"}` (strict). `mock`은 거부된다.
- 응답: 200 `LlmSettingsDTO`
- 에러: 400 `invalid_input`(`mock` 포함), 401, 403
- 예시: `{"activeProvider":"ollama"}`

### PUT /api/admin/llm/providers/{provider} (구현됨, M3)

- 인증: 관리자(세션 없으면 401, 교차 출처 403). 변경(비 GET) 요청은 `X-Requested-With: fetch` 필수. 응답은 `Cache-Control: no-store`.
- 요청: `{"model": string|null}` (strict, trim, null 또는 빈 문자열이면 env/기본값 사용). 정규식은 `src/lib/llm-settings.ts`(`OLLAMA_MODEL_NAME_RE`, `CLOUD_MODEL_NAME_RE`). 저장 시 `revision`이 올라가고 마지막 테스트 결과가 지워진다.
- 응답: 200 `LlmSettingsDTO`
- 에러: 400 `invalid_input`, 401, 403, 404 `not_found`(알 수 없는 제공자), 409 `model_not_available`(Ollama 모델이 저장된 completion 지원 목록에 없음)
- 예시: `{"model":"qwen3:8b"}`

### PUT /api/admin/llm/providers/{provider}/api-key (구현됨, M3)

- 인증: 관리자(세션 없으면 401, 교차 출처 403). 변경(비 GET) 요청은 `X-Requested-With: fetch` 필수. 응답은 `Cache-Control: no-store`.
- 요청: `{"apiKey": string}` (strict, trim 후 `API_KEY_RE` = 인쇄 가능 ASCII 공백 없음 20~512자). `provider`는 `anthropic`/`openai`. 웹이 AES-256-GCM으로 암호화해 암호문만 저장하고 `jobs`에는 키를 넣지 않는다.
- 응답: 200 `LlmSettingsDTO`(키는 `last4`만)
- 에러: 400 `invalid_input`(Ollama 포함), 401, 403, 404 `not_found`, 412 `encryption_not_configured`(서버에 `APP_ENCRYPTION_KEY` 없음)
- 예시: (실제 키는 문서에 기록하지 않는다)

### DELETE /api/admin/llm/providers/{provider}/api-key (구현됨, M3)

- 인증: 관리자(세션 없으면 401, 교차 출처 403). 변경(비 GET) 요청은 `X-Requested-With: fetch` 필수. 응답은 `Cache-Control: no-store`.
- 요청: 없음
- 응답: 200 `LlmSettingsDTO` (멱등)
- 에러: 400 `invalid_input`(Ollama), 401, 403, 404 `not_found`
- 예시: 위와 같은 헤더로 DELETE

### POST /api/admin/llm/providers/{provider}/test (구현됨, M3)

- 인증: 관리자(세션 없으면 401, 교차 출처 403). 변경(비 GET) 요청은 `X-Requested-With: fetch` 필수. 응답은 `Cache-Control: no-store`.
- 요청: 없음. `llm.connection_test` 작업을 enqueue한다(제공자 행 보장과 enqueue를 한 트랜잭션으로). 웹은 외부 호출을 하지 않는다. 워커가 제공자당 최소 호출 1회를 수행한다(Ollama 60초, 클라우드 30초 타임아웃).
- 응답: 202 `{"jobId": number}`. 결과는 `GET /api/admin/llm/settings`의 `lastTest`로 폴링한다.
- 에러: 401, 403, 404 `not_found`, 409 `already_running`(같은 제공자의 테스트가 진행 중), 429 `rate_limited`(전역 `admin.mutation` 또는 제공자별 `llm.connection_test:<provider>` 버킷 초과, `Retry-After` 포함)
- 예시: 위와 같은 헤더로 POST

### POST /api/admin/llm/models/refresh (구현됨, M3)

- 인증: 관리자(세션 없으면 401, 교차 출처 403). 변경(비 GET) 요청은 `X-Requested-With: fetch` 필수. 응답은 `Cache-Control: no-store`.
- 요청: 없음. `llm.models_refresh` 작업을 enqueue한다. 워커가 env `OLLAMA_BASE_URL`의 `/api/tags`(필요 시 `/api/show`)로 completion 지원 모델만 목록에 저장한다.
- 응답: 202 `{"jobId": number}`
- 에러: 401, 403, 409 `already_running`
- 예시: 위와 같은 헤더로 POST

### POST /api/admin/poll/run-now (구현됨, M6)

- 인증: 관리자 + `X-Requested-With: fetch`
- 요청: 없음(본문은 읽지 않고 무시한다)
- 응답: 202 `{jobId}`(`JobAcceptedResponse`). `poll.run` 작업 1건(`{kind:'manual'}`, dedupe 키 `poll`)과 감사 행 `poll.run_now {jobId}` 1건을 같은 트랜잭션에 쓴다. 로그 `poll.run_now_enqueued {jobId}`.
- 에러(판정 순서): 401 `unauthorized` → 403 `forbidden`(동일 출처 + `X-Requested-With`) → 429 `rate_limited`(`Retry-After`, `admin.mutation` 1회 소비) → 423 `dart_halted`("OpenDART 호출이 중단된 상태라 지금 폴링할 수 없습니다. 중단이 풀린 뒤 다시 시도하세요.") → 409 `already_running`("폴링이 이미 대기 중이거나 실행 중입니다."). 423과 409에서는 작업과 감사 행이 만들어지지 않는다. 만료됐지만 정리 전인 `rate_limited` 중단은 중단 없음으로 본다.
- 동작: 수동 실행은 예정 슬롯을 소비하지 않는다. 예정 폴링이 대기/실행 중이면 409, 수동 작업이 대기/실행 중일 때 예정 슬롯은 다음 틱에 다시 평가된다([ADR-049](DECISIONS.md)). 폴링은 소프트 상한에서 제외되므로 소프트 상한 중에도 실행된다. 외부 호출과 키 접근은 없다.
- 예시: `curl -X POST -H 'X-Requested-With: fetch' $APP_BASE_URL/api/admin/poll/run-now`(관리자 세션 쿠키 필요) → 202 `{"jobId":1}`

### GET /api/admin/alerts/unread-count (구현됨, M4)

- 인증: 관리자 (GET이므로 `X-Requested-With` 불필요, 교차 출처는 403)
- 요청: 없음
- 응답: 200 `{count: number}` — 읽지 않은 알림 전체(이전 관심 회사 알림 포함, 인박스 기본 보기와 같은 범위). 헤더 배지가 60초마다 폴링한다.
- 에러: 401 `unauthorized`, 403 `forbidden`
- 요청 제한: GET이므로 `admin.mutation` 횟수에 포함하지 않는다(폴링이 변경 한도를 소진하지 않는다).
- 예시: 관리자 세션 쿠키로 `curl $APP_BASE_URL/api/admin/alerts/unread-count` → `{"count":3}`

### POST /api/admin/alerts/{id}/read (구현됨, M4)

- 인증: 관리자 + `X-Requested-With: fetch`
- 요청: 경로 `id`는 `^[1-9][0-9]{0,15}$`이며 안전한 정수여야 한다. 본문 없음.
- 응답: 204. 멱등이다: 이미 읽은 알림도 204이고 최초 `read_at`을 유지한다(`COALESCE(read_at, now)`).
- 에러: 400 `invalid_input`(형식 오류 ID), 401 `unauthorized`, 403 `forbidden`, 404 `not_found`(없는 알림), 429 `rate_limited`
- 요청 제한: `admin.mutation` 1회 소비. 판정 순서는 401 → 403 → 429 → 입력 검증(400)/404이므로 400도 1회를 소비한다(기존 관례).
- 로그: `alerts.marked_read {alertId}`. 감사 행은 남기지 않는다(설정 변경이 아니므로, [ADR-041](DECISIONS.md)).
- 예시: `curl -X POST -H 'X-Requested-With: fetch' $APP_BASE_URL/api/admin/alerts/12/read`(관리자 세션 쿠키 필요)

### POST /api/admin/alerts/read-all (구현됨, M4)

- 인증: 관리자 + `X-Requested-With: fetch`
- 요청: 빈 본문, 또는 JSON `{upToId?: number}`(strict, 1 이상의 안전한 정수, 추가 키는 400). 본문이 있으면 `Content-Type: application/json`이 필요하다. 앱의 "모두 읽음" 버튼은 항상 `{upToId: latestAlertId}`를 보낸다(사용자가 본 이후 도착한 알림을 읽음 처리하지 않기 위해).
- 응답: 200 `{updated: number}`(계획의 204에서 변경: 완료 모달이 건수를 표시해야 한다. 구현된 적 없는 계약이라 파괴적 변경이 아니다)
- 에러: 400 `invalid_input`, 401 `unauthorized`, 403 `forbidden`, 429 `rate_limited`
- 요청 제한: `admin.mutation` 1회 소비. 판정 순서 401 → 403 → 429 → 400.
- 동작: `UPDATE alert SET read_at = now WHERE read_at IS NULL [AND id <= upToId]` 한 문장. 로그 `alerts.marked_all_read {count}`.
- 예시: `curl -X POST -H 'X-Requested-With: fetch' -H 'Content-Type: application/json' --data '{"upToId":60}' $APP_BASE_URL/api/admin/alerts/read-all`

### POST /api/admin/system/clear-halt (구현됨, M6)

- 인증: 관리자 + `X-Requested-With: fetch`
- 요청: 없음
- 응답: 204. `config_error` 중단이면 `system_state['dart_halt']`를 지우고(워커가 다음 호출 때 인증키를 다시 확인) 감사 행 `dart_halt.clear {reason, dartStatus, setAt}`을 쓴다. 로그 `system.dart_halt_cleared {dartStatus}`. 활성 중단이 없으면 멱등으로 204이고 쓰기와 감사 행이 없다(로그 `system.clear_halt_noop`).
- 에러(판정 순서): 401 `unauthorized` → 403 `forbidden` → 429 `rate_limited` → 409 `not_config_error`("인증키 설정 오류로 인한 중단만 해제할 수 있습니다. 한도 초과·점검 중단은 자동으로 풀립니다.", 행 불변).
- 보안: 감사 `detail`과 로그에 `dartMessage`와 `keyFingerprint`를 넣지 않는다. `FOR UPDATE`와 조건부 `DELETE`로 동시 호출과 다른 종류의 중단을 보호한다. 외부 호출과 키 접근은 없다.
- 예시: `curl -X POST -H 'X-Requested-With: fetch' $APP_BASE_URL/api/admin/system/clear-halt`(관리자 세션 쿠키 필요) → 204

### POST /api/admin/reports/{reportId}/reindex (구현됨, P2-M2)

- 인증: 관리자 + `X-Requested-With: fetch`
- 요청: 없음(본문은 읽지 않고 무시한다). 경로 `reportId`는 `report.id`(1 이상 정수, 최대 16자리, `Number.MAX_SAFE_INTEGER` 이하)
- 응답: 202 `{jobId}`(`JobAcceptedResponse`). 한 트랜잭션에서 보고서 행을 `FOR UPDATE`로 잠그고 `index_status='queued'`, `error_code=NULL`로 바꾼 뒤 `report.index` 작업 1건(`{reportId}`, dedupe 키 `report-index:{reportId}`)과 감사 행 `report.reindex`(target `rcept_no`, detail `{reportId, from: 이전 error_code, jobId}`) 1건을 쓴다. 이미 만든 청크·임베딩은 남겨 두고 작업이 이어서 처리한다. 로그 `report.reindex_enqueued {reportId, jobId}`. 화면 성공 문구는 `REINDEX_SUCCESS_MESSAGE`('재색인 작업을 등록했습니다. 워커가 곧 실행합니다.').
- 에러(판정 순서): 401 `unauthorized` → 403 `forbidden`(동일 출처 + `X-Requested-With`) → 429 `rate_limited`(`Retry-After`, `admin.mutation` 1회 소비) → 400 `invalid_input`("보고서 ID 는 1 이상의 정수여야 합니다.") → 404 `not_found`("사업보고서를 찾을 수 없습니다.") → 409 `already_indexing`("이 사업보고서는 이미 색인 대기 중이거나 색인 중입니다.", 상태 `queued`/`indexing` 또는 활성 `report-index:{id}` 작업) → 409 `not_retryable`("색인에 실패한 현재 사업보고서만 다시 색인할 수 있습니다 (원문 수집 완료 필요).", 상태 `ready`/`waiting_source`, `is_current=false`, 원문 상태가 `fetched`가 아님). 400·404·409에서는 아무것도 쓰지 않는다.
- 동작: 웹은 작업만 등록하고 임베딩 호출(Ollama)은 워커가 한다. `ready` 보고서는 이 API로 다시 색인하지 않는다(임베딩 모델이 바뀌면 워커 스윕이 다시 임베딩한다).
- 예시: `curl -X POST -H 'X-Requested-With: fetch' $APP_BASE_URL/api/admin/reports/3/reindex`(관리자 세션 쿠키 필요) → 202 `{"jobId":42}`

### POST /api/admin/qa/questions (구현됨, P2-M3)

- 인증: 관리자 + `X-Requested-With: fetch`
- 요청: `Content-Type: application/json`, 16 KB 이하. 본문 `CreateQaQuestionRequest = {reportId: number, question: string}`(zod `.strict()`, 추가 키 거부). `reportId`는 1 이상 정수(`Number.MAX_SAFE_INTEGER` 이하), `question`은 정규화 전 최대 5,000자 문자열. 서버가 `normalizeText`(공백 정리, `src/lib/normalize-text.ts`)로 정리한 뒤 1~500자(`QUESTION_MAX_CHARS`, UTF-16 길이)인지 검사하고 정리한 질문을 저장한다.
- 응답: 202 `{questionId}`(`QaQuestionAcceptedResponse`). 한 트랜잭션에서 보고서 행을 `FOR SHARE`로 잠그고 확인한 뒤 `qa_question`(`queued`) 1행, `qa.answer` 작업 1건(`{questionId}`, dedupe 키 `qa-answer:{questionId}`, 우선순위 20, 자동 재시도 없음), 감사 행 `qa.ask`(target `rcept_no`, detail `{questionId, reportId, jobId}`, 질문 원문 없음) 1건을 쓴다. 로그 `qa.question_enqueued {questionId, reportId, jobId}`. 화면 성공 문구는 `QA_ASK_SUCCESS_MESSAGE`('질문을 등록했습니다. 답변을 생성하는 데 몇 분 걸릴 수 있습니다.').
- 에러(판정 순서): 401 `unauthorized` → 403 `forbidden`(동일 출처 + `X-Requested-With`) → 429 `rate_limited`(`Retry-After`, `admin.mutation` 1회 소비) → 400 `invalid_input`(본문 형식 오류, 또는 "질문은 공백을 제외하고 1~500자여야 합니다.") → 404 `not_found`("사업보고서를 찾을 수 없습니다.") → 409 `report_not_ready`("질의 가능한(색인 완료) 현재 사업보고서가 아닙니다.", `is_current=false` 또는 `index_status<>'ready'`) → 409 `llm_disabled`("LLM 제공자가 꺼져 있어 질문할 수 없습니다. 설정에서 제공자를 선택하세요.", 실제 제공자(DB 설정 > env `LLM_PROVIDER`)가 `none`) → 409 `already_pending`("답변을 생성 중인 질문이 있습니다. 완료된 뒤 다시 질문하세요.", `queued`/`generating` 질문이 전체에서 1건이라도 있음). 동시 요청 경합은 부분 유니크 인덱스 `qa_question_pending_uq` 위반(`23505`)을 같은 409 `already_pending`으로 바꾸며 그 트랜잭션은 아무것도 남기지 않는다. 400·404·409에서는 아무것도 쓰지 않는다.
- 동작: 웹은 질문과 작업을 등록만 하고 질문 임베딩(Ollama `OLLAMA_EMBED_MODEL`)과 생성 호출은 워커가 한다. 워커는 질문당 임베딩 1회, 제공자 호출 최대 1회이며 하루 호출 수는 `QA_DAILY_CAP`(KST, `llm_call.purpose='qa_answer'`)로 제한한다. 결과 상태는 `ready`, `no_evidence`, `validation_failed`, `cap_exceeded`, `failed`(고정 코드) 중 하나다.
- 예시: `curl -X POST -H 'X-Requested-With: fetch' -H 'Content-Type: application/json' -d '{"reportId":3,"question":"주요 제품별 매출 비중은?"}' $APP_BASE_URL/api/admin/qa/questions`(관리자 세션 쿠키 필요) → 202 `{"questionId":7}`

### DELETE /api/admin/qa/questions/{questionId} (구현됨, P2-M3)

- 인증: 관리자 + `X-Requested-With: fetch`
- 요청: 본문 없음. 경로 `questionId`는 `qa_question.id`(1 이상 정수, 최대 16자리, `Number.MAX_SAFE_INTEGER` 이하)
- 응답: 204. 한 트랜잭션에서 질문 행을 `FOR UPDATE`로 잠그고 그 답변 문장의 인용(`citation.owner_type='qa_answer'`)을 지운 뒤 질문을 지운다(`qa_answer`는 CASCADE). `llm_call` 원장 행은 남긴다(일일 상한 집계). 감사 행 `qa.question_delete`(target `rcept_no`, detail `{questionId, reportId, status}`, 질문 원문 없음) 1건. 로그 `qa.question_deleted {questionId}`. 화면 성공 문구는 `QA_DELETE_SUCCESS_MESSAGE`('질문을 삭제했습니다.').
- 에러(판정 순서): 401 → 403 → 429 `rate_limited` → 400 `invalid_input`("질문 ID 는 1 이상의 정수여야 합니다.") → 404 `not_found`("질문을 찾을 수 없습니다.") → 409 `question_pending`("답변을 생성 중인 질문은 삭제할 수 없습니다. 완료된 뒤 삭제하세요.", 상태 `generating`). 400·404·409에서는 아무것도 쓰지 않는다.
- 동작: `queued` 질문도 지울 수 있다. 등록된 `qa.answer` 작업은 클레임할 행이 없어 외부 호출 없이 끝난다.
- 예시: `curl -X DELETE -H 'X-Requested-With: fetch' $APP_BASE_URL/api/admin/qa/questions/7` → 204

## 페이지 라우트 (HTTP API가 아닌 서버 렌더링 페이지)

### GET /filings/{rceptNo}/source (구현됨, M5)

- 인증: 없음(공개, ADR-012, P9). 관리자와 방문자에게 같은 내용.
- 요청: 경로 `rceptNo`는 14자리 숫자. 쿼리 `cite`(인용 id, `^\d{1,18}$`)와 `file`(파일 이름 허용 목록 `^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$`, `..` 불가)은 선택이며 잘못된 값은 오류 없이 무시한다.
- 응답: HTML(RSC). `cite`가 유효하면 인용된 파일의 문단(M6부터 최대 1500문단/250,000자의 인용 문단 주변 창, [ADR-050](DECISIONS.md))과 하나의 `<mark id="quote">`, 없으면 첫 파일을 처음부터. 미수집이면 상태 문구와 DART 링크. 항상 "출처: 금융감독원 DART". 보안 헤더(CSP nonce, `frame-ancestors 'none'`, `Cache-Control: private, no-store`).
- 에러: 형식이 틀린 `rceptNo`나 저장되지 않은 공시는 404.
- 예시: `/filings/20260313000741/source?cite=5`

### GET /qa (구현됨, P2-M4)

- 인증: 없음(공개, D1). 질문 이력은 관리자와 방문자에게 같은 내용이다.
- 요청: 쿼리 `page`(1부터, `^\d{1,6}$`, 1..10,000으로 맞춤)만 쓴다. 빈 값, 잘못된 값, 알 수 없는 파라미터, 1페이지의 `page=1`은 정규 URL(`/qa` 또는 `/qa?page=N`)로 리다이렉트한다(`src/lib/qa-query.ts`).
- 응답: HTML(RSC). `getQaQuestions({page})`로 최신 질문(`id DESC`)부터 20건, 상태 라벨, 회사·사업연도, 등록 시각(KST), 상세 링크. 범위를 넘은 페이지는 "이 페이지에 질문이 없습니다"와 첫 페이지 링크.
- 관리자 전용 부분: 목록 위 질문 폼(`getQaAskState()`는 관리자일 때만 호출하며 폼에는 화면에 필요한 스칼라 값만 넘긴다)과 각 행의 삭제 버튼(`generating` 제외). 폼과 버튼은 기존 `POST /api/admin/qa/questions`, `DELETE /api/admin/qa/questions/{questionId}`를 호출한다. 방문자 HTML과 RSC 페이로드에는 보고서 선택지, 대기 질문 id, 호출 수가 없다.
- 폴링: 이 페이지에 대기 중(`queued`/`generating`) 질문이 있거나 관리자에게 대기 질문이 있으면 클라이언트가 5초마다 `router.refresh()`로 다시 읽고, 대기 질문이 없어지면 멈춘다(새 JSON 라우트 없음). 상태 변화는 `aria-live="polite"` 영역으로도 알린다.

### GET /qa/{questionId} (구현됨, P2-M4)

- 인증: 없음(공개, D1). 관리자에게만 진단 정보(오류 라벨·코드, 토큰, 사용한 발췌 수, 입력 글자 수, 버린 문장/인용, 작업 시작 시각)를 더 보여 준다(`getQaQuestion(id, {includeAdminDetails: session.isAdmin})`, 방문자는 `admin = null`).
- 요청: 경로 `questionId`는 `^\d{1,16}$`이고 안전한 양의 정수여야 한다.
- 응답: HTML(RSC). 질문, 상태 배지, 상태별 본문(`ready`: "AI 생성 답변" 라벨, 문장, 숫자 불일치 경고, 일부 제외 안내, "인용 n 원문 보기" 링크 `/filings/{rceptNo}/source?cite={id}`, 제공자·모델·생성 시각(KST), "출처: 금융감독원 DART" / `no_evidence`: 고정 안내 / `validation_failed`·`cap_exceeded`·`failed`: 고정 설명, 오류 코드 없음). 문서 제목은 `질문 {id}`(질문 텍스트는 넣지 않음).
- 폴링: 대기 중이면 `GET /qa`와 같은 방식으로 5초마다 다시 읽고 끝난 상태가 되면 멈춘다. 처음부터 끝난 질문이면 폴링하지 않는다.
- 에러: 형식이 틀린 id나 없는 질문은 404.
- 예시: `/qa/12`

P2-M1(2026-12-10)도 새 JSON API 라우트와 페이지 라우트를 추가하지 않는다. 내부 RSC 읽기 모델 DTO만 추가했다(아래 `PipelineStatusDTO`).

새 JSON API 라우트는 M5에 없다(요약은 RSC가 DB를 읽고 요약 재생성 버튼/라우트는 P4에 따라 만들지 않았다).

### POST /api/admin/financials/refresh (구현됨, P3-M1)

- 인증: 관리자 + 동일 출처 + `X-Requested-With: fetch`
- 요청: 없음(본문은 읽지 않는다)
- 응답: 202 `{jobId}`(`JobAcceptedResponse`). 큐 `fin.bulk_load` 작업 1건을 payload `{reason: 'manual', requestedAt: <ISO>}`로 등록한다. 성공 메시지 상수 `FIN_REFRESH_SUCCESS_MESSAGE`("재무 데이터 갱신 작업을 등록했습니다. 워커가 곧 실행합니다."). `Cache-Control: no-store`.
- 에러(판정 순서): 401 `unauthorized` → 403 `forbidden` → 429 `rate_limited`(`Retry-After`, `requireAdmin`) → 412 `master_empty`("회사 마스터가 비어 있습니다. 마스터 동기화 후 다시 시도하세요.", `stock_code`가 있는 `corp` 행 없음) → 409 `already_running`("재무 데이터 적재가 이미 대기 중이거나 실행 중입니다.", 디듀프 키 `fin.bulk_load` 적중). 412와 409에서는 작업이 만들어지지 않는다.
- 동작: 423(중단)과 감사 행은 없다([ADR-095](DECISIONS.md)). 워커가 중단·소프트 상한 게이트를 처리한다. 수동 작업은 최신 두 회계연도(`L`, `L−1`)를 나이와 무관하게 한 번 다시 받고 미완료 연도는 커서부터 이어서 한다([ADR-091](DECISIONS.md)). 이 라우트 자체는 외부 호출을 하지 않는다. 동시에 여러 번 호출해도 부분 유니크 인덱스로 작업은 하나다.
- 예시: `curl -X POST -H 'X-Requested-With: fetch' $APP_BASE_URL/api/admin/financials/refresh`(관리자 세션 쿠키 필요) → 202 `{"jobId":1}`

### POST /api/admin/financials/full-statements (구현됨, P3-M3)

- 인증: 관리자 + 동일 출처 + `X-Requested-With: fetch`
- 요청: JSON 본문 `{"corpCode": "<8자리 숫자>"}`(엄격, 다른 필드는 400)
- 응답: 202 `{jobId}`(`JobAcceptedResponse`). 큐 `fin.fetch_full` 작업 1건을 payload `{corpCode, reason: 'manual', requestedAt: <ISO>}`로 등록한다. 성공 메시지 상수 `FIN_FULL_FETCH_SUCCESS_MESSAGE`("전체 재무제표 조회 작업을 등록했습니다. 워커가 곧 실행합니다."). `Cache-Control: no-store`.
- 에러(판정 순서): 401 `unauthorized` → 403 `forbidden` → 429 `rate_limited`(`Retry-After`, `requireAdmin`) → 400 `invalid_input`(본문 형식) → 404 `corp_not_found`(`FIN_FULL_FETCH_NOT_FOUND_MESSAGE`: `corp`에 해당 코드가 없거나 `stock_code`가 없음) → 409 `already_running`(`FIN_FULL_FETCH_ALREADY_RUNNING_MESSAGE`: 디듀프 키 `fin.fetch_full:<corpCode>` 적중). 404와 409에서는 작업이 만들어지지 않는다.
- 동작: 423(중단)과 `admin_audit_log` 행은 없다([ADR-105](DECISIONS.md)). 관심 회사 여부와 무관하게 상장사면 조회할 수 있고, 그 회사의 5개 회계연도 × 보고서 11011 × CFS·OFS(최대 10회)를 다시 받는다([ADR-104](DECISIONS.md)). 이 라우트 자체는 외부 호출을 하지 않으며 워커가 중단·소프트 상한 게이트를 처리한다. 동시에 여러 번 호출해도 부분 유니크 인덱스로 회사당 활성 작업은 하나다.
- 예시: `curl -X POST -H 'X-Requested-With: fetch' -H 'Content-Type: application/json' -d '{"corpCode":"00126380"}' $APP_BASE_URL/api/admin/financials/full-statements`(관리자 세션 쿠키 필요) → 202 `{"jobId":1}`

### POST /api/admin/ownership/refresh (구현됨, P4-M1)

- 인증: 관리자 + 동일 출처 + `X-Requested-With: fetch`
- 요청: JSON 본문 `{"corpCode":"NNNNNNNN"}`(8자리 숫자, `corpCodeBodySchema` strict, 추가 키는 400)
- 응답: 202 `{jobId}`(`JobAcceptedResponse`). 큐 `ownership.refresh` 작업 1건을 payload `{corpCode, reason: 'manual', requestedAt: <ISO>}`로 등록한다. `Cache-Control: no-store`. 성공 메시지 상수 `OWNERSHIP_REFRESH_SUCCESS_MESSAGE`는 라우트가 쓰지 않고 P4-M2의 `OwnershipRefreshButton`(`/ownership/{corpCode}`)이 대화상자에 보인다.
- 에러(판정 순서): 401 `unauthorized` → 403 `forbidden` → 429 `rate_limited`(`Retry-After`, `requireAdmin`) → 400 `invalid_input` → 404 `not_watched`(활성 `workspace_member` 행이 없는 회사: 관심 회사가 아니거나 이전 관심 회사, `OWNERSHIP_REFRESH_NOT_WATCHED_MESSAGE`) → 409 `already_running`(디듀프 키 `ownership.refresh:{corpCode}` 적중, `OWNERSHIP_REFRESH_ALREADY_RUNNING_MESSAGE`). 404와 409에서는 작업이 만들어지지 않는다.
- 동작: 423(중단)과 감사 행은 없다. 워커가 중단·소프트 상한 게이트를 처리하고, 보류된 수동 요청은 해제 뒤 스케줄러가 같은 요청 시각으로 다시 등록해 이어 한다([ADR-123](DECISIONS.md)). 이 라우트 자체는 OpenDART를 호출하지 않는다(테스트로 확인: 외부 `fetch` 0회, 원장 0행). 동시에 여러 번 호출해도 부분 유니크 인덱스로 작업은 회사당 하나다(8개 병렬 요청 → 202 1개, 409 7개). 로그 `ownership.enqueued`. `OWNERSHIP_ENABLED=false`여도 이 라우트와 핸들러는 동작한다.
- 대체됨 (2026-12-17, [ADR-123](DECISIONS.md)): ~~기능 기록 인수 기준 P4-8의 409 코드명 `already_active`~~ 구현·결정은 `already_running`이다(재무 갱신 라우트와 같은 코드).
- 예시: `curl -X POST -H 'X-Requested-With: fetch' -H 'Content-Type: application/json' -d '{"corpCode":"00126380"}' $APP_BASE_URL/api/admin/ownership/refresh`(관리자 세션 쿠키 필요) → 202 `{"jobId":1}`

### GET /api/compare/companies/search (구현됨, P3-M2)

- 인증: 없음(방문자 허용, 세션 쿠키를 읽지 않는다). 동일 출처 검사만 한다(`assertSameOrigin`, GET은 `Sec-Fetch-Site: none` 허용). `X-Requested-With`는 필요 없다. 요청 제한은 없다(이월 Q5, [ADR-100](DECISIONS.md)).
- 요청(쿼리): `q`(문자열, trim 후 1–50자, 필수), `limit`(정수 1–20, 기본 20). 관리자 검색과 같은 zod 스키마다.
- 응답: 200 `CompanySearchResponse` = `{items: CompanySearchItem[]}`. 항목 필드 `corpCode`, `corpName`, `stockCode`, `corpCls`, `isListed`, `isWatched`. 사업보고서(`reprt_code='11011'`) 재무 행(`fin_key_account`)이 1개 이상 있는 회사만 나오고 정렬은 관리자 검색과 같다. `Cache-Control: no-store`.
- 에러: 400 `invalid_input`(관리자 라우트와 같은 한국어 메시지, 입력을 되돌려 보여주지 않음), 403 `forbidden`(교차 출처 브라우저 요청), 500 `internal_error`. 401은 없다. 쓰기와 외부 호출은 없다.
- 주의: `Origin`/`Sec-Fetch-Site`가 없는 비브라우저 클라이언트는 동일 출처 검사를 통과한다. 남용 방지는 프록시/WAF에 맡긴다. 1~2자 검색은 `corp` 순차 스캔이다(개발 DB 측정 34~84 ms).
- 예시: `curl "$APP_BASE_URL/api/compare/companies/search?q=삼성전&limit=5"` → `{"items":[{"corpCode":"…","corpName":"…","stockCode":"…","corpCls":"Y","isListed":true,"isWatched":false}]}`

### GET /api/compare/export (구현됨, P3-M4)

- 인증: 없음(방문자 허용, 세션 쿠키를 읽지 않는다). 동일 출처 검사만 한다(`assertSameOrigin`, GET은 `Sec-Fetch-Site: none` 허용). `X-Requested-With`는 필요 없다. 요청 제한은 없다(프록시/WAF, [ADR-100](DECISIONS.md), [ADR-108](DECISIONS.md)). GET만 내보낸다.
- 요청(쿼리): `a`, `b`(8자리 숫자 `corp_code`), `basis`(`auto`|`cfs`|`ofs`, 기본 `auto`, 알 수 없으면 `auto`). `unit`과 `metric`은 받지만 무시한다(CSV는 항상 정확한 값). 같은 회사를 두 번 고를 수 없다.
- 응답: 200 CSV 본문(`text/csv; charset=utf-8`).
  - 헤더: `Content-Disposition: attachment; filename="compare-{a}[-{b}]-{basis}.csv"`(ASCII, 검증된 8자리 코드와 `basis`로만 만든다), `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
  - 본문: UTF-8 BOM(`EF BB BF`) + CRLF 줄바꿈(마지막 줄 뒤에도) + RFC 4180 따옴표. 12열 헤더 `사업연도,구분,회사,기준,결산일,통화,지표 그룹,지표,값,단위,비고,출처`. 줄 순서는 21개 지표 행 순서, 각 행 안에서는 최근 연도부터 회사 A, 회사 B, 그리고 최근 연도의 `차이 (A − B)`.
  - 값(`값`, `단위`): 금액은 보고 통화의 정확한 정수(`원` 또는 `USD` 같은 통화 코드), 비율·증감률은 소수 첫째 자리(`%`, 차이 열은 `%p`). 전환·빈 셀은 값을 비우고 `비고`에 사유(`흑자전환`, `데이터 없음` 등). `출처`는 DART 뷰어 절대 URL. `corp_code`·`rcept_no` 열은 없다.
  - 수식 방어: 텍스트 셀 첫 글자가 `=`, `+`, `-`, `@`, 탭, CR이면 `'`를 앞에 붙인다(숫자 셀은 접두 없음, 음수 포함). 엑셀에서 이 `'`가 그대로 보인다.
- 에러: 400 `invalid_input`(`회사 코드 형식이 올바르지 않습니다 (8자리 숫자).`, `같은 회사를 두 번 선택할 수 없습니다.`, `내려받을 재무 비교 표가 없습니다.`), 403 `forbidden`(교차 출처 브라우저 요청, 기존 JSON 오류 본문), 405(GET 외 메서드), 500 `internal_error`. 401은 없다.
- 부작용: 없음(작업·원장·`llm_call` 행 생성과 외부 호출 없음). 읽기는 `getCompare`의 `REPEATABLE READ READ ONLY` 스냅샷 한 번이며 `/compare` 한 번 렌더와 비용이 같다.
- 예시: `curl -OJ "$APP_BASE_URL/api/compare/export?a=00126380&b=00164779&basis=cfs"` → `compare-00126380-00164779-cfs.csv`

### GET /compare (구현됨, P3-M2, 서버 렌더링 페이지)

- 인증: 없음(공개 읽기 전용). 관리자 세션이 있고 적재 기간이 없을 때만 `/status` 링크 안내가 추가된다.
- 쿼리: `a`, `b`(8자리 숫자 `corp_code`), `unit`(`eok`|`mil`|`won`, 기본 `eok`), `basis`(`auto`|`cfs`|`ofs`, 기본 `auto`), `metric`(추세 차트 지표, 18개 중 하나, 기본 `revenue`, P3-M4). 알 수 없는 `unit`/`basis`/`metric`은 기본값으로 처리한다.
- 응답: 항상 200 HTML. 잘못된 `a`/`b`, 같은 회사, 없는 회사, 데이터 없는 회사는 슬롯별 인라인 안내이고 나머지 회사 표는 그대로 나온다. 정규화 리다이렉트와 5xx는 없다([ADR-096](DECISIONS.md)).
- 부작용: 없음(작업·원장·`llm_call` 행 생성과 외부 호출 없음). 읽기는 `REPEATABLE READ READ ONLY` 스냅샷 한 번이다([ADR-099](DECISIONS.md)).
- P3-M4: 비교 표 구역에 "CSV 내려받기 (정확한 금액)" 링크(`GET /api/compare/export`)와 `metric` 지표의 SVG 추세 차트 구역을 둔다([ADR-108](DECISIONS.md), [ADR-109](DECISIONS.md)). 차트는 `showTable`일 때만 그리며 직렬화 순서는 `a, b, unit, basis, metric`(기본값 생략)이다.
- 예시: `/compare?a=00126380&b=00164779&unit=eok&basis=auto`, `/compare?a=00126380&b=00164779&metric=debt_ratio`

### GET /compare/statements (구현됨, P3-M3, 서버 렌더링 페이지)

- 인증: 없음(공개 읽기 전용). 관리자 세션이 있으면 회사별 "전체 재무제표 불러오기" 버튼과 "최근 조회 오류" 라벨이 추가된다. 방문자 HTML·RSC에는 이 컨트롤, 경로 문자열, 오류 분류가 없다([ADR-047](DECISIONS.md)).
- 쿼리: `a`, `b`(8자리 숫자 `corp_code`), `year`(5개 연도 창 안의 4자리, 아니면 기본 연도), `sj`(`bs`|`pl`|`cf`, 기본 `bs`, `pl`은 손익계산서와 포괄손익계산서를 합친 탭), `unit`(`eok`|`mil`|`won`, 기본 `eok`), `basis`(`auto`|`cfs`|`ofs`, 기본 `auto`). 알 수 없는 `year`/`sj`/`unit`/`basis`는 안내 없이 기본값으로 처리한다. 기본 연도는 선택한 회사 중 하나라도 유효 기준에서 저장된 `ok` 스냅숏이 있는 가장 최근 창 연도이고 없으면 최신 회계연도 `L`이다.
- 응답: 항상 200 HTML. 잘못된 `a`/`b`, 같은 회사, 없는 회사는 인라인 안내이고 정규화 리다이렉트와 5xx는 없다([ADR-096](DECISIONS.md)). 회사별 상태 카드(불러옴 / 아직 없음 / DART 자료 없음 / 실패 / 다른 기준만 있음, 대기 중이면 5초 폴링), 단위·기준 폼, 탭·연도 링크, 같은 표준 `account_id`끼리 정렬한 표 하나와 회사별 "표준 계정 코드 없음" 본문, 열마다 출처 링크, "출처: 금융감독원 DART"([ADR-106](DECISIONS.md)). 자본변동표는 보이지 않는다.
- 부작용: 없음(작업·원장·`llm_call` 행 생성과 외부 호출 없음, `fin_raw_statement` 미조회). 읽기는 `REPEATABLE READ READ ONLY` 스냅숏 한 번이다.
- 예시: `/compare/statements?a=00126380&b=00164779&year=2025&sj=pl&unit=eok&basis=auto`

### GET /ownership (구현됨, P4-M2, 서버 렌더링 페이지)

- 인증: 없음(공개 읽기 전용). 관리자 세션이 있으면 빈 행에 "상세 화면에서 지금 갱신할 수 있습니다." 안내만 추가된다. 목록에는 관리자 컨트롤이 없다. 방문자 HTML·RSC에 관리자 컨트롤·경로 문자열·오류 분류가 없다([ADR-047](DECISIONS.md)).
- 요청: 쿼리 파라미터 없음.
- 응답: 항상 200 HTML. 관심 회사를 관심 목록 순서로 한 행씩 보인다: 최대주주 그룹 지분율(최신 `ok` `hyslr` 보고의 보고된 합계 행, 없으면 `—`와 사유), 기준일, 최근 1년(365일, KST) 5% 보고 건수, 최근 5% 보고일, 상태("갱신 중" 배지). 데이터가 없는 회사는 한 줄 안내이고, 데이터가 있는 이전 관심 회사는 "이전 관심 회사" 표(최대 50)에 보인다. 관심 회사가 없으면 안내. "출처: 금융감독원 DART"([ADR-124](DECISIONS.md)).
- 에러: 없음(5xx 없음). 대기 작업이 있으면 `OwnershipPoller`가 5초마다 `router.refresh()`로 다시 읽는다.
- 부작용: 없음(작업·원장·`llm_call` 행 생성과 외부 호출 없음). 읽기는 `REPEATABLE READ READ ONLY` 스냅숏 한 번이다.

### GET /ownership/{corpCode} (구현됨, P4-M2, 서버 렌더링 페이지)

- 인증: 없음(공개 읽기 전용). 관리자 세션이고 활성 관심 회사이면 "지금 갱신" 버튼(기존 `POST /api/admin/ownership/refresh`, 202 → 대화상자, 409 → 새로고침)이 추가된다. 이전 관심 회사에는 관리자에게도 버튼이 없다. 방문자 HTML·RSC에는 버튼·경로 문자열·오류 분류가 없다.
- 요청: 경로 `corpCode`(8자리 숫자). 쿼리 파라미터 없음.
- 응답: 항상 200 HTML. 형식이 틀린 코드, 없는 회사, 관심 회사가 아니고 데이터도 없는 회사는 인라인 안내와 "← 지분 현황으로" 링크이며 `notFound()`·5xx는 없다. 정상이면 머리(회사명, 종목코드, 이전 관심 회사 배지, 마지막 갱신 KST), 구획 3개: 최대주주 현황(기간별 요약, 보고별 보유자 표와 합계 행, 최대주주 변동 내역), 5% 대량보유 보고(보유자별 최신 보고, 타임라인 최대 300건과 안내), 주식 수 이력. 지분율은 구획마다 기준 라벨이 따로 있고 서로 합산하지 않는다. 출처 공시 링크(저장된 공시는 `/filings/{rceptNo}`, 아니면 DART 뷰어), "출처: 금융감독원 DART".
- 에러: 없음. 깨진 퍼센트 인코딩 경로(예: `/ownership/%E0%A4%A`)는 Next.js가 페이지 실행 전에 HTTP 500을 내며 기존 `/filings/…`·`/qa/…`와 같은 기존 동작이다(후속 작업).
- 부작용: 없음(쓰기·외부 호출 없음, `REPEATABLE READ READ ONLY` 스냅숏 한 번).
- 예시: `/ownership/00126380`
- P4-M3 추가([ADR-125](DECISIONS.md), [ADR-126](DECISIONS.md)): 최대주주 구획의 기간별 요약 표 바로 뒤에 SVG 추세 차트 한 개(보고된 기말 합계 지분율 한 계열, 데이터 없는 연도는 틈)와 머리의 "CSV 내려받기" 링크(`GET /api/ownership/export`, 내보낼 행이 있을 때만)가 추가됐다. 차트·링크 모두 방문자와 관리자에게 같다.

### GET /api/health (구현됨, 이슈 #120)

- 인증: 없음(공개). DB·env·세션을 읽지 않는 활동성 확인이다. 프록시를 거치므로 보안 헤더가 붙는다. compose 웹 헬스체크가 쓴다([아키텍처](ARCHITECTURE.md)의 "로컬 Docker Compose 배포").
- 요청: GET, 본문·쿼리 없음.
- 응답: 200 `{"status":"ok"}`, `Cache-Control: no-store`. 버전·시각 같은 다른 필드는 없다.
- 에러: 정의된 오류 코드 없음. 서버가 응답하지 못하면 헬스체크가 실패한다.
- 예시: `curl http://127.0.0.1:3000/api/health` → `{"status":"ok"}`

### GET /api/ownership/export (구현됨, P4-M3)

- 인증: 없음(방문자 허용, 세션 쿠키를 읽지 않는다). 동일 출처 검사만 한다(`assertSameOrigin`, GET은 `Sec-Fetch-Site: none` 허용). `X-Requested-With`는 필요 없다. 요청 제한은 없다(프록시/WAF, [ADR-100](DECISIONS.md), [ADR-108](DECISIONS.md)). GET만 내보낸다.
- 요청(쿼리): `corpCode`(8자리 숫자, 필수).
- 응답: 200 CSV 본문(`text/csv; charset=utf-8`).
  - 헤더: `Content-Disposition: attachment; filename="ownership-{corpCode}-{YYYYMMDD}.csv"`(ASCII, 날짜는 읽기 스냅숏의 KST 기준일), `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
  - 본문: UTF-8 BOM + CRLF 줄바꿈(마지막 줄 뒤에도) + RFC 4180 따옴표. 13열 머리글 `구획,사업연도,결산 기준일,보고·변동일,이름·구분,관계,주식 종류,보고 구분,항목,값,단위,비고,출처`. 긴 형식(한 줄에 값 하나). 구획 순서와 줄: `최대주주 현황`(보유자 행마다 기초·기말 주식 수와 지분율 4줄, 합계 행은 `보고 구분`이 `합계 행`), `최대주주 변동`(행마다 소유 주식 수·지분율 2줄), `5% 대량보유`(화면과 같은 병합 순서·300건 상한, 수치 행마다 보유 주식 수·증감·보유 비율·증감 4줄, 수치 없는 D001 메타 행은 비고에 사유 한 줄, 잘리면 구획 끝에 비고 `가장 최근 300건만 표시합니다` 한 줄), `주식 수`(행마다 6개 항목 6줄).
  - 값(`값`, `단위`): 저장된 정확한 문자열(주식 수는 정수, 지분율은 보고된 소수 자릿수, 단위 `주`·`%`·`%p`). `NULL`·빈 값은 값과 단위가 모두 비며 0이 아니다. `출처`는 DART 뷰어 절대 URL이다. `corp_code`·`rcept_no` 열은 없다. 방문자와 관리자의 본문이 같다.
  - 수식 방어: ADR-108과 같다. 텍스트 셀 첫 글자가 `=`, `+`, `-`, `@`, 탭, CR이면 `'`를 앞에 붙인다(숫자 셀은 접두 없음). 보고된 `-` 한 글자 비고도 `'-`가 된다.
- 에러: 400 `invalid_input`(`회사 코드 형식이 올바르지 않습니다 (8자리 숫자).`: 없음·형식 오류), 403 `forbidden`(교차 출처 브라우저 요청), 404 `not_found`(`내려받을 지분 데이터가 없습니다.`: 알 수 없는 회사, 화면이 `ok`가 아닌 회사, 내보낼 행이 0), 405(GET 외 메서드), 500 `internal_error`. 401은 없다. 깨진 퍼센트 인코딩 값은 깨끗한 400이다.
- 부작용: 없음(쓰기·작업·원장·`llm_call` 행 생성과 외부 호출 없음). 읽기는 `getOwnershipDetail`의 `REPEATABLE READ READ ONLY` 스냅숏 한 번이다.
- 예시: `curl -OJ "$APP_BASE_URL/api/ownership/export?corpCode=00126380"` → `ownership-00126380-{YYYYMMDD}.csv`

## 읽기 모델 DTO (요약)

- P4-M3 추가([ADR-127](DECISIONS.md)): `AlertDTO.ownershipHref: string | null`과 `FilingDetailDTO.ownershipHref: string | null`(최상위 필드, `FeedItemDTO` 불변). `/ownership/{corpCode}` 상세 화면이 `ok`로 열리는 회사(`corp` 행이 있고 활성 관심 회사이거나 지분 출처 상태·정기보고서 데이터가 있음)에만 `/ownership/{corpCode}`, 아니면 `null`이다. 알림 목록 쿼리 문장 수는 그대로다(`ownershipAvailableSql` 열을 인라인).
- P3-M2 비교 읽기 모델(`src/server/queries/compare.ts` `getCompare(query, db?)`, DTO·뷰 타입은 `src/lib/compare-metrics.ts`에 있고 `src/server/contracts.ts`가 재노출): `CompareDataDTO`(연도 창, 회사별 열·사실값(금액은 정확성을 위해 십진 문자열), 빠른 선택)를 `buildCompareTable`이 `CompareTableView`(열, 21개 행, 안내, 각주, 산식, 출처)로 바꾼다. 셀은 `value`·`transition`·`empty`(사유와 `srLabel`) 중 하나이며(P3-M4: 값 셀에 `exact`(정확한 정수 또는 소수 첫째 자리 문자열)와 `measure`(`amount`|`percent`|`percent_point`)가 추가되어 화면·CSV·차트가 같은 값을 쓴다, 비파괴 추가) RSC 경계를 넘는 값은 문자열·불리언·`null`뿐이다. `fin_load_period.failures`는 읽지 않는다([ADR-047](DECISIONS.md)).
- P3-M1 상태 읽기 모델 추가(`src/server/contracts.ts`, `src/server/queries/status.ts` `readFinBulkStatus`, 비파괴 추가 필드): `StatusDTO.finBulk: FinBulkStatusDTO = {job: 'queued'|'running'|null, periods: FinBulkPeriodDTO[]}`(`bsnsYear` 내림차순). `FinBulkPeriodDTO = {bsnsYear, reprtCode, status: FinLoadStatus, stopReason: FinStopReason|null, corpCount, lastCompletedAt, lastAttemptAt, batchesFailed, failures}`. `status`는 `running|paused|completed|failed`(`FIN_LOAD_STATUS_LABELS`), `stopReason`은 7개 코드(`FIN_STOP_REASON_LABELS`). `failures`는 방문자에게 `null`이다(쿼리가 jsonb 열을 선택하지 않는다). 관리자에게는 최근 순 `FinBulkFailureDTO = {firstCorpCode, lastCorpCode, size, errorClass, dartStatus, errorLabel, failedAt}` 최대 50건이다. 집계(`corpCount`, 상태, 마지막 완료 시각, 실패 배치 수)는 공개이고 corp_code 범위와 오류 분류는 관리자 전용이다([ADR-093](DECISIONS.md), [ADR-095](DECISIONS.md)).

- `FeedItemDTO` = `{rceptNo, corpCode, corpName, isFormer: boolean, category, categoryLabel, isAlertCategory, reportNm, isAmendment, originalRceptNo|null, rceptDt, flrNm, hasAlert, isBackfill, dartViewerUrl}`(M2 구현: `reportNmDetail`, 시장 `corpCls` 등 추가 필드는 `src/server/contracts.ts`가 기준). `dartViewerUrl` = `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=<rcept_no>`(G11 확인)
- 피드 필터 `former=1`은 종료된 관심 회사("이전 관심 회사") 포함(ADR-030 의미 유지, 역할 필터는 ADR-033으로 삭제). `FeedCompanyDTO.role`도 `isFormer`로 바뀌었다. `AlertDTO.roleAtDetection`, `FilingDetailDTO.alert.roleAtDetection`, `CompanyStatusDTO.role`은 삭제되었다. `getFeed`는 빈 상태용 회사별 `lastSuccessAt`도 반환(AC13). 쿼리 구현 `src/server/queries/feed.ts`, URL 파싱 `src/lib/feed-query.ts`, 카테고리 라벨 `src/lib/categories.ts`
- `getFeed(q) → {items, page, pageSize: 50, total}`
- `getAlerts({page, unreadOnly}, {includeReadState}) → {items: AlertDTO[], page, pageSize: 50, total, unreadCount: number|null, latestAlertId: number|null}`(M4 구현, `src/server/queries/alerts.ts`). 정렬 `created_at DESC, id DESC`, 이전 관심 회사 알림을 항상 포함하고(`isFormer`, `former` 필드는 삭제됨) `unreadOnly`는 `includeReadState`(관리자)일 때만 적용한다. 방문자(`includeReadState=false`)에게는 서버에서 `readAt`과 `unreadCount`를 `null`로 만들며 `?unread=1`은 정규 URL `/`로 리다이렉트된다. `summaryStatus`는 M5 전까지 `null`. URL 파싱은 `src/lib/alerts-query.ts`(`parseAlertsQuery`, `serializeAlertsQuery`, `alertsHref`).
- `getUnreadCount() → number`(M4, 같은 파일, 읽지 않은 알림 전체).
- 읽음 변경 함수 `markAlertRead`, `markAllAlertsRead`는 `src/server/alerts.ts`에 있다(`queries/` 밖이라 UI가 임포트할 수 없다. UI는 위 라우트를 `api-client`로 호출한다).
- `getFilingDetail(rceptNo, {includeReadState}) → {filing, alert|null, summary|null, original|null}`(M4 구현, `src/server/queries/filing.ts`). 저장된 모든 공시에 동작하고(알림 대상이 아니어도) 형식 오류나 없는 `rceptNo`는 `null`(페이지는 404). `alert`는 `{id, createdAt, readAt}`이며 방문자에게 `readAt`은 `null`. `original`은 원공시가 저장된 경우에만 `{rceptNo, reportNm, rceptDt}`. `summary`는 M5 전까지 항상 `null`(사용자 결정 D6). 요약 형태(M5 예정)는 `{status, label, bullets:[{text, citations:[{id, fileName, paraId, quote}]}], provider, modelUsed, promptVersion, generatedAt}`
- M5 DTO 추가([ADR-046](DECISIONS.md)): `FilingDetailDTO.summary`는 `filing_summary` 행이 없으면 `null`(P3), 있으면 `SummaryDTO = {status, label, bullets: [{text, citations: CitationDTO[]}](ready일 때만, 아니면 []), provider, modelUsed, promptVersion, generatedAt(ready일 때만 ISO, 아니면 null), truncated: boolean, partial: boolean, sourceStatus: SourceStatus|null}`이며 `CitationDTO = {id, fileName, paraId, quote}`. `output_raw`의 원문 텍스트는 어떤 DTO에도 없다. `AlertDTO.summaryStatus`는 요약 행이 없으면 `null`, 있으면 `SummaryStatus`다(알림함 배지). 새 상수: `SUMMARY_PARTIAL_NOTICE`, `SUMMARY_TRUNCATED_NOTICE`, `SOURCE_ATTRIBUTION`, `SOURCE_STATUS_LABELS`, `SOURCE_NOT_FETCHED_LABEL`(기존 `SUMMARY_STATUS_LABELS`, `AI_SUMMARY_LABEL` 유지).
대체됨 (2026-12-10, M5): ~~`getSource(rceptNo, citationId?) → {files:[{fileName, paragraphs}], highlight|null, status}`~~
- `getSource(rceptNo, {file?, cite?}) → SourceDTO | null`(M5 구현, `src/server/queries/source.ts`). `rceptNo`는 14자리 숫자가 아니거나 공시가 없으면 `null`(페이지는 404). `SourceDTO = {rceptNo, corpName, reportNm, status: SourceStatus|null, files: [{fileName, seq, paragraphCount}], selectedFile: string|null, paragraphs: [{paraId, kind, text}], highlight: {fileName, paraId, charStart, charEnd, citationId}|null, dartViewerUrl}`. `status`가 `null`이면 `filing_document` 행이 없는 것이다. `cite`(숫자 ≤18자리)가 이 `rcept_no`의 `summary_bullet` 인용이면 그 파일이 선택되고, 문단이 있고 `0 ≤ charStart < charEnd ≤ text.length`일 때만 `highlight`가 채워진다. 다른 공시의 인용이나 잘못된 `cite`는 오류 없이 하이라이트 없음이다. `cite`가 없으면 `file`(허용 목록 정규식 + 존재해야 함), 그것도 없으면 `seq`가 첫 파일. `paragraphs`는 상태가 `fetched`일 때 선택된 파일의 것만(P7). 웹은 DB만 읽는다(DART/LLM 호출 0).
- M6 상태 읽기 모델([ADR-047](DECISIONS.md), `src/server/queries/status.ts`): `getStatus({ includeAdminDetails }, db?)`와 `getBanners({ includeAdminDetails }, db?)`는 인자가 없으면 **방문자 형태**(안전한 기본값)다. 방문자에게는 쿼리 계층에서 `halt.dartMessage`, `companies[].lastErrorClass`/`lastDartStatus`/`lastErrorLabel`을 `null`로, `slack.recentIssues`를 `[]`로 비운다(쿼리도 실행하지 않음). 집계, 건강 배지, 중단 `reason`/`until`/`dartStatus`/`message`는 공개. 새 필드: `StatusDTO.adminDetails: boolean`, `StatusDTO.pipeline = {documents: Record<SourceStatus, number>, summaries: Record<SummaryStatus, number>, zipStoredBytes: number, zipStoredCount: number}`(모든 키 0으로 채움, ZIP은 `zip_bytes IS NOT NULL`만 `zip_size`로 합산), `CompanyStatusDTO.lastErrorLabel: string|null`(`pollErrorLabel`, 모르는 코드는 `기타 오류 (<code>)`). 새 상수: `BANNER_AUDIENCE`, `POLL_STALE_MESSAGE`, `POLL_STALE_NO_SUCCESS_DETAIL`, `DOCUMENT_PIPELINE_STATUS_LABELS`, `SUMMARY_PIPELINE_STATUS_LABELS`, `DOCUMENT_STATUS_KEYS`, `SUMMARY_STATUS_KEYS`, `ADMIN_DETAILS_HIDDEN_NOTICE`, `RUN_NOW_SUCCESS_MESSAGE`, `CLEAR_HALT_SUCCESS_MESSAGE`, `SOURCE_TRUNCATED_NOTICE`. 배너 `poll_stale`([ADR-048](DECISIONS.md))이 계산되고 `master_missing`/`workspace_unconfigured`/`slack_disabled`는 관리자에게만 반환된다. 위 M4의 "상태 페이지는 공개라서 이 섹션도 방문자에게 보인다" 중 `recentIssues`는 대체됨 (2026-12-10, ADR-047).
- P2-M1 상태 읽기 모델 추가(`src/server/contracts.ts`, `src/server/queries/status.ts`, 비파괴 추가 필드): `StatusDTO.pipeline`(`PipelineStatusDTO`)에 `reports: Record<ReportIndexStatus, number>`(현재 버전 `is_current` 행의 색인 상태별 건수, 모든 키 `waiting_source`, `queued`, `indexing`, `ready`, `failed`를 0으로 채움)와 `reportsSuperseded: number`(`is_current = false` 행 수)가 추가되었다. 새 상수 `REPORT_INDEX_STATUS_KEYS`, `REPORT_INDEX_STATUS_LABELS`(`원문 대기`, `색인 대기`, `색인 중`, `질의 가능`, `실패`), 타입 `ReportIndexStatus`. 집계만 담고 회사, `rcept_no`, 오류 코드는 없으며 방문자와 관리자에게 같은 값을 반환한다(ADR-047 호환). 기존 `pipeline.documents`와 `zipStoredBytes`/`zipStoredCount`는 이제 보고서 문서도 포함한다. P2-M1은 `waiting_source`, `queued`, `failed`만 채우고 `indexing`, `ready`는 P2-M2에서 쓴다. 스키마 `REPORT_INDEX_STATUSES`와의 동기화는 `tests/unit/reports/index-status-parity.test.ts`가 지킨다.
- P2-M2 상태 읽기 모델 추가(비파괴 추가 필드): `PipelineStatusDTO.reportChunks: number`(현재 버전 `ready` 보고서의 `chunk_count` 합계 = 질의 가능 청크 수), `PipelineStatusDTO.reportIndexProgress: {embedded: number, total: number}`(현재 `indexing` 보고서에서 목표 모델(`indexing` 동안의 `report.embed_model`)로 임베딩된 청크 수와 전체 청크 수, 없으면 `{0, 0}`. 모델 변경 재임베딩 중 이전 모델 벡터는 세지 않는다). 둘 다 건수만이라 방문자에게도 공개된다(ADR-047). `StatusDTO.reportIndexFailures: ReportIndexFailureDTO[] | null`은 관리자(`includeAdminDetails`)에게만 채우고 방문자에게는 `null`이다(빈 배열이 아니며 쿼리도 실행하지 않는다). `ReportIndexFailureDTO = {reportId, rceptNo, corpName, fiscalPeriod, errorCode, errorLabel, failedAt(ISO, report.updated_at), retryable(원문 fetched)}`, 현재 버전 `failed` 보고서를 `updated_at DESC` 순으로 최대 50건. 새 상수·함수: `REPORT_INDEX_ERROR_LABELS`(`embedding_unavailable`, `embedding_model_missing`, `embedding_invalid_response`, `no_text`, `index_interrupted`), `reportIndexErrorLabel(code)`(라벨이 없는 원문 수집 실패 코드는 코드 그대로), `REINDEX_SUCCESS_MESSAGE`, 타입 `ReportIndexErrorCode`. `ApiErrorCode`에 `already_indexing`, `not_retryable` 추가.
- M6 뷰어 읽기 모델([ADR-050](DECISIONS.md)): `SourceDTO.paragraphWindow = {truncated: boolean, shown: number, total: number}`가 추가되었다(비파괴, 상태가 `fetched`가 아니면 `{false, 0, 0}`). `paragraphs`는 인용 문단(없으면 파일 시작)을 포함한 연속 창이며 최대 1500문단/250,000자다. 새 `getSourceTitle(rceptNo) → {reportNm} | null`(`generateMetadata`용, `filing` 한 행). `getAlerts`는 연결을 직접 얻으면 `REPEATABLE READ READ ONLY` 트랜잭션에서 4개 문장을 순차 실행해 목록, `total`, `latestAlertId`, `unreadCount`가 같은 스냅샷이다(출력 형태 불변).
- `getWorkspace() → {companies: Member[], history: Member[], isConfigured, companyLimit}` (`isConfigured` = 활성 회사 ≥1, `companyLimit` = 11, 활성 회사는 `effective_from, id` 순). `Member` = `{memberId, corpCode, corpName, stockCode, corpCls, largeHoldingAlert, effectiveFrom, effectiveTo, backfillStatus, backfillCompletedAt}`. 계약 상수(`src/server/contracts.ts`): `WATCHLIST_LIMIT=11`, `FORMER_WATCH_LABEL='이전 관심 회사'`, `LARGE_HOLDING_ALERT_LABELS={on:'대량보유 알림 켜짐', off:'대량보유 알림 꺼짐'}`, 요청 타입 `LargeHoldingAlertRequest`. 삭제: `Role`, `FeedRole`, `ROLE_LABELS`, `FEED_ROLE_LABELS`, `PEER_LIMIT`.
- `getStatus()` → 회사별 폴링 상태, 오늘 DART 호출 수, soft cap, halt, LLM 호출 수/상한/제공자, 마스터 마지막 동기화, 시장 구분 마지막 갱신(`marketLastSyncAt`)과 미확인 상장사 수(`marketUnknownListedCount`)와 오류 코드(`MARKET_SYNC_ERROR_CODES`), 회사별 `lastErrorClass`, Slack 활성 여부, 배너 목록. M4: `StatusDTO.slack = {enabled: boolean|null, reportedAt: string|null, counts: Record<DeliveryStatus, number>, recentIssues: [{alertId, rceptNo, corpName, reportNm, status: 'unknown'|'failed', lastError, lastErrorLabel, updatedAt}]}`(최대 10건, 최신순). `enabled`가 `null`이면 워커가 한 번도 보고하지 않은 것이다("워커 보고 없음"). `slackEnabled`는 `slack.enabled`와 같다. 상태 페이지는 공개라서 이 섹션도 방문자에게 보인다(수용, 프로젝트 현황의 이월 항목 참고)

- P2-M3 사업보고서 Q&A 읽기 모델(`src/server/queries/qa.ts`, 화면은 P2-M4에서 구현: `GET /qa`, `GET /qa/{questionId}`). 질문·답변은 모두에게 공개한다(D1). 진단 열(`error_class`, 토큰, `input_chars`, `context_chunks`, 버린 수, `started_at`)은 `includeAdminDetails`일 때만 별도 문장으로 읽고 방문자에게는 `admin = null`이다(ADR-047, 방문자 SQL에는 나타나지 않는다). `output_raw`는 어떤 웹 쿼리도 읽지 않는다.
  - `getQaQuestions({page}, db?) → QaHistoryPage = {items: QaQuestionSummaryDTO[], page, pageSize: 20, total}`. 정렬 `id DESC`. `QaQuestionSummaryDTO = {id, reportId, corpCode, corpName, fiscalPeriod, rceptNo, question, status: QaQuestionStatus, label(QA_STATUS_LABELS), createdAt(ISO), completedAt(ISO|null)}`.
  - `getQaQuestion(id, {includeAdminDetails}, db?) → QaQuestionDTO | null`. 요약 DTO에 `statements: QaStatementDTO[]`(`ready`일 때만, seq 순. `{text, numberWarning, citations: CitationDTO[]}`, 인용은 id 순. 원문 링크는 `/filings/{rceptNo}/source?cite={id}`), `partial`(`ready`이고 버린 문장·인용이 있음), `noEvidence`, `provider`, `modelUsed`, `promptVersion`, `generatedAt`(`ready`일 때 `completed_at`), `admin: QaAdminDetailsDTO|null = {errorCode, errorLabel, inputTokens, outputTokens, contextChunks, inputChars, droppedCitations, droppedStatements, startedAt}`을 더한다.
  - `getQaAskState(db?) → QaAskStateDTO = {reports: QaReportOptionDTO[], providerEnabled, pendingQuestionId|null, callsToday, dailyCap}`(관리자 페이지 전용). `QaReportOptionDTO = {reportId, corpCode, corpName, fiscalPeriod, rceptNo, indexStatus, askable(현재 버전 && ready), isFormer}`, 현재 버전만 회사명 → 사업연도 최신 순.
  - 상수: `QA_STATUS_LABELS`(queued·generating '답변 생성 중', ready '답변 완료', no_evidence '근거를 찾지 못함', validation_failed '답변 검증 실패', cap_exceeded 'Q&A 일일 한도 초과', failed '답변 실패'), `QA_ERROR_LABELS`/`qaErrorLabel(code)`(Q&A 코드 → LLM 오류 코드 → '기타 오류 (<code>)'), `QA_NO_EVIDENCE_MESSAGE`, `QA_PARTIAL_NOTICE`, `QA_NUMBER_WARNING_LABEL`, `AI_ANSWER_LABEL`, `QA_ASK_SUCCESS_MESSAGE`, `QA_DELETE_SUCCESS_MESSAGE`, `QA_PAGE_SIZE`(20), `QUESTION_MAX_CHARS`(500). `ApiErrorCode`에 `report_not_ready`, `llm_disabled`, `already_pending`, `question_pending` 추가.
  - `StatusDTO`(비파괴 추가와 의미 변경): `qaCallsToday`(오늘(KST) `purpose='qa_answer'` 호출 수)와 `qaDailyCap`(`QA_DAILY_CAP`) 추가, 공개 집계. **`llmCallsToday`는 P2-M3부터 `purpose='filing_summary'`만 센다**(`LLM_DAILY_CAP`과 같은 기준). Q&A 호출이 생기기 전에는 값이 같다. P2-M4부터 `/status`는 이 값을 "오늘 요약 LLM 호출"로, `qaCallsToday`/`qaDailyCap`을 "오늘 Q&A 호출" 카드로 보여 준다.
  - 원문 뷰어(`getSource`): `cite`는 이 공시(`rcept_no`)의 `summary_bullet` 또는 `qa_answer` 인용이면 하이라이트한다(P2-M3). 다른 공시의 인용은 여전히 오류 없이 무시한다.

## 변경 이력

| 날짜       | 변경                                |
| ---------- | ----------------------------------- |
| 2026-12-01 | 승인된 Phase 1 계약 최초 기록(계획) |
| 2026-12-02 | M1: 9개 라우트 구현(auth 3, 회사 검색, 우리 회사, 경쟁사 추가/제거, 데모 시드, 마스터 동기화). `X-Requested-With: fetch` 필수, 429 `Retry-After`, 503 `server_busy` 추가. 검색 응답에 `corpCls` 추가 |
| 2026-12-02 | M2: `POST /api/admin/master/market-sync` 추가(202/409). 피드 읽기 모델 구현, `getStatus`에 시장 구분 필드 추가 |
| 2026-12-02 | M3: `/api/admin/llm/*` 7개 연산 추가(설정 GET/PUT, 모델 PUT, API 키 PUT/DELETE, 연결 테스트 POST, 모델 목록 새로고침 POST). `ApiErrorCode`에 `model_not_available`(409), `encryption_not_configured`(412) 추가. `getStatus`의 `llmProvider`는 유효 제공자(DB > env), `llmProviderSource` 추가 |
| 2026-12-03 | 관심 회사 전환(ADR-033, 파괴적 변경): `POST /api/admin/workspace/companies`, `DELETE`/`PATCH /api/admin/workspace/companies/{corpCode}` 추가. `PUT .../our-company`, `POST .../peers`, `DELETE .../peers/{corpCode}` 삭제(404). 역할 오류 코드 6개 삭제, `already_watched`/`watchlist_limit_reached`/`not_watched` 추가. 검색 응답 `membership` → `isWatched`. `WorkspaceDTO` `{our, peers, history, isConfigured, peerLimit}` → `{companies, history, isConfigured, companyLimit}`, `Member.role` → `largeHoldingAlert`, 피드/회사 DTO `role` → `isFormer`, 피드 `role` 파라미터 삭제(무시), `roleAtDetection`/`CompanyStatusDTO.role` 삭제, 데모 시드 `resolved`에서 `role` 삭제 |
| 2026-12-03 | 하드닝 배치: 관리자 변경 요청 요청 제한 추가(순수 추가). `ApiErrorCode`에 `rate_limited`(429) 추가, `Retry-After` 헤더, 판정 순서 401 → 403 → 429, 연결 테스트 제공자별 버킷. 신규 env `ADMIN_MUTATION_RATE_LIMIT_PER_MIN`, `LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR`. 로그인 예시를 `$HOME/login.json`(레포 밖)로 변경 |
| 2026-12-05 | M4: 관리자 알림 라우트 3개 추가(`GET unread-count` 200 `{count}`, `POST {id}/read` 204, `POST read-all` 200 `{updated}`). 공개 `GET /api/alerts/unread-count` 계획 폐기(구현된 적 없음, ADR-041). 읽기 모델 변경: `AlertsQuery`에서 `former` 삭제, `AlertsPage`에 `latestAlertId`와 nullable `unreadCount`, `StatusDTO.slack` 추가, `getFilingDetail`/`getAlerts`에 `includeReadState`. 라우트 파일 14 → 17. 신규 `ApiErrorCode` 없음 |
| 2026-12-10 | M5: 새 JSON 라우트 없음. 새 페이지 `GET /filings/{rceptNo}/source`(공개). 읽기 모델: `SummaryDTO`에 `truncated`, `partial`, `sourceStatus` 추가(비파괴, 추가 필드), `AlertDTO.summaryStatus`가 채워짐, `SourceDTO`가 계획 형태에서 위 형태로 확정(구현된 적 없어 비파괴), `getFilingDetail.summary`가 더 이상 항상 `null`이 아님, 새 상수 5개 |
| 2026-12-10 | M6: `POST /api/admin/poll/run-now`(202/409/423)와 `POST /api/admin/system/clear-halt`(204/409) 구현(라우트 파일 17 → 19개, ADR-049). 읽기 모델: `getStatus`/`getBanners`가 `{includeAdminDetails}`를 받고 기본값은 방문자 형태(항목별 진단은 관리자 전용으로 **축소**, ADR-047), `StatusDTO.adminDetails`/`pipeline`와 `CompanyStatusDTO.lastErrorLabel` 추가, `poll_stale` 배너와 배너 공개 범위, `SourceDTO.paragraphWindow`와 `getSourceTitle`(ADR-050). 마이그레이션 `0006`은 인덱스만 바꾸므로 API에 영향이 없다 |
| 2026-12-10 | P2-M1: 새 JSON 라우트·페이지 없음. 읽기 모델: `PipelineStatusDTO`에 `reports`와 `reportsSuperseded` 추가(비파괴), `ReportIndexStatus` 관련 상수 3개 추가. 기존 `pipeline.documents`, ZIP 합계는 보고서 문서를 포함하도록 의미가 넓어졌다. 새 내부 큐 `report.discover`(HTTP 아님) |
| 2026-12-10 | P2-M2: `POST /api/admin/reports/{reportId}/reindex`(202/400/404/409) 구현(라우트 파일 19 → 20개). `ApiErrorCode`에 `already_indexing`, `not_retryable` 추가. 읽기 모델: `PipelineStatusDTO.reportChunks`/`reportIndexProgress`(공개), `StatusDTO.reportIndexFailures`(관리자 전용, 방문자 `null`) 추가(비파괴). 새 내부 큐 `report.index`(HTTP 아님) |
| 2026-12-11 | P2-M3: `POST /api/admin/qa/questions`(202/400/404/409)와 `DELETE /api/admin/qa/questions/{questionId}`(204/400/404/409) 구현(라우트 파일 20 → 22개). `ApiErrorCode`에 `report_not_ready`, `llm_disabled`, `already_pending`, `question_pending` 추가. 읽기 모델 `getQaQuestions`/`getQaQuestion`/`getQaAskState`와 Q&A DTO 추가(방문자는 `admin=null`). `StatusDTO.qaCallsToday`/`qaDailyCap` 추가, `llmCallsToday`는 요약 호출만 센다(의미 변경). 원문 뷰어 `cite`가 `qa_answer` 인용도 받는다. 새 내부 큐 `qa.answer`(HTTP 아님), 새 env `QA_DAILY_CAP` |
| 2026-12-12 | P2-M4: 새 JSON 라우트 없음(라우트 파일 22개 그대로). 새 페이지 `GET /qa`(공개, 관리자에게만 질문 폼·삭제 버튼)와 `GET /qa/{questionId}`(공개, 관리자에게만 진단 정보). 대기 중 질문은 `router.refresh()` 5초 폴링으로 갱신한다. `/status` 카드 "오늘 LLM 호출"을 "오늘 요약 LLM 호출"로 바꾸고 "오늘 Q&A 호출" 카드를 추가했다(DTO 변경 없음) |
| 2026-12-15 | P3-M1: `POST /api/admin/financials/refresh`(202/409/412) 구현(라우트 파일 22 → 23개, [ADR-095](DECISIONS.md)). 읽기 모델: `StatusDTO.finBulk` 추가(비파괴). 새 내부 큐 `fin.bulk_load`(HTTP 아님) |
| 2026-12-15 | P3-M2: 공개 `GET /api/compare/companies/search`(200/400/403) 구현(라우트 파일 23 → 24개, 첫 공개 JSON 데이터 라우트, [ADR-100](DECISIONS.md)). 새 페이지 `GET /compare`(공개). 읽기 모델 `getCompare`와 비교 DTO 추가(비파괴) |
| 2026-12-16 | P3-M3: 관리자 `POST /api/admin/financials/full-statements`(202/400/404/409) 구현(라우트 파일 24 → 25개, [ADR-105](DECISIONS.md)). 새 페이지 `GET /compare/statements`(공개, [ADR-106](DECISIONS.md)). 읽기 모델 `getFullStatements`와 전체 재무제표 뷰 DTO 추가(비파괴). 새 내부 큐 `fin.fetch_full`(HTTP 아님) |
| 2026-12-16 | P3-M4: 공개 `GET /api/compare/export`(200 CSV/400/403) 구현(라우트 파일 25 → 26개, [ADR-108](DECISIONS.md)). `GET /compare`에 쿼리 `metric`(18개, 기본 `revenue`)과 추세 차트 추가(비파괴, [ADR-109](DECISIONS.md)). `CompareCell` 값 셀에 `exact`·`measure` 추가(비파괴). `GET /compare/statements`: `FullStatementSnapshotDTO.rejectedCount`와 안내 코드 `fraction_rejected`(비파괴, [ADR-112](DECISIONS.md)). OpenDART 클라이언트: `fnlttSinglAcntAll`의 `000` + `list` 없음은 `DartInvalidResponseError`(내부 동작 변경, [ADR-111](DECISIONS.md)) |
| 2026-12-17 | P4-M1: 관리자 `POST /api/admin/ownership/refresh`(202/400/404/409) 구현(라우트 파일 26 → 27개, [ADR-123](DECISIONS.md)). 읽기 모델: `StatusDTO.ownership`(`OwnershipStatusDTO`: `job`, `run`, `sources`(항상 5개, 고정 순서), `failures`(관리자 전용, 최대 50건, 방문자 `null`)) 추가(비파괴). 새 내부 큐 `ownership.refresh`(HTTP 아님). `ownership_run`의 `pendingManual`은 DTO에 노출하지 않는다 |
| 2026-12-17 | P4-M2: 새 JSON 라우트 없음(라우트 파일 27개 그대로, 기존 `POST /api/admin/ownership/refresh` 계약 불변). 새 공개 페이지 `GET /ownership`, `GET /ownership/{corpCode}`(관리자에게만 상세의 "지금 갱신" 버튼, 잘못된 코드도 HTTP 200 인라인 안내, [ADR-124](DECISIONS.md)). 내비게이션에 "지분 현황" 추가 |
| 2026-12-17 | P4-M3: 공개 `GET /api/ownership/export`(200 CSV/400/403/404) 구현(라우트 파일 27 → 28개, [ADR-126](DECISIONS.md)). `AlertDTO.ownershipHref`·`FilingDetailDTO.ownershipHref` 추가(비파괴, [ADR-127](DECISIONS.md)). `GET /ownership/{corpCode}`에 추세 차트와 CSV 링크 추가(비파괴, [ADR-125](DECISIONS.md)). 기존 라우트 계약 불변 |
| 2026-12-17 | 이슈 #120: 공개 `GET /api/health`(200 `{"status":"ok"}`) 추가(라우트 파일 28 → 29개, [ADR-129](DECISIONS.md)). 프록시가 깨진 퍼센트 인코딩 경로에 평문 400을 반환(이전에는 500이 날 수 있었음, [ADR-129](DECISIONS.md)). `AlertDTO.isFormer`·`FilingDetailDTO.isFormer`는 구성원 이력이 있고 현재 관심 회사가 아닐 때만 `true`(모양 불변, [ADR-130](DECISIONS.md)) |
