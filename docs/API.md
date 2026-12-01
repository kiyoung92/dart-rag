# API 명세

최종 수정: 2026-12-01

상태: 승인된 Phase 1 계약(계획). 아직 구현되지 않았다. 모든 라우트는 외부 호출(OpenDART/LLM/Slack)을 수행하지 않으며 요청/응답은 JSON이고 zod로 검증한다.

## 공통 규칙

- 오류 본문(모든 라우트): `{ "error": { "code": string, "message": string } }`, `message`는 한국어.
- 인증: 관리자 세션 쿠키(HttpOnly, SameSite=Strict). 인증이 필요한 라우트에서 세션이 없거나 무효이면 401, `Origin`/`Sec-Fetch-Site`가 동일 출처가 아니면 403.
- 페이지네이션: 읽기 모델(RSC)에서 오프셋 방식, 페이지당 50건. 피드 URL 파라미터: `company`(반복), `role`(`our|peer`), `category`(반복), `amend=1`, `from`, `to`(YYYY-MM-DD KST), `alertOnly=1`, `former=1`, `page`. `parseFeedQuery`/`serializeFeedQuery`는 `src/lib/feed-query.ts`.
- 버전 관리: 없음(Phase 1).
- 읽기 모델은 HTTP API가 아니라 `src/server/queries/*` 서버 함수이며 DTO는 `src/server/contracts.ts`에 정의한다: `getFeed`, `getAlerts`, `getFilingDetail`, `getSource`, `getWorkspace`, `getStatus`, `getBanners`, `getUnreadCount`, `getSession`.

## 엔드포인트

### POST /api/auth/login

- 인증: 없음
- 요청: `{username, password}`
- 응답: 204 + Set-Cookie
- 에러: 400 `invalid_input`, 401 `invalid_credentials`, 429 `too_many_attempts` (IP 해시당 15분 5회 실패)
- 예시: (구현 후 기록)

### POST /api/auth/logout

- 인증: 세션(없으면 no-op)
- 요청: 없음
- 응답: 204
- 에러: 없음
- 예시: (구현 후 기록)

### GET /api/auth/session

- 인증: 없음
- 요청: 없음
- 응답: 200 `{authenticated: boolean}`
- 에러: 없음
- 예시: (구현 후 기록)

### GET /api/alerts/unread-count

- 인증: 없음
- 요청: 없음
- 응답: 200 `{count: number}`
- 에러: 없음
- 예시: (구현 후 기록)

### GET /api/admin/companies/search

- 인증: 관리자
- 요청: 쿼리 `q`(1–50자), `limit`(≤20)
- 응답: 200 `{items: [{corpCode, corpName, stockCode: string|null, isListed, membership: 'our'|'peer'|null}]}`
- 에러: 400, 401, 403
- 예시: (구현 후 기록)

### PUT /api/admin/workspace/our-company

- 인증: 관리자
- 요청: `{corpCode}`
- 응답: 200 `WorkspaceDTO` (기존 우리 회사 회원 자격을 원자적으로 종료, AC32)
- 에러: 404 `corp_not_found`, 409 `is_current_peer`, 409 `already_our_company`
- 예시: (구현 후 기록)

### POST /api/admin/workspace/peers

- 인증: 관리자
- 요청: `{corpCode}`
- 응답: 201 `WorkspaceDTO` (백필 enqueue)
- 에러: 404 `corp_not_found`, 409 `duplicate_peer`, 409 `is_our_company`, 409 `peer_limit_reached`
- 예시: (구현 후 기록)

### DELETE /api/admin/workspace/peers/{corpCode}

- 인증: 관리자
- 요청: 없음
- 응답: 200 `WorkspaceDTO`
- 에러: 404 `not_a_peer`
- 예시: (구현 후 기록)

### POST /api/admin/workspace/seed-demo

- 인증: 관리자
- 요청: 없음
- 응답: 200 `{workspace: WorkspaceDTO, resolved: [{name, corpCode}], unresolved: [{name, reason: 'not_found'|'ambiguous', candidates}]}`
- 에러: 409 `workspace_not_empty`, 412 `master_empty`
- 예시: (구현 후 기록). 시드 이름: 엘앤에프(우리), 에코프로비엠, 포스코퓨처엠, 코스모신소재, 에코프로, LG화학 — 상장사 중 정확한 이름으로 해석.

### POST /api/admin/master/sync

- 인증: 관리자
- 요청: 없음
- 응답: 202 `{jobId}` (enqueue만)
- 에러: 409 `already_running`
- 예시: (구현 후 기록)

### POST /api/admin/poll/run-now

- 인증: 관리자
- 요청: 없음
- 응답: 202 `{jobId}`
- 에러: 409 `already_running`, 423 `dart_halted`
- 예시: (구현 후 기록)

### POST /api/admin/alerts/{id}/read

- 인증: 관리자
- 요청: 없음
- 응답: 204
- 에러: 404
- 예시: (구현 후 기록)

### POST /api/admin/alerts/read-all

- 인증: 관리자
- 요청: 없음
- 응답: 204
- 에러: 없음
- 예시: (구현 후 기록)

### POST /api/admin/system/clear-halt

- 인증: 관리자
- 요청: 없음
- 응답: 204 (`config_error`만 해제, 워커가 다음 호출 시 재확인)
- 에러: 409 `not_config_error`
- 예시: (구현 후 기록)

## 읽기 모델 DTO (요약)

- `FeedItemDTO` = `{rceptNo, corpCode, corpName, role: 'our'|'peer'|'former', category, categoryLabel, isAlertCategory, reportNm, isAmendment, originalRceptNo|null, rceptDt, flrNm, hasAlert, isBackfill, dartViewerUrl}`
- `getFeed(q) → {items, page, pageSize: 50, total}`
- `getAlerts({page, unreadOnly, former}) → {items: AlertDTO[], total, unreadCount}`
- `getFilingDetail(rceptNo) → {filing, alert|null, summary|null, original|null}` — 요약은 `{status, label, bullets:[{text, citations:[{id, fileName, paraId, quote}]}], provider, modelUsed, promptVersion, generatedAt}`
- `getSource(rceptNo, citationId?) → {files:[{fileName, paragraphs}], highlight|null, status}`
- `getWorkspace() → {our, peers, history, isConfigured}`
- `getStatus()` → 회사별 폴링 상태, 오늘 DART 호출 수, soft cap, halt, LLM 호출 수/상한/제공자, 마스터 마지막 동기화, Slack 활성 여부, 배너 목록

## 변경 이력

| 날짜       | 변경                                |
| ---------- | ----------------------------------- |
| 2026-12-01 | 승인된 Phase 1 계약 최초 기록(계획) |
