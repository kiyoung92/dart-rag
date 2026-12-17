# 테스트 전략

최종 수정: 2026-12-17

상태: Phase 1(M0–M6) 테스트 구현 완료(2026-12-10, 단위 1233 / 통합 1656 / E2E 632). 최초 기록: M0 테스트 인프라 + M1 단위/통합/E2E 테스트 구현됨. 아래 검증 매트릭스의 M2 이후 테스트는 계획이며, 매트릭스의 파일명은 계획값으로 M1 실제 파일과 다를 수 있다(아래 M1 표 참고).

## 테스트 종류와 도구

| 종류         | 도구                                                       | 위치                   | 명령어                  | 명명 규칙   |
| ------------ | ---------------------------------------------------------- | ---------------------- | ----------------------- | ----------- |
| 단위         | Vitest                                                     | `tests/unit/**`        | `pnpm test`             | `*.test.ts` |
| 통합         | Vitest + 실제 Postgres 테스트 DB(`dart_api_test`, compose) | `tests/integration/**` | `pnpm test:integration` | `*.test.ts` |
| E2E / 접근성 | Playwright + `@axe-core/playwright`                        | `tests/e2e/**`         | `pnpm test:e2e`         | `*.spec.ts` |
| 컨테이너 스모크(로컬 전용) | bash + Docker Compose | `tests/docker/smoke.sh` | `pnpm test:docker` | `smoke.sh` |

공통 원칙: 가짜 OpenDART/Slack HTTP 서버, 주입 `fetch`/시계, `LLM_PROVIDER=mock`(테스트 전용)으로 실제 외부 호출을 하지 않는다. 지원 코드는 `tests/support/*`, 픽스처는 `tests/fixtures/*`(키 없는 스파이크 산출물에서 선별). E2E 웹 서버는 `next build && next start` + 워커 + 가짜 서버.

### 검증 매트릭스 (AC → 테스트)

| 인수 기준        | 증거 유형         | 테스트                                                                                                                          |
| ---------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| AC1              | 통합(성능)        | `tests/integration/master/company-search.test.ts` (합성 10만 회사, 200 쿼리, p95 < 500ms, 정렬)                                 |
| AC2              | 통합              | `tests/integration/master/master-sync.test.ts`                                                                                  |
| AC3              | 통합 + E2E        | `tests/integration/workspace/workspace-rules.test.ts`(추가/제외/설정/한도 11/동시성), `tests/integration/auth/admin-routes.test.ts`, `tests/e2e/settings.spec.ts` |
| AC4              | 통합              | `tests/integration/ingestion/backfill.test.ts`                                                                                  |
| AC5              | 통합 + E2E        | `tests/integration/ingestion/membership-lifecycle.test.ts`, `tests/e2e/feed.spec.ts`                                            |
| AC6              | 통합              | `tests/integration/ingestion/poll-paging.test.ts`                                                                               |
| AC7              | 통합              | `tests/integration/ingestion/dedupe.test.ts`                                                                                    |
| AC8              | 단위 + 통합       | `tests/unit/ingestion/schedule.test.ts`, `tests/integration/ingestion/alert-latency.test.ts`                                    |
| AC9              | E2E               | `tests/e2e/alert-detail.spec.ts`                                                                                                |
| AC10             | 단위              | `tests/unit/classification/classify.test.ts` + `tests/fixtures/classification/report-names.json` (실제 ≥40, 라벨은 사람이 확인) |
| AC11             | 단위 + 통합       | `tests/unit/classification/eligibility.test.ts`(경로 수정 2026-12-03: 이전 `tests/unit/alerts/`는 실재하지 않음; 대량보유 설정 켜짐/꺼짐 행렬), `dedupe.test.ts` 케이스                                                                |
| AC12             | 단위 + E2E        | `tests/unit/classification/normalize.test.ts`, `tests/integration/classification/amendments.test.ts`, `alert-detail.spec.ts`    |
| AC13             | 단위 + 통합       | `tests/unit/opendart/status-codes.test.ts`, `tests/integration/opendart/halts.test.ts`                                          |
| AC14, AC15, AC16 | 통합 (+ E2E 배너) | `halts.test.ts`, `tests/e2e/status.spec.ts`                                                                                     |
| AC17             | 통합              | `tests/integration/opendart/retry-isolation.test.ts`                                                                            |
| AC18             | 통합 + E2E        | `tests/integration/opendart/ledger-softcap.test.ts`, `status.spec.ts`                                                           |
| AC19, AC22       | 통합              | `tests/integration/summaries/summary-pipeline.test.ts`                                                                          |
| AC20             | 단위 + 통합       | `tests/unit/summaries/validate.test.ts`, 파이프라인 테스트                                                                      |
| AC21, AC23       | E2E               | `alert-detail.spec.ts`                                                                                                          |
| AC24             | 단위 + 통합       | `tests/unit/documents/extract.test.ts`, 파이프라인 테스트                                                                       |
| AC25             | 통합 + E2E        | `tests/integration/queries/feed.test.ts`, `feed.spec.ts`                                                                        |
| AC26             | 통합 + E2E        | `tests/integration/alerts/unread.test.ts`, `alert-detail.spec.ts`                                                               |
| AC27             | E2E + 단위 + 통합 | `tests/e2e/auth-mutations.spec.ts`(M6 구현: `src/app/api/**/route.ts`에서 파생한 모든 변경 라우트의 비인증 401, 교차 출처/`X-Requested-With` 누락 403, 상태 불변, 방문자 탐색 시 교차 출처 브라우저 요청 0), `tests/unit/server/no-outbound-static.test.ts`(웹의 외부 호출 정적 금지, 라우트 19개), `tests/integration/system/admin-actions.test.ts`(`fetch` 스파이 0회). 대체됨 (2026-12-10): ~~방문자 탐색 시 가짜 서버 호출 카운터 0~~ 웹에는 OpenDART/LLM/Slack 클라이언트가 없어 E2E에서 서버 쪽 호출을 관찰할 수 없으므로 정적 검사와 `fetch` 스파이로 대체했다 |
| AC28             | E2E + 브라우저 QA | `tests/e2e/responsive.spec.ts`(M6: 8개 화면, P2-M4에서 13개 페이지로 확대 × 방문자/관리자 × 1280/375 가로 스크롤 없음, 스트레스 시드. 화면별 스펙의 국소 오버플로 검사도 유지) |
| AC29             | E2E + 브라우저 QA | `tests/e2e/a11y.spec.ts`(M6: 8개 화면, P2-M4에서 13개 페이지로 확대 × 방문자/관리자 axe 심각·치명 0, 배너와 결과 대화상자 상태, 탭 순서 = DOM 순서, 보이는 포커스, 함정 없음, 대화상자 포커스 복귀. 화면별 스펙의 국소 axe도 유지) |
| AC30             | 단위 + 통합 + E2E | `tests/unit/opendart/mask.test.ts`, `tests/integration/opendart/key-masking.test.ts`(로그 마스킹), `tests/e2e/key-leak.spec.ts`(M6: 합성 센티널을 `.next/static`, `.next/server`, 모든 응답 본문/헤더, 관리자 RSC 페이로드에서 검색, 0건) |
| AC31             | 단위 + E2E        | `tests/unit/notifications/slack-format.test.ts`, `tests/e2e/xss.spec.ts`(M6: `<script>`/`<img onerror>`가 모든 화면에서 리터럴 텍스트로 렌더링, 대화상자 없음) |
| AC32             | 통합 + E2E        | `workspace-rules.test.ts`, `dedupe.test.ts`/`alert-latency.test.ts`(설정 변경 후 처리되는 공시부터 적용), `settings.spec.ts`      |
| WL1 (관심 회사 전환 마이그레이션) | 통합 | `tests/integration/db/migration-0004.test.ts`, `schema-constraints.test.ts`, `pnpm db:generate` 변경 없음 |
| AC33             | 통합              | `tests/integration/notifications/slack-delivery.test.ts`                                                                        |
| 제공자 요청 형태 | 단위              | `tests/unit/summaries/providers/{anthropic,openai,ollama}.test.ts`                                                              |

## 현재 테스트 파일 (M0)

| 위치                                     | 내용                                                    |
| ---------------------------------------- | ------------------------------------------------------- |
| `tests/unit/shared/logger-mask.test.ts`  | 로거 비밀값 마스킹(`isSensitiveKey`)                    |
| `tests/unit/shared/kst.test.ts`          | KST 날짜 유틸                                           |
| `tests/unit/shared/scrypt-format.test.ts`| scrypt 해시 형식 파싱/경계                              |
| `tests/unit/config/env.test.ts`          | env 스키마                                              |
| `tests/unit/db/pool.test.ts`             | DB 풀                                                   |
| `tests/integration/jobs/queue.test.ts`   | `jobs` 큐(claim, lease, 펜싱, dedupe, 보존)             |
| `tests/integration/jobs/runner.test.ts`  | 러너                                                    |
| `tests/support/*`                        | `clock.ts`, `db.ts`, `fake-fetch.ts`, `global-setup.ts` |

M0 결과(2026-12-02): 단위 133/133, 통합 111/111(연속 3회 통과). E2E 스펙 없음.

## 현재 테스트 파일 (M1 추가)

| 위치 | 내용 |
| ---- | ---- |
| `tests/unit/config/boot-validation.test.ts` | 부팅 시 웹 env 검증(잘못된 해시/비밀은 값 미노출) |
| `tests/unit/master/parse-corp-code.test.ts`, `search-helpers.test.ts` | corpCode XML 파싱, 검색 보조 로직 |
| `tests/unit/opendart/{mask,retry,status-codes}.test.ts` | 키 마스킹(AC30), 재시도, 상태 코드 매핑 |
| `tests/unit/server/{banners,no-outbound-static,origin-and-auth-helpers,proxy-headers}.test.ts` | 배너, 웹의 외부 호출 정적 금지(AC27), Origin/CSRF 헤더/throttle 헬퍼, CSP/HSTS 헤더 |
| `tests/unit/shared/logger-mask-session.test.ts` | 세션 토큰 계열 키 마스킹 |
| `tests/integration/db/schema-constraints.test.ts` | 0002의 CHECK/부분 유니크 제약 |
| `tests/integration/master/{company-search,company-search-perf,company-search-plan,master-sync,master-sync-abandoned}.test.ts` | AC1(정렬, 성능, EXPLAIN 인덱스 사용), AC2(멱등 동기화, abandoned 처리) |
| `tests/integration/opendart/{client-basics,halts,halt-expiry,key-masking,ledger-purpose,ledger-softcap,retry}.test.ts` | 클라이언트, halt(020/800/config_error), 만료, 키 비노출, 원장, 소프트 상한, 재시도 |
| `tests/integration/workspace/{workspace-rules,demo-seed,backfill-queued}.test.ts` | AC3, AC32, 데모 시드, 백필 작업이 `queued`로 남음(핸들러 미등록) |
| `tests/integration/auth/{auth-routes,admin-routes,auth-maintenance}.test.ts` | 로그인/로그아웃/세션, 관리자 라우트 401/403/CSRF 헤더, throttle, 만료 세션/시도 정리 |
| `tests/integration/queries/status.test.ts` | `getStatus`/`getBanners` |
| `tests/e2e/settings.spec.ts` (+ `tests/e2e/support/{env,global-setup}.ts`) | 설정/로그인 흐름. 데스크톱 1280과 모바일 375 프로젝트 |
| `tests/support/{capture-logger,corp-zip,dart-client,server-only-stub,web}.ts` | M1 테스트 지원 코드 |

M1 결과(2026-12-02): 단위 306/306, 통합 524/524(여러 번 반복 실행 안정), E2E 38/38(데스크톱 1280 + 모바일 375). `typecheck`, `lint`, `format:check`, `next build` 통과.

## 현재 테스트 파일 (M3 추가)

| 위치 | 내용 |
| ---- | ---- |
| `tests/unit/llm/{secret-box,ollama-models,errors,runtime}.test.ts` | 암호화 왕복/AAD/변조/키 ID/키 파싱, Ollama capabilities 분류, 오류 분류, 런타임 가드 `markWorkerProcess()`(미표시 시 `decrypt_not_allowed_outside_worker`) |
| `tests/unit/lib/llm-settings.test.ts`, `tests/unit/db/llm-state-parse.test.ts` | 정규식/라벨 완전성, `parseLlmOllamaModelsValue` 방어적 파싱 |
| `tests/unit/server/decrypt-boundary-lint.test.ts` | 복호화 경계(웹/UI/`core/llm-settings`/`lib`에서 `core/llm` import 금지: `/./`, `/../`, `//`, 백틱 `import()` 우회 포함, `createDecipheriv`/`openApiKey`/`resolveProviderConfig` 금지) |
| `tests/unit/server/no-outbound-static.test.ts`(수정) | 라우트 수 10 → 15, `core/llm/` import 및 복호화 식별자 금지 |
| `tests/unit/config/env.test.ts`, `tests/unit/shared/logger-mask.test.ts`(수정) | 부팅 검증 완화(의도된 계약 변경, `mock` 게이트 유지), `APP_ENCRYPTION_KEY` 형식/선택/마스킹 |
| `tests/integration/llm/{settings-routes,job-routes,models-refresh,connection-test,resolve,public-settings,settings-read-order}.test.ts` | 7개 연산의 인증/CSRF/400/404/409/412, DB에 평문 없음, 응답/로그에 키 없음, 외부 호출 0, 작업 dedupe와 페이로드, 모델 목록 갱신(capabilities, `/api/show` 폴백, 실패 시 이전 목록 유지, 단조 가드), 연결 테스트(제공자별 성공/오류, `missing_key`는 호출 없음, revision 가드, 중단 시 결과 미기록, `llm_call` 없음), 우선순위 매트릭스, 방문자 읽기 전용, 읽기 순서 |
| `tests/integration/worker/llm-handlers.test.ts` | `createHandlers`에 `llm`이 있으면 side 레인 큐 2개 등록 |
| `tests/integration/db/schema-constraints.test.ts`, `tests/integration/queries/status.test.ts`(수정) | 새 CHECK 제약, 유효 제공자(DB > env) |
| `tests/e2e/llm-settings.spec.ts`, `tests/e2e/support/{llm-data,env,ui}.ts` | 방문자 읽기 전용, 제공자 적용/새로고침 유지, Ollama 선택 상자(completion 모델만), 워커 결과를 시뮬레이션해 ResultDialog 확인, 키 저장/삭제(평문이 HTML/응답에 없음), 외부 요청 없음, 375px 가로 스크롤 없음 |
| `tests/support/{llm-fixtures,web}.ts` | Ollama/Anthropic/OpenAI 응답 픽스처(실제 Ollama 형태, 키를 되울리는 401 본문 포함), `installWebDeps` 옵션 |

M3 결과(2026-12-02, 최종 수정 라운드 기준): 단위 744, 통합 1011, E2E 222. E2E 헬퍼 `waitForHydrated`/`fillHydrated`(`tests/e2e/support/ui.ts`)가 하이드레이션 완료를 기다린 뒤 입력하여 `llm-settings.spec.ts`의 불안정(첫 입력이 하이드레이션 전에 사라짐)을 해소했다.

## 현재 테스트 파일 (M2 추가)

| 위치 | 내용 |
| ---- | ---- |
| `tests/unit/classification/{classify,normalize,eligibility}.test.ts`, `tests/fixtures/classification/` | 분류(AC10, 실제 `report_nm` 픽스처), 정규화(접두 제거 후 패딩 분리, 가운뎃점 변형), 알림 자격(AC11) |
| `tests/integration/classification/amendments.test.ts` | 정정 → 원본 연결(AC12) |
| `tests/unit/ingestion/{schedule,persist-helpers}.test.ts` | 폴링 슬롯/간격, 영속화 보조 로직 |
| `tests/integration/ingestion/{poll-paging,poll-slot,poll-status-and-halts,dedupe,alert-latency,backfill,backfill-failure-status,membership-lifecycle}.test.ts` | AC4–AC8, AC13–AC16 (페이징, 슬롯, 013/020/800/설정 오류, 멱등/중복, 알림 지연, 백필, 이전 경쟁사 재추가) |
| `tests/integration/opendart/retry-isolation.test.ts` | AC17 (회사 간 재시도 격리) |
| `tests/integration/workspace/backfill-handler.test.ts` | 백필 핸들러(`backfill-queued.test.ts`를 대체: M1의 "queued로 남음" 테스트는 핸들러 등록으로 삭제됨) |
| `tests/integration/master/{market-sync,market-sync-resume,market-sync-route}.test.ts` | MK1–MK3 (Phase A/B, 커서/재개, 소프트 상한, 라우트 202/409/401/403) |
| `tests/integration/queries/{feed,status-market}.test.ts` | AC25 피드 쿼리(정렬, 필터, 반개구간 멤버십, former), 상태의 시장 구분 필드(MK4) |
| `tests/unit/lib/{feed-query,market-sync-errors}.test.ts` | 피드 URL 파싱/직렬화, 오류 코드 라벨 |
| `tests/integration/worker/{scheduler,shutdown}.test.ts` | 스케줄러(halt 정리, 시장 배치 enqueue, 백필 재개 백오프), 러너 `loop_error`, 워커 SIGTERM |
| `tests/e2e/{feed,combobox,market-sync,result-dialog}.spec.ts`(+ `tests/e2e/support/{feed-data,ui}.ts`) | 피드 UI/필터/페이지네이션, 콤보박스 마우스 클릭(M1 이월 해결), 시장 구분 갱신 버튼, ResultDialog 동작 |
| `tests/support/ingestion.ts` | 수집 테스트 지원 코드 |

M2 결과(2026-12-02): 단위 489, 통합 737(2회 실행), E2E 142(2회 실행, 데스크톱 1280 + 모바일 375). `typecheck`, `lint`, `format:check`, `next build` 통과. 위 M1 표의 `backfill-queued.test.ts`는 `backfill-handler.test.ts`로 대체되었다.

## 현재 테스트 파일 (관심 회사 전환, 2026-12-03)

| 위치 | 내용 |
| ---- | ---- |
| `tests/integration/db/migration-0004.test.ts` | 임시 DB에서 0000~0003 적용 → `our`/`peer`/종료 행/알림 시드 → 0004 적용 → 모든 행 보존, `large_holding_alert`가 종료된 `our` 행 포함 정확히 `our`만 `true`, `role`/`role_at_detection`/두 CHECK/`workspace_member_active_our_uq` 삭제, `workspace_member_active_corp_uq` 유지 |
| `tests/integration/db/schema-constraints.test.ts`(수정) | 새 컬럼/기본값, 삭제된 객체 |
| `tests/integration/workspace/workspace-rules.test.ts`(재작성) | `addCompany`/`removeCompany`/`setLargeHoldingAlert`, 한도 11(추가 시에만, 기존 행 유지), 중복/미존재, 동시 추가, 재추가 시 기본값 |
| `tests/integration/auth/admin-routes.test.ts`(수정) | 새 3개 라우트의 401/403(교차 출처, 헤더 누락)/400/404/409, PATCH strict 본문, 삭제된 라우트 404, 외부 호출 0 |
| `tests/unit/classification/eligibility.test.ts`, `tests/unit/lib/feed-query.test.ts`, `tests/unit/server/banners.test.ts`(수정) | 대량보유 설정 행렬, `role` 파라미터 무시/미직렬화, 배너 문구 "관심 회사가 아직 없습니다…" |
| `tests/unit/server/no-outbound-static.test.ts`(수정) | 라우트 파일 수 15 → 14 |
| `tests/integration/queries/{feed,status}.test.ts`, `tests/integration/master/company-search.test.ts`(수정) | `isFormer`/역할 필터 삭제, 상태 배너·정렬, 검색 `isWatched` |
| `tests/e2e/{settings,feed,combobox,result-dialog}.spec.ts`(수정), `tests/e2e/support/{feed-data,global-setup}.ts` | 설정의 추가/제외/설정 토글(`aria-pressed`), 피드의 `?role=` 리다이렉트와 "이전 관심 회사" 문구, 콤보박스 "관심 회사" 배지, ResultDialog |

관심 회사 전환 결과(2026-12-03): 단위 747, 통합 1053, E2E 252. `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과, `db:generate` 변경 없음.

## 현재 테스트 파일 (하드닝 배치, 2026-12-03)

| 위치 | 내용 |
| ---- | ---- |
| `tests/integration/rate-limit/bucket.test.ts` | `consumeRateLimit`: 10개 연결 풀에서 동시 소비(정확히 limit개 허용, 카운트 상한 L+1), 첫 삽입 경쟁, 창 경계(`window_end`에서 새 창), `Retry-After` 계산, `purgeExpiredRateLimits` 경계 |
| `tests/integration/auth/admin-rate-limit.test.ts` | 모든 관리자 변경 라우트의 429, 401/403은 횟수에 포함되지 않고 429보다 우선, GET 무제한, 두 세션이 전역 버킷 공유, 창 이월, fail closed(테이블 없음 → 500, 핸들러 미실행), 로그에 세션/IP 없음 |
| `tests/integration/llm/job-routes.test.ts`(수정) | 연결 테스트 제공자별 버킷: 429이면 작업 미생성, 다른 제공자 무영향, 409도 횟수 포함, 판정 순서 |
| `tests/integration/db/migration-rollback.test.ts` | 이 문서(`DATA_MODEL.md`)의 마커(`test:rollback-0004`, `test:rollback-0005`) SQL 블록을 추출해 일회용 DB(`dart_api_mrb_test`)에서 그대로 실행(11개 테스트): 플레이스홀더 부재, `created_at`이 저널 `when`과 일치, 제목, 테이블/제약 복원, 마이그레이션 기록 행 삭제, `runMigrations`로 재적용, 활성 `our` 2곳이면 23505 후 문서의 수동 조치 뒤 성공 |
| `tests/integration/db/{migration-0004,schema-constraints}.test.ts`(수정) | 0004 테스트는 0000–0004 폴더로 고정(단언 집합 동일), 새 테이블/CHECK |
| `tests/integration/ingestion/backfill.test.ts`, `membership-lifecycle.test.ts`, `workspace/backfill-handler.test.ts`(수정) | catch-up 창(경계 82+7=89 포함)과 전체 창 대체 7가지(첫 추가, 이전 멤버십 미완료, `last_success_at` null, 다른 회사 격리, 큐잉/재개), 재추가 단언 보강 |
| `tests/integration/workspace/workspace-rules.test.ts`(수정) | 감사 행: 변경 시 1행, 같은 값/404/롤백이면 0행, 재추가 후 새 `memberId` |
| `tests/integration/worker/scheduler.test.ts`(수정) | 요청 제한 purge 실패가 폴링을 막지 않음 |
| `tests/integration/opendart/client-basics.test.ts`(수정), `tests/unit/opendart/read-body.test.ts` | 응답 본문 상한(Content-Length, 스트림), 초과 시 비재시도 `invalid_response`와 원장 행 기록 |
| `tests/unit/master/parse-corp-code.test.ts`(수정), `tests/unit/shared/kst.test.ts`(수정) | ZIP 항목 수/누적 크기 상한, `kstDaysBetween` |
| `tests/unit/config/env.test.ts`(수정) | `OPENDART_BASE_URL`: https 또는 loopback http만 허용(18개 케이스), 새 env 키 범위 |
| `tests/unit/server/rate-limit.test.ts` | `assertRateLimit` 단위: 허용 시 무로그, 거부 시 429 `rate_limited`와 최소 1초 `Retry-After`, 앱 시계 사용, DB 오류는 변환 없이 전파(fail closed), 행 없음은 오류 |
| `tests/unit/tooling/pre-commit-hook.test.ts` | `.githooks/pre-commit`: 차단 파일, 내장 패턴, `example` 줄 허용(gitleaks 분기는 미검증) |
| `tests/e2e/llm-no-encryption-key.spec.ts` | **`no-encryption-key` Playwright 프로젝트**(`APP_ENCRYPTION_KEY` 없이 뜬 두 번째 `next start` 서버, 포트 **3101**; 기본 서버는 3100): 경고 안내, Claude/OpenAI 키 입력 비활성, 같은 출처 API로 저장해도 412 `encryption_not_configured`와 DB에 아무것도 저장되지 않음, 세션 없으면 401(인증 우선), 제공자 선택·적용, 키 없는 연결 테스트 결과 안내 |
| `tests/e2e/feed.spec.ts`(수정), `tests/e2e/support/{env,ui}.ts`(수정) | 피드 폼 `autocomplete="off"`와 뒤로 가기 복원, 두 서버용 env(제한 키 100000), `expectFocusSettled` 기본 적용(`'none'`/Locator로 해제 가능) |

실행 메모: `playwright.config.ts`의 `webServer`는 배열이며 `[0]`이 빌드 + 3100(키 있음), `[1]`이 3101(키 없음)이다. E2E 서버는 요청 제한 env(`ADMIN_MUTATION_RATE_LIMIT_PER_MIN`, `LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR`)를 100000으로 설정한다. 통합 테스트는 `truncateAll`로 버킷을 매번 비운다. 429 시나리오를 수동으로 시험한 뒤에는 `DELETE FROM rate_limit_bucket;`로 정리한다. E2E는 워커 1개(`workers: 1`)로 공유 DB를 쓰므로 `--workers`를 올리면 서로 경쟁한다.

하드닝 배치 결과(2026-12-03): 단위 827, 통합 1141(스킵 0), E2E 262(4회 중 3회 전체 통과 + 첫 회 1건 실패, 아래 "불안정 테스트"). `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과, `db:generate` 변경 없음.

## 현재 테스트 파일 (M4, 2026-12-05)

| 위치 | 내용 |
| ---- | ---- |
| `tests/unit/notifications/slack-format.test.ts` | 3줄 메시지 구성, `[정정]`, 상세 제목, 카테고리 라벨, `<!channel>`/`<@U1>`/`<url\|x>` 주입 이스케이프, 개행으로 구조 깨기 불가, URL 구분자 퍼센트 인코딩, 14자리 `rceptNo` 가드, 역할/요약 없음, `unfurl_*` false |
| `tests/unit/notifications/slack-sender.test.ts` | `classifySlackResponse`/`classifySlackError` 분류 표(상태 코드, 요청 전 오류 코드 허용 목록, 알 수 없는 오류 → 모호), `parseRetryAfterMs`, 2xx/비 2xx 본문 취소가 끝나지 않거나 거부돼도 결과가 정확히 1회 나오는 테스트(F3) |
| `tests/unit/notifications/pacer.test.ts` | 가짜 시계/슬립으로 1100ms 이상 간격, 동시 호출자 3명의 슬롯 비중첩, 중단 |
| `tests/unit/lib/alerts-query.test.ts`, `tests/unit/db/slack-notify-state-parse.test.ts` | 알림함 URL 파싱/정규화(방문자 `unread` 제거), `slack_notify` 방어적 파서 |
| `tests/unit/server/notifications-boundary-lint.test.ts` | ESLint API로 웹 코드의 `core/notifications` 임포트 금지 검증(`@/`, `../`, `src/proxy.ts`의 `./core/*`·`./worker*`, 동적 import, 양성 대조군, `./worker`가 하위 디렉터리에서는 오류가 아님) |
| `tests/unit/server/no-outbound-static.test.ts`(수정) | 라우트 파일 14 → 17, 웹 코드/`lib`에서 `core/notifications` 임포트 금지, UI의 `@/server/alerts` 임포트 금지, 새 라우트가 스캔 대상에 포함 |
| `tests/integration/notifications/outbox-hook.test.ts` | 새 알림 → 행 + 작업(같은 트랜잭션), 훅 오류 시 공시+알림 롤백 후 재처리, 재처리 4회에도 행/작업 1개, 웹훅 없음 → `skipped` + 작업 없음, 백필은 행 없음, M4 이전 알림은 tick/레인 실행 5회에도 행/작업/POST 0 |
| `tests/integration/notifications/slack-delivery.test.ts` | 실제 `processNextJob` + 핸들러 + DB + 가짜 fetch/시계: 2xx `sent`(`attempts=1`, POST 1회), 5xx 백오프(30s → 60s → 120s)와 소진 시 `failed`/`retries_exhausted`(POST 4회), 429 `Retry-After`와 10분 상한, 영구 4xx, 302 미추종, `SLACK_MAX_RETRIES=0`, 타임아웃/`ECONNRESET`/중단/알 수 없는 오류 → `unknown`, `sending` 재진입, 펜싱, 정리 스윕, 페이싱, 비밀 비노출(URL이 로그/`jobs`/`notification_delivery`/`system_state`에 없음, `last_error` 고정 코드 정규식), 알림 행 불변(M4-9) |
| `tests/integration/worker/scheduler-slack-sweep.test.ts` | DART halt 중에도 스윕이 돌고, 스윕이 실패해도 tick이 계속됨 |
| `tests/integration/alerts/unread.test.ts` | `getAlerts`(정렬, 50건 페이지, 이전 관심 회사 포함, 방문자 `readAt`/`unreadCount` null과 `unreadOnly` 무시, `latestAlertId`), `getUnreadCount`, `markAlertRead` 멱등/최초 시각 유지, `markAllAlertsRead` `upToId` 경계 |
| `tests/integration/alerts/routes.test.ts` | 3개 관리자 라우트(48개): 401 → 403 → 429 순서, GET 100회 후 `admin.mutation` 버킷 불변, 형식 오류 ID 12종과 2^53+1, 204/404/400/200, 빈 본문과 `{upToId}`, `no-store` |
| `tests/integration/queries/{filing-detail,status-slack}.test.ts` | 공시 상세(알림 없는 공시, 정정 원공시 저장/미저장, 방문자 `readAt` null, 형식 오류 → null), 상태 `slack` 섹션(보고 없음/켜짐/꺼짐/손상, 6개 상태 건수, 최근 문제 최대 10건과 라벨, 배너 없음) |
| `tests/integration/{workspace/backfill-handler,worker/llm-handlers}.test.ts`(수정) | 핸들러 레지스트리에 `notify.slack`이 항상 포함되어 side 레인이 `['notify.slack']`(기존 단언 약화 없음, 기대값 변경) |
| `tests/e2e/alerts.spec.ts` | 방문자(읽음 UI/배지 없음, HTML과 RSC 페이로드에 읽음 시각 없음, `/?unread=1` 리다이렉트), 관리자(필터, 개별 읽음 POST 1회와 포커스, 모두 읽음 + 다이얼로그 + `upToId`, 새로고침 유지), 빈 상태/페이지네이션(120건), 헤더 배지 60초 폴링(`page.clock`, 401이면 폴링 중지), "안 읽음만"에서 읽음 후 포커스(다음 → 이전 → 제목, QA D1 회귀), XSS 리터럴, axe serious/critical 0 |
| `tests/e2e/alert-detail.spec.ts` | 공시 상세(알림 있음/없음, 정정 원공시 링크, 요약 섹션 없음, 404 5종, XSS), 관리자 자동 읽음(POST 정확히 1회, 이미 읽음/알림 없음은 0회, 429는 조용히 무시), 방문자 POST 0회와 DB 불변 |
| `tests/e2e/status.spec.ts`, `tests/e2e/feed.spec.ts`(수정) | 상태 페이지 Slack 섹션(시드된 전송 행), 피드 "상세" 링크(M4-19) |
| `tests/support/slack.ts`, `tests/e2e/support/alerts-data.ts` | Slack 하네스(`createHandlers` + 시드 + `LAST_ERROR_CODE_RE`), E2E 알림/읽음/전송/보고 시드와 세션 만료 헬퍼 |

M4 결과(2026-12-05, 최종 재검증): 단위 989(39개 파일), 통합 1336(58개 파일, 스킵 0), E2E 380(데스크톱 1280 + 모바일 375 + `no-encryption-key`, 0 실패, 재시도 0). `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과, `db:generate` 변경 없음. 계획 대비 편차(커버리지 동일): 라우트 테스트는 `integration/alerts/routes.test.ts`, 상태 테스트는 `integration/queries/status-slack.test.ts`, tick 스윕 테스트는 `integration/worker/scheduler-slack-sweep.test.ts`에 있다. 자동 테스트가 없는 부분: `UnreadBadge`의 `visibilitychange`(숨김 탭 중지/복귀 갱신, 컴포넌트 테스트 프레임워크 없음), `MarkReadOnView`의 Strict Mode 이중 effect(E2E는 프로덕션 빌드), 다중 워커 프로세스 페이싱, 실제 `main.ts` 워커 부팅 + 로컬 가짜 HTTPS Slack 엔드포인트 통합.

## 현재 테스트 파일 (M5, 2026-12-10)

| 위치 | 내용 |
| ---- | ---- |
| `tests/unit/documents/{normalize,decode,unzip,extract,young}.test.ts` | 정규화, UTF-8/EUC-KR/BOM 디코딩, 안전한 해제(실제 해제 바이트 한도, 항목 200개, 이름 허용 목록, 손상/쓰레기 입력, 폭탄, 헤더를 속이는 ZIP), 추출기 v1(`p%05d`, 표 행 `" \| "`, 4000자 분할, 파일 순서, 숨은 태그 제거, 같은 입력 두 번 동일), `isYoung` |
| `tests/unit/summaries/{prompt,validate}.test.ts` | 프롬프트 구성(구분자 치환, 입력 절단, 라벨), 검증기(P5 규칙, 첫 출현 매핑, 구조 위반, `refusal`) |
| `tests/unit/llm/generate-adapters.test.ts` | Anthropic/OpenAI/Ollama 요청 형태와 응답 매핑(29개, 도구 없음, 키 유출 없음, 오류 마스킹) |
| `tests/unit/server/summary-boundary-lint.test.ts`, `tests/unit/server/no-outbound-static.test.ts`(수정) | 웹 코드의 `core/documents`/`core/summaries` 임포트 금지(ESLint API, 양성 대조군), UI 4개 파일에 `dangerouslySetInnerHTML`/`style=` 없음 |
| `tests/unit/config/env.test.ts`(수정) | `LLM_TIMEOUT_MS` 기본 300000, `ANTHROPIC_SERVER_FALLBACKS` 기본 false |
| `tests/integration/documents/document-fetch.test.ts` | 실제 `processNextJob` + 핸들러 + DB: 014 일정(같은 작업 재시도, `not_found_attempts`), 소프트 상한/halt(0 HTTP), 종결 오류 매핑, ZIP 한도와 손상, 성공 트랜잭션(파일/문단/`summary.generate` 1건) |
| `tests/integration/summaries/summary-pipeline.test.ts` | 알림 훅(같은 트랜잭션, 롤백, 반복에도 1건, `disabled`), 상한 예약(동시성, 임계값), `llm_call` pending 먼저와 1회 호출, P5 부분/전체 실패, 키 유출 검사(모든 테이블 덤프), 중단/lease 처리 |
| `tests/integration/worker/scheduler-summary-sweep.test.ts` | 요약 스윕(`lease_expired`, 재큐, 72시간 `abandoned`), 문서 재큐(소프트 상한/halt 재개, 5분 쿨다운, 자정 경계), tick 견고성 |
| `tests/integration/queries/{source,alerts-summary-status,filing-detail}.test.ts` | `getSource`(404 표, 인용 하이라이트, 다른 공시/잘못된 `cite`/`file` 무시, 미수집 상태), 알림함 `summaryStatus`, 상세 요약 DTO(`output_raw` 미노출, 웹은 DB만 읽음) |
| `tests/integration/opendart/client-basics.test.ts`(수정) | `documentMaxBytes`와 `response_too_large` |
| `tests/e2e/summary.spec.ts` | 상세 요약 섹션(ready, 부분/절단 안내, 상태별 라벨, 요약 행 없음, XSS), 알림함 배지, 원문 뷰어(인용 하이라이트와 포커스, 키보드, 파일 전환, 미수집 상태, 404, 잘못된 쿼리 11종, 200자 표 행 가로 스크롤 없음), axe(상세, 하이라이트 뷰어), 방문자/관리자 동일, 외부 요청 없음 |
| `tests/e2e/{alert-detail,alerts}.spec.ts`(수정) | M4의 "요약 섹션 없음" 단언을 M5 동작(요약 행이 없으면 없음)으로 갱신 |
| `tests/support/{document-zip,summary-fixtures,summary-pipeline,summary-seed}.ts`, `tests/e2e/support/summary-data.ts` | S3 모양 ZIP/문서 픽스처, 요약/LLM 응답 픽스처, 파이프라인 하네스(`createHandlers` + 가짜 제공자), 시드, E2E 시드 |

M5 결과(2026-12-10, 최종 재검증): 단위 1160(48개 파일), 통합 1507(63개 파일, 실제 Postgres), E2E 446 통과(0 실패). `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과, `pnpm db:generate` "No schema changes". 1회차에는 뷰어 axe `heading-order`로 E2E 2건(데스크톱/모바일)이 실패했고 `SourceViewer.tsx` 수정 후 통과했다(테스트 약화 없음). M5-29(관리자 "요약 생성" 버튼)는 구현하지 않아 테스트가 없다. E2E는 워커를 띄우지 않으므로 "폴링 → 문서 → 요약 → UI" 전체 경로는 통합 테스트와 시드된 E2E의 조합으로 검증한다. 실제 워커 + 실제 DART + 로컬 Ollama 전체 경로는 QA의 실제 실행(아래)이 유일하다.

## 현재 테스트 파일 (M6, 2026-12-10)

화면 간 규칙(T2): 화면별 스펙은 기능별 단언과 국소 axe/오버플로 검사를 그대로 유지한다(리팩터링 안 함). 교차 스펙 5개(`a11y`, `responsive`, `auth-mutations`, `key-leak`, `xss`)가 모든 화면 유형과 두 사용자(방문자/관리자)를 행렬로 돌리며, 모두 `desktop`(1280)과 `mobile`(375) 프로젝트에서 실행된다. 화면 행렬: `/`, `/feed`, `/filings/{n}`(요약 있음), `/filings/{n}/source?cite=`, `/settings`, `/status`, `/login`(방문자만), 404. 공유 헬퍼는 `tests/e2e/support/audit.ts`(axe, 가로 스크롤, 탭 순서, 포커스 표시).

| 위치 | 내용 |
| ---- | ---- |
| `tests/unit/server/{banners,status-labels,source-window}.test.ts`, `tests/unit/ingestion/schedule.test.ts`, `tests/unit/lib/format-bytes.test.ts` | `poll_stale` 행렬(주입 시계, 피크/비피크 경계, 중단/대상 없음/백필 중), 배너 공개 범위, `pollErrorLabel`(모든 코드 + 알 수 없는 코드), 뷰어 창 함수, `pollStaleThresholdMs`, `formatBytes` |
| `tests/unit/documents/extract.test.ts`(수정) | 스트리밍 문단 예산(경계 포함)과 **골든 해시 13개**(`tests/support/extract-golden.ts`, HEAD `70dd943` 코드로 계산한 `extractDocument` 출력, 작업 트리와 일치 → `EXTRACTOR_VERSION` 유지) |
| `tests/unit/docs/readme-routes.test.ts` | README 관리자 API 표 ⇄ `src/app/api/**/route.ts` 메서드(양방향) |
| `tests/integration/system/admin-actions.test.ts` | run-now/clear-halt: 401 → 403 → 429 → 423/409 순서, 202/204/409/423, DB 상태, 감사 행(거부/무변경에는 없음, `dartMessage` 없음), 로그, `fetch` 스파이 0회, 요청 제한 소비, 동시 clear-halt |
| `tests/integration/ingestion/poll-manual-slot.test.ts` | T1: 수동 실행이 예정 슬롯을 소비하지 않음, 수동 대기 중 틱의 dedupe, 예정 폴링 중 run-now 409 |
| `tests/integration/queries/{status,status-slack,status-pipeline,source}.test.ts`(수정/신규) | 방문자 기본값과 관리자 상세, `recentIssues` 관리자 전용, 파이프라인 건수와 ZIP 총량(`NULL` 제외), 긴 파일 창과 `getSourceTitle` |
| `tests/integration/summaries/{summary-sweep-atomic,load-source-prefix}.test.ts`, `tests/integration/documents/persist-concurrency.test.ts`, `tests/integration/alerts/alerts-snapshot.test.ts`, `tests/integration/worker/llm-handlers.test.ts`(수정) | 스윕 쌍 원자성(트리거로 장애 주입 → 전체 롤백 → 다음 틱 완료, 교착 테스트), 접두 읽기 = 전체 읽기 동치, 동시 영속화와 포기 후 영속화, 스냅샷 일관성, `createHandlers` 즉시 실패 |
| `tests/integration/db/{migration-rollback,schema-constraints}.test.ts`(수정) | `0006` 롤백 블록(`test:rollback-0006`) 실행 순서 0006 → 0005 → 0004와 재마이그레이션, 두 인덱스의 정의/`NULLS LAST` 부재와 `EXPLAIN` 계획(정렬 노드 없음) |
| `tests/integration/auth/admin-routes.test.ts`(수정) | 변경 라우트 행렬에 두 라우트 추가 |
| `tests/e2e/{a11y,responsive,auth-mutations,key-leak,xss}.spec.ts` | 위 교차 스펙 5개 |
| `tests/e2e/status.spec.ts`(수정), `tests/e2e/source-window.spec.ts` | 관리자 전용 진단과 방문자 HTML/RSC 부재, 관리 작업(202/409/423, clear-halt, 키보드, 포커스), `poll_stale`/설정 배너, 파이프라인과 ZIP 총량, 뷰어 창(안내, `<mark>` 1개, 응답 크기 실측) |
| `tests/e2e/support/{audit,status-data,env}.ts` | 공유 헬퍼, 상태/파이프라인/대용량 원문 시드, **합성 센티널 키**: E2E 웹 서버 환경(`e2eWebServerEnv`)이 워커 전용 키(`OPENDART_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `SLACK_WEBHOOK_URL`)에 고정된 가짜 값을 넣는다. 웹 코드는 이 키를 읽지 않으므로 서버(포트 3100/3101)와 빌드 동작이 같다 |

M6 결과(2026-12-10, 최종): 단위 1233(52개 파일), 통합 1656(70개 파일), E2E 632(데스크톱 + 모바일 + `no-encryption-key`) 통과. `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과, `pnpm db:generate` "No schema changes"(`0006` 외). E2E 첫 전체 실행에서 1건 간헐 실패(아래 "불안정 테스트"). 1회차 실패 3건(설정 토글 axe, README 라우트 표, `0006` 롤백 블록)은 프로덕션/문서 수정으로 해소했으며 테스트는 약화하지 않았다.

M6 테스트 보조 사항: 센티널 형식 규칙은 아래 "M6 이월 정리 테스트" 절을 따른다. 통합 테스트는 `pnpm test:integration -- <파일>`이 전체를 실행하므로 단일 파일은 `pnpm exec vitest run --project integration <파일>`을 쓴다.

## 현재 테스트 파일 (M6 이월 정리, 2026-12-10, 이슈 #50)

| 위치 | 내용 |
| ---- | ---- |
| `tests/unit/tooling/e2e-sentinels.test.ts`(신규, 8개) | `E2E_SENTINELS`: 워커 환경 스키마 통과(`parseWorkerEnv`), 실제 비밀 형식과 겹치지 않음, 4개 키 존재/서로 다름/20자 초과, 조각(`E2E_SENTINEL_FRAGMENTS`)마다 정확히 한 센티널에만 포함, 값과 조각 모두 `src/`에 없음 |
| `tests/integration/summaries/sweep-persist-deadlock.test.ts`(신규) | 교착 스모크: 실제 `runDocumentFetch`(`persistExtraction`) × `sweepSummaries` 3단계, 25회 × 6건, 해제 순서 섞기와 0–5 ms 지터. 모든 프로미스 fulfilled(거부 시 `code`를 출력해 `40P01` 확인), 건별로 (a) 완료(`fetched` + 파일/문단 + 요약 `queued` + `summary.generate` 작업 1개) 또는 (b) 포기(`not_found`/`abandoned` + 파일/문단 없음 + `document.persist_skipped` 로그)만 허용. 회귀 방지용이며 잠금 순서상 순환은 구조적으로 불가능하다. 두 경로가 모두 나오는지는 단언하지 않는다(관찰값: 완료 112, 포기 38) |
| `tests/integration/alerts/alert-dto-pin.test.ts`(신규, 6개) | `AlertDTO` 전체 고정(키 집합과 모든 필드, 관리자/방문자/`unreadOnly`/빈 결과, 현재 회원/이전 회원/정정 공시/요약 상태)과 계획 가드: 페이지 SQL 계획에 별칭 `a0`(중복 `EXISTS`)가 없고, `FEED_ITEM_COLUMNS` 쿼리에는 있음을 음성 대조로 확인 |
| `tests/integration/summaries/load-source-prefix.test.ts`(수정) | `expectSameInput`에 행 수준 동등성(`prefix.paragraphs`가 전체 읽기의 앞부분과 텍스트까지 같음, `files` 동일) 추가, 넓은 문단 동등성 사례(5000문단 × 200자), 계획 가드(`EXPLAIN (VERBOSE, FORMAT JSON)`에서 `Sort`/`WindowAgg` 출력에 `text` 없음, `p2.text`는 PK Index Scan)와 옛 쿼리 모양 음성 대조 |
| `tests/integration/queries/status-market.test.ts`(수정) | `getMasterMarketStatus`가 `getStatus`(방문자/관리자)의 마스터·시장 5개 필드와 같음(빈 DB, 마스터 성공 뒤 실패 동기화 + 부분 시장 동기화, 손상된 `system_state` 세 상태) |
| `tests/e2e/a11y.spec.ts`, `tests/e2e/support/{matrix,alerts-data}.ts`(수정) | `gotoCell` 헬퍼, `MatrixPage.marksReadOnView`, `MatrixData.detailAlertId`, `markAlertUnread` |
| `tests/e2e/support/env.ts`, `tests/e2e/key-leak.spec.ts`(수정) | 새 `E2E_SENTINELS`, 공유 `E2E_SENTINEL_FRAGMENTS` |

**센티널 형식 규칙**: E2E 합성 센티널은 (1) 벤더 접두(`sk-`, `sk-ant-`, `xox*-`)를 쓰지 않고, (2) `hooks.slack.com`과 `T…/B…/토큰` 경로 형태를 피하며 Slack 값은 예약 TLD `.invalid`의 https URL로 하고, (3) OpenDART 값은 소문자 16진 40자가 아닌 정확히 40자 영숫자여야 하며(워커 환경 스키마 통과), (4) 20자보다 길고 서로 겹치지 않으며, (5) 조각이 `src/`에 나타나지 않아야 한다. `.githooks/pre-commit`의 기본 패턴과 겹치지 않는다. 이 규칙은 `tests/unit/tooling/e2e-sentinels.test.ts`가 강제한다. 이전 센티널은 OpenDART 값이 43자라 워커 스키마를 통과하지 못하는 잠재 결함도 있었다. 값 자체는 `tests/e2e/support/env.ts`를 본다.

**a11y 안정화 규칙**: 관리자의 `공시 상세` 방문은 읽음 처리와 `router.refresh()`가 도는 동안 `<title>`이 비는 순간이 있을 수 있어, `gotoCell`이 방문 전에 알림을 읽지 않음으로 되돌려 매 방문(`--repeat-each` 반복 포함)이 읽음 처리 경로를 지나게 하고, `goto` 전에 응답 대기자(읽음 POST 204, `rsc: 1` 헤더이며 prefetch가 아닌 같은 경로 응답)를 등록한 뒤 읽음 204, 갱신 응답 본문 완료(`.finished()`), `networkidle`, `ready`/제목 재확인 후에 axe를 실행한다. axe 규칙, 심각·치명 임계값, `retries: 0`은 그대로이며 재시도나 `skip`으로 위반을 숨기지 않는다. `refreshDone` 매처는 Next 16의 RSC 요청 헤더에 의존하므로 업그레이드로 바뀌면 조용히 통과하지 않고 시간 초과로 실패한다.

**실행 환경 메모**: 교착 스모크는 `createTestDb({ max: 10 })`를 쓰고 통합 스위트와 함께 직렬 실행된다(`fileParallelism: false`). 새 가드는 옛 프로덕션 코드로 돌려 확인했다: DTO 고정과 동등성 테스트는 옛 코드에서도 통과하고(기존 동작을 고정), 두 계획 가드는 옛 코드에서 실패한다.

이슈 #50 결과(2026-12-10, 최종): 단위 1241(53개 파일), 통합 1669(72개 파일), E2E 632(두 번 실행) 통과. `a11y.spec` 반복 데스크톱 ×20(80개), 모바일 ×10(40개) 통과. `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과, `pnpm db:generate` "No schema changes". 기존 테스트는 삭제/약화/건너뛰기 없이 유지했다.

## 현재 테스트 파일 (P2-M1, 2026-12-10, 이슈 #57)

| 위치 | 내용 |
| ---- | ---- |
| `tests/unit/reports/select.test.ts`(신규, 30개) | `parseFiscalPeriod`, `selectReportCandidates`: 접두 허용, 다른 회사·반기·잘못된 `rcept_no` 제외, 기간별 max `rcept_no`, 최신 기간만, 현재 기간의 정정, 낮은 번호로 되돌리지 않음, 멱등 |
| `tests/unit/reports/index-status-parity.test.ts`(신규) | 스키마 `REPORT_INDEX_STATUSES`와 계약 `REPORT_INDEX_STATUS_KEYS`의 집합 동일, 중복 없음, 라벨이 모든 상태를 덮음 |
| `tests/unit/config/env.test.ts`(수정) | `REPORT_DISCOVERY_ENABLED`(`true`), `REPORT_DISCOVERY_LOOKBACK_DAYS`(730, 365–3650), `REPORT_MAX_PARAGRAPHS`(40000, 1000–200000) 기본값·범위·경계, 이벤트 문단 한도 20,000 불변 |
| `tests/integration/opendart/list-report-params.test.ts`(신규) | 질의 문자열(`pblntf_detail_ty=A001`, `last_reprt_at=Y`, `pblntf_ty` 없음), 재시도마다 원장 1행, 둘 다 지정하면 `TypeError`(fetch 0, 원장 0) |
| `tests/integration/opendart/ledger-softcap.test.ts`(수정) | 정확한 `SOFT_CAP_PURPOSES` 목록에 `report_discovery` 추가, 소프트 상한 도달 시 `report_discovery` 거절(fetch 0, 원장 0) |
| `tests/integration/reports/discover.test.ts`(신규) | 탐색 종단: KST 창, 원장 purpose, 선택·등록·대체·멱등, 등록 시 원문 상태 반영, 013, 소프트 상한·중단·부분 목록, 활성 멤버 없음 건너뜀, 상태 기록, 로그에 `report_nm`·URL·키 없음, 핸들러 종단. 수정 사이클 1: `internal_error` 연속 실패 +1과 전파, 반복·복구, `select` 실패, `markFailure` 실패 시 원래 오류 유지, 취소 미집계(이미 취소 / 목록 직후), 스윕 쿨다운 상승(+15분 0건, +1시간 −1ms 0건, +1시간 1건) |
| `tests/integration/reports/report-fetch.test.ts`(신규) | 보고서 모드 수집: 요약·알림·전송 행 0, 25,000문단(보고서 성공 / 이벤트 `too_many_paragraphs` / 보고서 한도 초과 `failed`), 실패 코드(`dart_013`, `dart_014`, `too_large`, `zip_corrupt`, `no_paragraphs`, `fetch_failed`), 소프트 상한·중단 보류, 회복 분기 |
| `tests/integration/reports/requeue.test.ts`(신규) | 현재 대기 보고서만 우선순위 -5로 재큐, 대체된 이전 버전·종결 상태 제외, 이벤트 문서 동작 불변, 중단·소프트 상한 해제 뒤 재개(S13) |
| `tests/integration/worker/scheduler-report-discovery.test.ts`(신규) | 스윕 트리거(신규 멤버, 업그레이드 시 기존 멤버, 재추가, 폴링이 새 사업보고서 저장)와 비트리거(없음, 제거된 멤버, 쿨다운 15분/1시간/6시간/24시간, `schedule.reports` 없음, 탐색 행은 재트리거 안 함), 중단·소프트 상한 게이팅과 자동 재개 |
| `tests/integration/worker/handlers-report-registration.test.ts`(신규) | `report.discover` 핸들러는 `documents`와 `reports`가 모두 있을 때만 등록 |
| `tests/integration/ingestion/persist-origin.test.ts`(신규) | 폴링·백필의 승격: `origin='list'`, 행 1개, 알림 0, `first_seen_at` 유지, `first_seen_poll_run_id` coalesce, `items_new` 0, 탐색이 목록 행을 바꾸지 않음 |
| `tests/integration/queries/feed-origin.test.ts`(신규) | 숨은 행이 `getFeed`(기본, `former`, 카테고리, 날짜, 회사, 정정, 알림만)와 `getFeedCompanies.filingCount`에 없음, 승격 후 보임, 상세는 rcept_no로 열림 |
| `tests/integration/queries/status-pipeline.test.ts`(수정) | 보고서 5개 키(0 포함), 현재 / 대체 구분, 문서 건수·ZIP 총량에 보고서 포함, DTO에 rcept_no·회사·오류 코드 없음, 방문자 = 관리자 |
| `tests/integration/jobs/priority-order.test.ts`(신규) | 실제 클레임 순서 `poll.run` 10 > 이벤트 문서 5 > 백필 0 > `report.discover` = 보고서 문서 -5 > `market_sync` -10(삽입 순서 두 가지) |
| `tests/integration/db/migration-0007.test.ts`(신규) | `0006` DB의 `filing`이 `origin='list'`로 채워짐, `vector` 확장, 새 객체 동작, 저널 `when`, 임시 비 superuser 역할(확장 없으면 `0007` 실패 후 `0006` 유지, 확장이 있으면 `IF NOT EXISTS` 성공 후 적용, 역할·DB는 `afterAll`에서 삭제) |
| `tests/integration/db/migration-rollback.test.ts`(수정) | 0007 → 0006 → 0005 → 0004 순서로 문서의 롤백 블록 실행, 숨은 공시·보고서 문서 삭제와 알림·요약 있는 행·Phase 1 공시 보존, `report.discover` 작업만 삭제, 원장 보존, `0004`–`0007` 재적용 |
| `tests/integration/db/schema-constraints.test.ts`(수정) | `filing.origin` 기본값·CHECK, `report` CHECK 3개·FK·유니크·`report_current_uq`(동시 삽입 포함), `report_discovery_state` FK·PK·CHECK |
| `tests/e2e/status.spec.ts`, `tests/e2e/support/status-data.ts`(수정) | `/status`의 "문서·요약·사업보고서" 제목과 "사업보고서 색인" 5개 라벨(`pipeline-report-*`, 0건 포함), 대체 건수, 방문자 = 관리자, 방문자 HTML·RSC에 rcept_no·오류 코드 없음, axe serious/critical 0, 1280·375 가로 스크롤 없음 |
| `tests/support/reports.ts`(신규) | 보고서 시드·조회 도우미 |

결과(2026-12-10, 최종, 수정 사이클 1 이후): 단위 1278(55개 파일), 통합 1894(82개 파일), E2E 648(데스크톱, 모바일, `no-encryption-key`) 통과. `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과, `pnpm db:generate` "No schema changes". 기존 테스트는 삭제·건너뛰기 없이 유지했고 두 단언만 의도된 계약 변경에 맞춰 바꿨다(소프트 상한 목록에 `report_discovery`, 예상하지 못한 오류의 연속 실패 집계). 이전 실행(1차 회차)은 단위 1241 → 이후 신규 테스트로 증가했다.

## 현재 테스트 파일 (P2-M2, 2026-12-10, 이슈 #60)

최종 합계: `pnpm test` 단위 1411(59개 파일), `pnpm test:integration` 2170(90개 파일), `pnpm test:e2e` 682(데스크톱, 모바일, `no-encryption-key`). 실제 Ollama와 OpenDART는 어떤 테스트도 호출하지 않는다(임베딩은 FakeFetch나 주입한 `embed` 함수만 쓰고, `fetch`에 기본값이 없다). 실제 bge-m3 색인은 메인 세션의 일회용 DB 점검이다([기능 기록](features/2026-12-10-phase2-report-qa.md)).

| 위치 | 내용 |
| ---- | ---- |
| `tests/unit/reports/chunk.test.ts`(신규, 84개) | `headingLevel`, 제목 병합 규칙(I. → 1. → 본문, 목차 묶음, 파일 끝 제목), 제목 스택·경로 60자·표 맥락 80자, 여러 파일 순서, 결정성, 시드 200회 무작위 속성, `splitLongText`(문장 경계 우선, 하드 컷, 서로게이트 보호, 문자 손실 없음), 2,000자 경계, 임베딩 입력 2,275자 상한, 골든 합성 추출본, `buildEmbedText` |
| `tests/unit/llm/embed-ollama.test.ts`(신규, 33개) | 요청 형태(`truncate:true`, `keep_alive:'5m'`, `redirect:'error'`, 60초), 입력 1·16개 허용과 0·17·64개 `RangeError`, 응답 검증(개수, 차원, 비유한값, float4 범위 `±1e39`·`3.4e38`, 2 MiB 초과, 비 JSON), HTTP·네트워크 분류, 취소, 워커 전용 가드 |
| `tests/unit/jobs/failure-ordinal.test.ts`(신규, 5개) | 양보 횟수와 무관한 실패 순번, 1 이상 보정, 다른 기준 `maxAttempts`, `exponentialBackoffMs`와 결합(1 → 2 → 4분) |
| `tests/unit/worker/report-index-wiring-static.test.ts`(신규, 5개) | `report.index` 워커 배선(핸들러·스윕·`REPORT_INDEX_ENABLED`)의 정적 점검 |
| `tests/unit/config/env.test.ts`(수정) | `OLLAMA_EMBED_MODEL`(기본 `bge-m3`, 빈 값·공백은 기본, 200자 경계, 잘못된 값은 키 이름 포함 오류), `REPORT_INDEX_ENABLED`(기본 `true`), 워커 전용 스키마 |
| `tests/integration/db/migration-0008.test.ts`(신규, 9개) | 저널 `when`, 새 열, trigram GIN, HNSW·IVFFlat 없음, CHECK, 0007 데이터에서의 업그레이드 |
| `tests/integration/db/schema-constraints.test.ts`(수정) | `report_chunk`와 `report`의 CHECK(`report_ready_chk`, `chunk_count`, 임베딩 세 열, 차원 1023·1025·768, NaN), FK CASCADE, 인덱스 |
| `tests/integration/db/migration-rollback.test.ts`(수정) | 순서 0008 → 0007 → 0006 → 0005 → 0004, `seed0008`(벡터가 있는 청크, ready·색인 실패 보고서, `report.index` 작업), `<!-- test:rollback-0008 -->` 블록 실행·`when` 단언, 재마이그레이션 |
| `tests/integration/jobs/runner-yield.test.ts`(신규, 15개), `priority-order.test.ts`(수정) | 양보: 작업 `queued` 복귀, `attempts` 단조 증가, `max_attempts + 1`, dedupe 유지, 더 높은 우선순위가 먼저 claim, 임대를 잃은 양보는 false. 우선순위 10 / 0 / 20과 클레임 순서 |
| `tests/integration/reports/index-job.test.ts`(신규) | 색인 종단(단위 8·64, 호출 횟수, 입력 텍스트·순서), 재실행 시 HTTP 0회·행·`embedded_at` 불변, 단위 2 실패 후 재개(`chunk_no` 재전송 없음), 모델 변경 제자리 재임베딩, 실패 코드(404, 연결 거부·5xx·타임아웃·429 재시도 후 `embedding_unavailable`, 400, 응답 형식 오류 4종, `no_text`, 검증 실패), 대체·재추출 중 쓰기 없음, 로그·`last_error`에 본문·URL 없음. 수정 사이클 2: F1 백오프 순번 표(1/3, 2/3, 10/12, 11/12, 20/22, 21/22)와 실제 러너 4회 양보 뒤 +1분·+2분, F2 `embed_model` 수명주기, F3 청크 수 불일치 자가 복구 |
| `tests/integration/reports/index-enqueue.test.ts`(신규) | `persistExtraction`이 현재 보고서만 enqueue(대체·이벤트·보류·실패는 안 함), 복구 분기, 재추출 무효화(`queued`·`failed`·대체된 보고서, 활성 작업 dedupe) |
| `tests/integration/worker/scheduler-report-index-sweep.test.ts`(신규) | 고아 `queued` 재등록(업그레이드, 50건 상한, 멱등), `index_interrupted`(활성 작업 없을 때만), 죽은 `queued` → `failed/index_interrupted`(50건/tick 상한, 이전 `dead` 후 최신 `succeeded`는 재등록), 모델·청커 버전 변경 재큐, DART 중단 중 실행, 비활성 시 없음 |
| `tests/integration/worker/llm-lane-serialization.test.ts`(신규, 3개) | 실제 러너, `llm` 레인 동시성 1에서 `summary.generate`와 `report.index` 핸들러가 동시에 돌지 않음(P2-26) |
| `tests/integration/worker/handlers-report-registration.test.ts`(수정) | `report.index`가 `deps.reportIndex`가 있을 때만 등록되고 `deps.llm`·제공자와 무관 |
| `tests/integration/system/report-reindex.test.ts`(신규, 53개) | 401/403/429 순서, 400 ×12, 404, 409 `already_indexing`, 409 `not_retryable` ×7, 202 본문·작업·감사 행 같은 트랜잭션, 청크 유지, 동시 3요청 중 202 하나, 외부 `fetch` 없음. `admin-routes.test.ts`·`admin-rate-limit.test.ts`에 라우트 추가 |
| `tests/integration/queries/report-index-status.test.ts`(신규), `status-pipeline.test.ts`(수정) | `reportChunks` 합계, `reportIndexProgress`(목표 모델 청크만), `reportIndexFailures`(방문자 `null`, 순서, 50건 상한, `retryable`, 알 수 없는 코드), 방문자 JSON에 `rcept_no`·코드 없음 |
| `tests/support/embed-fixtures.ts`, `report-doc.ts`, `report-index.ts`(신규) | 결정적 1024차원 임베딩 FakeFetch 경로, 보고서 문서 시드, `llm` 레인 `processNextJob` 루프 |
| `tests/e2e/status.spec.ts`(수정), `tests/e2e/support/status-data.ts`(수정) | "P2-M2: 사업보고서 청크 색인" 13개 × 데스크톱·모바일: 청크·진행률 줄, 방문자 HTML·RSC에 `rcept_no`·오류 코드·라벨·실패 구역·버튼 없음, 관리자 목록·순서·KST 시각·버튼, 빈 상태, 관리자 RSC에 `rcept_no`·코드 없음, axe 심각·치명 0, 가로 스크롤 없음, 제목 단계, 버튼 이름 유일성. 시드는 진행률을 위해 `embed_model='bge-m3'`를 둔다 |

## 현재 테스트 파일 (P2-M3, 2026-12-12, 이슈 #66)

최종 합계(수정 사이클 3 이후): `pnpm test` 단위 1614(66개 파일), `pnpm test:integration` 2469(97개 파일), `pnpm test:e2e` 694(회귀만, 수정 사이클 2 이후 마지막 실행, 수정 사이클 3은 `src/core/qa/numbers.ts`만 바뀌어 생략). `numbers.test.ts`는 66개(수정 사이클 3에서 +9: 합성 수끼리 단위 혼용 금지와 정확 값 규칙). 어떤 테스트도 실제 Ollama, LLM 제공자, OpenDART를 호출하지 않는다(임베딩은 FakeFetch의 `/api/embed` 경로나 주입한 `embed`, 생성은 주입한 `generate` 또는 mock 제공자). 실제 qwen3:8b + bge-m3 확인은 메인 세션의 일회용 DB 점검이다([기능 기록](features/2026-12-10-phase2-report-qa.md)).

| 위치 | 내용 |
| ---- | ---- |
| `tests/unit/qa/prompt.test.ts`(신규) | 프롬프트 구성(질문·문서 구분 블록, 파일 한정 라벨), `neutralizeQaDelimiters`(공백·NBSP·U+3000·탭·개행을 낀 변형, 길이 불변, 구분자가 아닌 `<`는 그대로, 질문 정규화 뒤 변형), 문단·제목·표 맥락의 변형 |
| `tests/unit/qa/numbers.test.ts`(신규) | D7: 숫자 정규화, 한국어 조·억·만 합성 수(정확 값, 표 단위 일치, 합성 환산), 연도 규칙(질문·사업연도·`FY`), 실제 Q1 문장 4개는 경고 없음, "약 35,000억 원" vs "35,000,016,135원"은 경고, 일반 숫자는 인용 조각으로만 확인(500명 vs 5억원 경고), 합성 수끼리 단위를 섞지 않음(500억 vs 5억, 50억 vs 5,000만 경고) |
| `tests/unit/qa/validate.test.ts`(신규) | `validateQaOutput`과 `matchQuotes`: 거부·JSON·스키마·문장 수·길이·인용 수 오류, `model_no_evidence`, 인용 없는 문장 제거, `no_valid_citations`, D7 맥락 전달 |
| `tests/unit/qa/keywords-rrf.test.ts`(신규) | 키워드 추출(조사 제거, 최대 8개, 중복), `fuseRrf` 점수·동점 정렬 |
| `tests/unit/lib/normalize-text.test.ts`(신규) | 이동한 `normalizeText`의 동작 고정 |
| `tests/unit/summaries/error-name.test.ts`(신규, 7개) | `errorName`: 생성자 이름만, 메시지·`err.name` 비사용, 식별자 형식과 64자 상한, null 처리 |
| `tests/unit/server/qa-boundary-lint.test.ts`(신규) | `src/server`, `src/app/api`, `src/components`에서 `core/qa` 임포트를 ESLint가 거부하는 픽스처 |
| `tests/unit/server/no-outbound-static.test.ts`(수정) | 라우트 파일 수 20 → 22, `core/qa` 정적·동적·상대 임포트 금지, Q&A 파일 수집, `src/server/qa` 비임포트 |
| `tests/unit/config/env.test.ts`, `tests/unit/llm/generate-adapters.test.ts`, `tests/unit/server/status-labels.test.ts`(수정) | `QA_DAILY_CAP`(기본 50, 0 허용, 음수·소수·비숫자 거부, 공통·웹·워커 스키마), Q&A 스키마 요청 형태(도구 없음, `schemaName`), 라벨 동기화(`context_budget_too_small` 포함) |
| `tests/integration/db/migration-0009.test.ts`(신규, 13개) | 0008 데이터가 있는 일회용 DB에서의 적용, 열·CHECK·FK·인덱스, 멱등 재실행, 저널 `when`, 새 DB와 증분 적용 동일 |
| `tests/integration/db/schema-constraints.test.ts`(수정, +24) | `qa_question`·`qa_answer` 제약, `qa_question_pending_uq`(동시 삽입 3개 → 1개), 대기로 되돌리는 UPDATE 거부, FK, `llm_call` 유니크, CASCADE, 질문을 지워도 `llm_call` 유지 |
| `tests/integration/db/migration-rollback.test.ts`, `migration-0008.test.ts`(수정) | 롤백 순서 0009 → 0008 → … → 0004, `<!-- test:rollback-0009 -->` 블록 실행, `qa_answer` 인용과 `qa.answer` 작업만 삭제, `llm_call`·감사 행 보존, 깨끗한 재마이그레이션 |
| `tests/integration/qa/question-routes.test.ts`(신규, 65개) | POST 202·400·404·409·401·403·429 순서, 정규화, 원자성, 6개 병렬 → 202 1건 + 409 5건, 사전 조회를 통과한 두 요청(0.4초 트리거로 강제) → 202 1건 + 409 1건(500 없음), DELETE 규칙, 감사 행에 질문 원문 없음 |
| `tests/integration/qa/answer-pipeline.test.ts`(신규, 58개 이상) | 정상 경로(`llm_call`이 `generate` 안에서 `pending`, 이후 `succeeded`), 근거 없음·검증 실패·부분 답변, 인용 오프셋(`document_paragraph.text.slice`), 일일 상한(사전 확인, 0, 상한−1, KST 날짜, 잠금 경로 재집계, 요약 상한과 상호 독립), 제공자·임베딩·설정 실패 코드, 취소, 재실행·삭제·경합, `context_budget_too_small`(임베딩 전, 검색 뒤, mock 제공자), 영속화 실패 위생(`qa.persist_failed`의 정확한 필드), NUL·서로게이트 정화 |
| `tests/integration/qa/retrieval.test.ts`(신규, 29개 이상) | 보고서 범위 검색(보고서 2개 픽스처), 대체·비 `ready` 제외, 임베딩 모델 불일치, 벡터·키워드·RRF 결합, 문단 해석(`unnest`), 예산 채우기와 `budgetSkipped` |
| `tests/integration/qa/retrieval-plan.test.ts`(신규) | 합성 5만 청크(40개 보고서 × 1,250, 롤백되는 트랜잭션)에서 `EXPLAIN` 계획(보고서 PK 또는 트라이그램 GIN만 사용)과 p95(벡터 14.6 ms, 키워드 16.8 ms, 한도 200 ms). **실제 보고서에서는 키워드 레그가 0.72–0.89초였으므로 이 합성 테스트는 그 격차를 드러내지 못한다**([ADR-067](DECISIONS.md)) |
| `tests/integration/queries/qa.test.ts`(신규, 33개) | `getQaQuestions`·`getQaQuestion`·`getQaAskState`: 가시성(방문자는 `admin` null, 진단 열 미선택), 정렬·페이지, 라벨·알 수 없는 코드 대체 문구 |
| `tests/integration/queries/source.test.ts`, `status.test.ts`(수정) | 뷰어가 `qa_answer` 인용을 하이라이트(다른 파일 선택, 다른 `rcept_no` 무시, `summary_bullet` 회귀), `/status`의 `llmCallsToday`는 `filing_summary`만, `qaCallsToday`·`qaDailyCap` |
| `tests/integration/worker/scheduler-qa-sweep.test.ts`(신규, 23개) | 스윕 A·B, 활성 작업 있는 질문은 그대로, DART 중단 중 tick에서도 동작, 두 UPDATE 사이 실패 주입 시 원자성, 100건 제한(롤백되는 DDL 트랜잭션), 동시 스윕 |
| `tests/integration/worker/llm-handlers.test.ts`, `llm-lane-serialization.test.ts`, `tests/integration/jobs/priority-order.test.ts`(수정) | `qa.answer` 등록 조건(`llm` 없이 `qa`만 주면 정확한 오류), `llm` 레인에서 `qa.answer`·`summary.generate`·`report.index` 동시 실행 없음, 클레임 순서 20 > 10 > 0 |
| `tests/integration/summaries/summary-pipeline.test.ts`(수정) | `summary.persist_failed`의 정확한 필드(`rceptNo`, `code`, `errName`), 정화 |
| `tests/support/qa.ts`(신규), `tests/support/web.ts`(수정) | Q&A 시드와 하니스, `installWebDeps`에 선택 항목 `qaDailyCap`·`llmDailyCap` 추가(기본값 불변) |

테스트 변경 중 의도된 단언 변경(약화 아님): 뷰어가 `qa_answer` 인용을 무시한다는 기존 테스트를 하이라이트 테스트로 교체(M3-16이 의도적으로 뒤집은 동작), 영속화 실패 로그의 정확한 필드 집합에 `errName`·`budgetSkipped` 추가, 구분자 무력화 기대값(`<` → `＜`, 공백 변형 포함). 기존 테스트를 건너뛰거나 삭제하거나 제한 시간을 늘리지 않았다.

### 실행 방법

1. `docker compose up -d` (Postgres `127.0.0.1:54339`)
2. `pnpm db:migrate:test` (테스트 DB 마이그레이션)
3. `pnpm test` / `pnpm test:integration` / `pnpm test:e2e`

### 테스트 DB 안전 장치

`TEST_DATABASE_URL`의 DB 이름은 반드시 `_test`로 끝나야 하며(예: `dart_api_test`), 그렇지 않으면 테스트 지원 코드가 truncate를 거부한다.

## 현재 테스트 파일 (P2-M4, 2026-12-12, 이슈 #69)

최종 합계: `pnpm test` 단위 1642(68개 파일, P2-M3 대비 +28: `qa-query` 13, `qa-ui-text` 9, 정적 검사 6), `pnpm test:integration` 2469(97개 파일, 회귀만, 서버 코드 변경이 없어 수정 사이클 1에서는 다시 실행하지 않음), `pnpm test:e2e` 898(데스크톱·모바일 `qa.spec.ts` 110 + 교차·화면 스펙 350 + 나머지 화면 스펙 432 + `no-encryption-key` 6). 어떤 테스트도 외부 서비스를 호출하지 않는다. 서버 변경이 없어 통합 테스트는 추가하지 않았다.

| 위치 | 내용 |
| ---- | ---- |
| `tests/e2e/qa.spec.ts`(신규, 프로젝트당 55개) | `M4-1` 내비게이션 `aria-current`·잘못된 id 404·비정규 `?page` 리다이렉트·범위를 넘은 쪽, `M4-2` 이력 20건·최신순·상태 라벨·KST 시각·쪽 이동, `M4-3` 방문자 가시성(폼·삭제·선택지 없음, 방문자 HTML과 RSC 페이로드에 관리자 필드 없음, 관리자 대조군), `M4-4` 질문 폼 상태(비활성 보고서, 보고서 없음, 제공자 `none`, 대기 질문, 카운터, 501자, 일일 상한 경고), `M4-5` 질문 흐름(키보드 제출, 202 대화상자, 질문 1행 + 작업 1건 + 감사 1행, 중복 제출), `M4-6` 폴링(대기 → 최종 상태 10초 이내, live region 문구와 같은 DOM 노드), `M4-7` 답변 보기(AI 라벨, 부분 안내, 문장별 숫자 경고, 인용 링크), `M4-8` 근거 없음·실패 상태의 고정 문구와 관리자 전용 상세, `M4-9` 인용 → 뷰어 `<mark id="quote">` 하나 + 포커스·다른 `rcept_no` 인용 무시, `M4-10` 삭제(2단계, 성공 대화상자, 인용 삭제와 `llm_call` 유지, 생성 중 행 409, 404, 마지막 행 삭제, 2쪽 마지막 행 삭제), `M4-12` axe 폼 상태 |
| `tests/e2e/support/qa-data.ts`(신규) | `resetQaData`, `seedQaReport`, `seedQaQuestion`(모든 상태), `completeQaQuestion`(폴링 테스트용 SQL 전이), `setQaStatus`, `addQaLlmCalls`, 상수 `QA_XSS`·`LONG_TOKEN`. SQL·Drizzle 삽입만 사용하고 워커 코드는 가져오지 않는다 |
| `tests/e2e/support/matrix.ts`(수정) | 화면 매트릭스 8 → 13개 페이지(`Q&A 이력`, `Q&A 답변`, `Q&A 근거 없음`, `Q&A 실패`, `Q&A 생성 중`, 방문자·관리자). `a11y`·`responsive`(1280/375)·`key-leak`가 자동으로 덮는다. `MatrixData.qa`로 id 노출 |
| `tests/e2e/xss.spec.ts`(수정) | `/qa`, `/qa/{id}`(관리자 반복) + 방문자에게 질문·문장·인용문이 리터럴로 렌더링되고 실행·주입 요소가 없으며 `<title>`에 질문이 없음 |
| `tests/e2e/status.spec.ts`, `tests/e2e/llm-settings.spec.ts`(수정) | `/status`의 `오늘 요약 LLM 호출`·`오늘 Q&A 호출`(방문자·관리자, 옛 라벨 없음, 3×2 그리드와 375px 한 열), `llm-settings.spec.ts`의 로케이터를 새 라벨로 변경 |
| `tests/unit/lib/qa-query.test.ts`(신규, 13개) | `parseQaQuery`·`serializeQaQuery`·`qaHref`: 기본값, 잘못된 값, 범위 맞춤, 왕복 |
| `tests/unit/server/qa-ui-text.test.ts`(신규, 9개) | `QA_FAILURE_DETAIL`·`QA_PENDING_DETAIL`이 비어 있지 않고 모든 `QA_ERROR_LABELS` 값과 다름(방문자 페이로드 테스트가 우연히 통과하지 않도록), `QA_STATUS_TONES`가 `QA_QUESTION_STATUS_KEYS`마다 키를 가짐 |
| `tests/unit/server/no-outbound-static.test.ts`(수정) | 새 Q&A 화면 파일이 수집 대상에 있음, `dangerouslySetInnerHTML`·`style=` 금지 범위 확장, `getQaAskState`는 `src/app/qa/page.tsx`만 가져옴, 상세 페이지가 `includeAdminDetails: session.isAdmin`을 넘김, `src/components/qa/*`가 `@/server/queries`를 가져오지 않음, 라우트 파일 수 22 |

실행 메모: `qa.spec.ts`는 시드를 직접 만들기 때문에 같은 DB를 쓰는 다른 실행(브라우저 QA 포함)과 동시에 돌리면 상태가 사라진다. 이 화면의 컴포넌트 단위 테스트는 없다(E2E와 정적 검사가 덮음).

## 현재 테스트 파일 (P2-M5, 2026-12-14, 이슈 #72)

최종 합계: `pnpm test` 단위 1859(73개 파일, P2-M4 대비 +217), `pnpm test:integration` 2502(98개 파일, +33), `pnpm test:e2e` 818(회귀만, UI 변경 없음). `lint`, `format:check`, `typecheck`, `build`, `build:worker` 통과. 브라우저 QA는 화면 변경이 없어 해당 없음. E2E 합계는 P2-M4 기록(898)보다 80 적다. 확인됨: `npx playwright test --list` 기준 전체 E2E는 818개(18개 파일)이며 E2E 파일은 develop 이후 바뀌지 않았다. P2-M4의 898은 나눠 실행한 묶음(110 + 350 + 432 + 6)을 더한 값으로, 묶음끼리 80개가 겹쳐 두 번 세어졌다. 실제 테스트 수는 그때도 818개였다.

| 위치 | 내용 |
| ---- | ---- |
| `tests/unit/qa/prompt.test.ts`(수정) | 호모글리프 구분자 행렬([ADR-078](DECISIONS.md)): `<` 닮은꼴 11종 × `/` 닮은꼴·틈 문자열·태그 이름(소문자·대문자·혼합·전각) 조합마다 출력 길이 불변과 `<` 하나만 `＜`로 바뀜, 상수 고정, 빠른 경로(`normalize` 미호출), 구분자가 아닌 닮은꼴(`〈표〉`, `≤document` 등) 불변, `buildQaInput` 예산 불변, 수용한 잔여(Cyrillic·Greek·이름 안 zero-width) 고정, 보조 평면 글자(수학용 영숫자) 태그 이름과 잘린·외톨이 서로게이트 입력 |
| `tests/unit/qa/validate.test.ts`(수정) | `stripParagraphMarker`와 표지가 붙은 인용의 검증([ADR-080](DECISIONS.md)): 표지 모양별 제거, 한 번만 제거, 중간·잘못된 표지 불변, 같은 본문 문단 중 표지가 가리키는 문단 우선, 모르는 `para_id` 폴백, 5자 미만·300자 초과, 중복 인용 한 번으로 셈, D7 경고 계산에서 표지 숫자 제외(+33) |
| `tests/unit/shared/logger-mask.test.ts`, `tests/unit/jobs/describe-error.test.ts`(신규), `tests/unit/server/http-error-redaction.test.ts`(신규), `tests/support/db-errors.ts`(신규) | DB 오류 위생([ADR-079](DECISIONS.md)): SQLSTATE·제약·테이블 유지, 쿼리·파라미터·메시지·`detail` 제거, 연결 수준 오류의 `causeName`·`causeCode`(원인 메시지 없음, 잘못된 코드 거부), 웹 `http.unhandled_error`·`http.app_error`, 일반 오류 형식 불변 |
| `tests/integration/jobs/last-error-redaction.test.ts`(신규, 실제 DB) | 실제 `22P02`(`SELECT ${센티널}::int`)로 `jobs.last_error`와 작업 로그에 센티널·쿼리 문장이 없고 `22P02`가 남음, 실제 `23505` 제약 이름만 남음 |
| `tests/integration/worker/scheduler-report-index-sweep.test.ts`(수정) | R2-1([ADR-081](DECISIONS.md)): `ready` + 모델·청커 변경 + 마지막 작업 `dead`는 `failed`가 아니라 `queued`로 등록, 혼합 tick, `finished_at >= updated_at` 판정(`queued` 이전에 끝난 `dead`는 무시, 이후는 `failed/index_interrupted`, 최신 종료 작업만 인정), 55개 보고서 3 tick 초과분 시나리오. 시각은 SQL로 고정 |
| `tests/integration/qa/retrieval.test.ts`(수정) | 키워드 레그 K5([ADR-076](DECISIONS.md)): IDF(희귀 키워드 우선), 키워드 합, tf 동점, `chunk_no` 결정적 순서, df=0 기여 없음, `DISTINCT`, `%`·`_`·`\` 리터럴, 독립 구현 점수식과 순위 일치, 보고서 범위·`is_current`·`ready`, 대소문자 접기 7개(양방향·혼합·tf·df·중복 제거·한글 불변). 기존 고정 동작 5개는 변경 없이 통과 |
| `tests/integration/qa/retrieval-plan.test.ts`(수정) | 제품 SQL 빌더(`vectorLegQuery`, `keywordLegQuery`)를 직접 `EXPLAIN`. 키워드 인덱스 단언을 PK 접두 하나로 좁히고 trgm GIN 부재를 확인(0010 이전에는 인덱스가 있어도 쓰지 않음을 확인했고, 0010 이후에는 인덱스 자체가 없으며 다시 생겨도 쓰지 않아야 한다는 가드로 남겼다, [ADR-082](DECISIONS.md)). 1,250청크 현실형 블록 추가(해시 기반 한글 본문, 키워드 df 목표 ±허용, p95 < 200 ms). 지연 단언 메시지에 `loadavg`를 포함 |
| `tests/unit/eval/qa-eval-lib.test.ts`, `tests/unit/eval/eval-db-guard.test.ts`(신규) | 평가 스크립트의 순수 부분: 골든·라벨 검증, 순위·지표 함수, 게이트 계산(`ceil`·부동소수 경계), 허용 출처·OpenDART 호출 상한·`redirect:'error'` 강제·`assertOllamaOnly`, 변형 선택 규칙 1–4, DB URL 가드(`localhost:54339`, `dart_api_eval`만, 비밀번호가 오류에 없음), 캐시 파일 이름 |
| `tests/unit/tooling/eval-not-in-ci.test.ts`(신규) | `src/`가 `scripts/eval`을 가져오지 않음, `scripts/eval` 아래 테스트 없음, `test*` 스크립트와 훅·vitest·playwright 설정이 평가를 참조하지 않음, `eval:qa`만 평가를 호출 |

### P2-M5 평가 실행 (로컬 전용, CI 아님)

평가는 테스트가 아니며 `pnpm test*`에 포함되지 않는다. 실제 OpenDART 호출(색인 단계, 최대 3회)과 로컬 Ollama(`bge-m3`, `qwen3:8b`), 로컬 Docker PostgreSQL(`localhost:54339`의 일회용 `dart_api_eval`)이 필요하다. 결과와 해석은 [평가 결과](research/2026-12-14-p2-m5-qa-eval.md).

| 단계 | 명령(환경 변수는 이름만) | 설명 |
| ---- | ------------------------ | ---- |
| 색인 | `EVAL_CACHE_DIR=<저장소 밖 디렉터리> pnpm eval:qa --phase=index` | `dart_api_eval` 생성·마이그레이션, 삼성전자 보고서 수집·색인(OpenDART 2회), 캐시 `pg_dump`(0600, 디렉터리 0700). 이미 있으면 `--recreate` 없이는 거부 |
| 복원 | `pnpm eval:qa --phase=restore` | 캐시에서 DB를 복원(OpenDART 0회). 이전 답변 실행이 중단되어 `already_pending`이 나면 먼저 실행 |
| 측정 | `pnpm eval:qa --phase=measure --golden=<경로> --expect-sha256=<해시> --variants=K0,K1,...` | 키워드 문서 빈도, `EXPLAIN`, 변형별 지연(질의당 예열 3 + 측정 30), K0 대비 출력 동등성. `--variants`로 나눠 실행하면 `measure.json`에 합쳐진다 |
| 검색 | `pnpm eval:qa --phase=retrieval --golden=<경로> --labels=<경로> --variants=K0,K1,K3,K4,K5` 또는 `--variants=product` | 3방식 지표와 질문별 순위. `product`는 다른 변형과 함께 쓸 수 없다 |
| 답변 | `pnpm eval:qa --phase=answer --golden=<경로> --labels=<경로>` | 질문 14개를 순서대로 `createQaQuestion`으로 등록하고 `qa.answer`를 소진한다(질문당 1~2분). 다른 부하(테스트 스위트 등)와 동시에 돌리지 않는다 |
| 삭제 | `pnpm eval:qa --phase=drop` | `dart_api_eval` 삭제(캐시 덤프는 남김) |

- 스크립트는 `tsx --conditions=react-server`로 `server-only`를 해소한다. 원본 출력은 `spikes-output/p2m5-eval/`(gitignore)에 쓰인다.
- 가드: 비로컬 DB·다른 DB 이름 거부, 허용 출처 외 네트워크 차단, OpenDART 상한 3회(색인에서만), 생성은 `ollama`/`qwen3:8b`만, 종료 시 두 모델 언로드와 `/api/ps` 확인. 이 가드의 순수 부분은 위 단위 테스트가, 실제 동작은 평가 출력이 근거다. CLI 자체(`qa-eval.ts`의 `parseVariants`, 덤프-언로드 순서, `already_pending` 안내)와 캐시 덤프·복원은 자동 테스트가 없다.
- 위 명령의 `<경로>`는 골든·라벨 파일(`docs/research/data/p2-m5-golden-blind.json`, `p2-m5-gold-labels.json`)이다. 결과 파일에 질문 텍스트가 필요하면 골든 파일만 읽는다.

## 현재 테스트 파일 (P2-M5 이월 정리, 2026-12-15, 이슈 #75)

| 파일 | 내용 |
| ---- | ---- |
| `tests/integration/db/migration-0010.test.ts`(신규, 일회용 DB `dart_api_m0010_test`) | [ADR-082](DECISIONS.md): 저널 태그(idx 9 `0009_p2_qa`, idx 10 `0010_p2_drop_chunk_trgm`) 고정. 0009 상태 폴더에서 trgm GIN(`gin_trgm_ops`)과 PK가 있고 기록이 10행임을 먼저 확인한 뒤 전체 폴더를 적용하면 `report_chunk` 인덱스가 PK뿐이고 청크·보고서 행이 같으며 PK·CHECK·FK가 `convalidated`, `pg_trgm`과 `corp_name_trgm_idx`가 남고 기록 11행, 재실행 멱등, 마지막 두 행이 `[when10, when9]`, 빈 DB에 전체 체인을 적용해도 같은 인덱스·제약 집합 |
| `tests/integration/db/migration-rollback.test.ts`(수정) | `rollback-0010` 블록을 **가장 먼저** 실행: 인덱스가 `gin_trgm_ops`로 복원되고 `when10` 기록만 지워지며 행·확장이 그대로. 문서 검사: 표지 존재, `created_at`이 저널 `when10`, 자리표시 없음, `when10 > when9`, 순서 정규식 `0010 → 0009 → … → 0004`, `0009`로 시작하는 옛 순서 문구 없음, 블록이 인덱스 복원만 하고 `COMMIT`으로 끝남. 재마이그레이션이 0004~0010을 다시 적용(11행)하고 인덱스는 다시 없어짐 |
| `tests/integration/db/schema-constraints.test.ts`, `migration-0008.test.ts`, `migration-0009.test.ts`(수정) | 인덱스 목록은 PK뿐(trgm 없음, HNSW·IVFFlat 없음). 마이그레이션 기록 수 10 → 11, 마지막 두 행 `[when10, when9]`. 0008이 trgm 인덱스를 만드는 것은 `migration-0010.test.ts`의 사전 확인이 덮는다 |
| `tests/unit/qa/numbers.test.ts`(수정) | [ADR-083](DECISIONS.md): 날짜(월·일) 맥락 — 통과 P1~P10(점·하이픈·슬래시 날짜, 기간 약식, `fiscalPeriod` 기말·윤년, 질문 날짜), 경고 N1~N13(월·일 불일치, 비날짜 숫자, 합성 수·주당 값 오류, `2,025.12`·`2025.5`, 쉼표 월 목록), 무효한 `fiscalPeriod` 무시, 수정 사이클 1(기말 사용 조건, "M월 D일" 쌍, 서로 다른 날짜 섞기 경고)과 수정 사이클 2(기말 충돌 규칙: 한글 인용 날짜 `2025년 6월 30일` 경고와 같은 기말 날짜 통과 대조, 인용 `2025.12` 통과, `2025.06`·`2024.12`·`2025.12.30`·`6월` 경고, `12월` 통과, 기간 시작 날짜가 기말을 막는 남은 보수적 경우 고정). 기존 사례는 그대로 통과 |
| `tests/unit/qa/validate.test.ts`, `tests/integration/qa/answer-pipeline.test.ts`(수정) | `fiscalPeriod` 배선: `validateQaOutput`이 기말을 월·일 검사에 전달(있으면 경고 0, 없으면 1). 파이프라인에서 날짜 없는 인용과 보고서 `fiscalPeriod '2025.12'`에 "12월 31일"은 `number_warning=false`, "12월 30일"은 `true` |
| `tests/integration/qa/retrieval-plan.test.ts`(수정) | [ADR-085](DECISIONS.md): `measureBlocks`(최대 3블록, 한 블록이라도 p95 < 200 ms면 통과). 50k 블록은 벡터·키워드 레그를 각각 판정하고 정확성 단언은 모든 블록에서 확인, 현실형 블록도 같다. 한도 200 ms, 표본 수, 계획 단언은 불변. 실패 메시지는 모든 블록의 p95와 `loadavg`를 보여 준다 |

실행: `pnpm exec vitest run --project integration tests/integration/db/migration-0010.test.ts tests/integration/db/migration-0009.test.ts tests/integration/db/migration-0008.test.ts tests/integration/db/migration-rollback.test.ts tests/integration/db/schema-constraints.test.ts`, `pnpm exec vitest run --project unit tests/unit/qa/numbers.test.ts tests/unit/qa/validate.test.ts`, `pnpm exec vitest run --project integration tests/integration/qa/`. 통합 스위트는 공유 DB `dart_api_test`를 쓰므로 동시에 돌리지 않는다. 최종 결과: 단위 1902(73개 파일), 통합 2517(99개 파일), `typecheck`/`lint`/`format:check`/`build`/`build:worker` 통과.

## 현재 테스트 파일 (P3-M1, 2026-12-15, 이슈 #84)

OpenDART는 모의 `fetch`만 사용한다(실호출 없음). 공용 하네스는 `tests/support/fin-bulk.ts`.

| 파일 | 내용 |
| ---- | ---- |
| `tests/unit/financials/{parse,accounts,plan}.test.ts` | 금액 `bigint`·`-`/빈 값 null·int64 범위, 기간 날짜, 계정 매핑과 `net_income` 순위·중복, 회계연도 창·갱신·`retry`·`requestedAt`·순서 |
| `tests/unit/server/financials-boundary-lint.test.ts` | 웹 코드가 `core/financials`를 임포트하지 못하게 하는 ESLint 경계 |
| `tests/unit/config/env.test.ts`, `tests/unit/server/no-outbound-static.test.ts`(수정) | `FIN_BULK_*` 검증, 라우트 파일 수 22 → 23 |
| `tests/integration/opendart/multi-acnt-client.test.ts` | 쉼표 목록·파라미터 검증·013·HTML-200 `DartUnparseableResponseError`·원장 `fin_bulk`·소프트 상한·중단 |
| `tests/integration/financials/bulk-load.test.ts` | 적재·분할 재시도(≤7회)·실패 집계·재실행 변경 0·정정 덮어쓰기·`retry` |
| `tests/integration/financials/bulk-load-resume.test.ts` | 커서 재개, 소프트 상한·양보, 수동 `requestedAt`, 이전 형식 payload |
| `tests/integration/financials/persist.test.ts` | 다중 청크 upsert, `failures` 50건 절삭, stale delete 범위 |
| `tests/integration/financials/refresh-route.test.ts` | 401 → 403 → 429 → 412 → 409 → 202, 동시 요청에서 작업 1건 |
| `tests/integration/worker/scheduler-fin-bulk.test.ts` | 스케줄러 등록 조건·재시도 간격·`retry` 등록 |
| `tests/integration/queries/status-fin.test.ts` | `StatusDTO.finBulk`, 방문자 SQL이 `failures`를 선택하지 않음 |
| `tests/integration/db/migration-0011.test.ts`(일회용 DB `dart_api_m0011_test`) | 0011 테이블·제약·롤백 |
| `tests/integration/db/migration-rollback.test.ts`, `schema-constraints.test.ts`, `migration-0008/0009/0010.test.ts`(수정) | 0011 롤백 블록을 가장 먼저 실행(기록 12행), 새 테이블 CHECK·PK·FK 없음 |
| `tests/integration/{opendart/ledger-softcap,jobs/runner,worker/handlers-report-registration,worker/llm-handlers,workspace/backfill-handler}.test.ts`(수정) | `fin_bulk` 소프트 상한, `fin.bulk_load` 등록·dart 레인 |
| `tests/e2e/status.spec.ts`, `tests/e2e/key-leak.spec.ts`, `tests/e2e/support/{status-data,matrix}.ts`(수정) | `/status` 재무 섹션(빈 상태, 공개 집계, 방문자 HTML·RSC에 실패 데이터 없음, 관리자 실패 목록, 버튼 202/409, 키보드), a11y·반응형 매트릭스에 fin 시드 포함 |

2026-12-15 최종 결과: 단위 2007(77개 파일), 통합 2683(107개 파일), E2E 848.

## 현재 테스트 파일 (P3-M2, 2026-12-15, 이슈 #87)

OpenDART·LLM 호출 없음. 통합·E2E는 테스트 DB `dart_api_test`만 쓴다.

| 파일 | 내용 |
| ---- | ---- |
| `tests/unit/lib/compare-query.test.ts`(36) | URL 파싱·문제 코드(`invalid_format` 20자 절삭, `same_company`), `unit`/`basis` 기본값, 직렬화·`compareHref` 왕복 |
| `tests/unit/lib/compare-metrics.test.ts`(142) | 포맷(2^53 초과 정확성, 0에서 먼 쪽 반올림, `-0`), 고정 21행 순서, `COMPARE_ACCOUNT_KEYS ⊆ FIN_ACCOUNT_KEYS`, 영업이익 우선순위·각주, 비율 6개 × 정상·0·음수·결측(분모 조합 전수), YoY 부호 3×3 × 3지표, 기준·통화 처리, 차이 열 차단, 안내·링크 불변식 |
| `tests/unit/server/compare-static.test.ts`(10) | `fetch`·워커 임포트·쓰기 SQL·`innerHTML`·`Number` 변환 없음, 실제 파일 ESLint |
| `tests/unit/server/no-outbound-static.test.ts`(수정) | 라우트 파일 수 23 → 24. `api/compare/**`는 `runRoute`와 `assertSameOrigin(req)`가 필수이고 `requireAdmin`이 없어야 하며 GET만 허용하는 명시적 허용 목록. 나머지 라우트는 계속 `requireAdmin(req)` 필요 |
| `tests/unit/docs/readme-routes.test.ts`(기존) | README 표에 `GET /api/compare/companies/search` 행이 있어야 통과 |
| `tests/integration/queries/compare.test.ts`(30) | 연도 창·회사·사실값·출처(`/filings` 대 DART), 일관성(`SHOW transaction_isolation` = `repeatable read`, `read_only` = `on`, 두 문장 사이 커밋 비가시), ADR-047(`failures` 미조회), 2^53 초과 금액 |
| `tests/integration/compare/search-route.test.ts`(32) | 방문자 200과 데이터 필터, 400 9건, 403 6건, 관리자 검색 불변 |
| `tests/integration/queries/compare-no-side-effects.test.ts`(3) | 모든 표 행 수 불변, `fetch` 스파이 미호출 |
| `tests/integration/queries/compare-perf.test.ts`(7) | 약 544k행 시드, 실제 SQL `EXPLAIN`(`fin_key_account`에 `Seq Scan` 없음, `fin_key_account_pk`만, 인덱스 1개), `getCompare` p95 13.4 ms, 검색 p95 8.0 ms |
| `tests/integration/qa/retrieval-plan.test.ts`(수정) | `measureBlocks`·`loadNote`·`BlockMeasure`를 `tests/support/measure.ts`에서 임포트(이동만, 단언 약화 없음) |
| `tests/support/compare-seed.ts`, `tests/support/measure.ts`(새) | 통합 시드와 `tableCounts`, 지연 측정 헬퍼(`measureBlocks`, `p95`) |
| `tests/e2e/compare.spec.ts`(35 × 2 프로젝트), `tests/e2e/support/compare-data.ts`, `tests/e2e/support/matrix.ts`(수정) | 행·열·단위·반올림, 비율·YoY, 기준 토글(URL 유지), 결측·빈 상태, 비KRW·금융업·비12월 결산, 키보드 검색(다른 슬롯 회사 제외), 바꾸기·지우기·칩, 잘못된 URL 4종(200, XSS 텍스트), 부작용 없음, 출처 링크(접근 가능한 이름이 "보기"로 시작, 저장된 공시 링크에 `aria-label` 없음), axe·375px 가로 스크롤 없음. 행렬에 비교 페이지 5개(빈, 정상 쌍, 기준 혼합·USD, 금융업·자본잠식, 잘못된 입력) × 방문자·관리자를 추가해 a11y·responsive·key-leak·auth-mutations가 함께 돈다 |

2026-12-15 최종 결과(2회차): 단위 2195(80개 파일), 통합 2755(111개 파일), E2E 918(데스크톱·모바일·`no-encryption-key`). 1회차는 결함 D1~D3(프런트엔드)과 README 고정 1건으로 `FAIL`이었다.

알려진 한계: 클라이언트 같은 회사 선택 방어(`compare-same-guard`)는 UI가 다른 슬롯 회사를 제외하므로 간접적으로만 검증된다(컴포넌트 테스트 프레임워크 없음). 공개 검색의 요청 제한 테스트는 없다(이월 Q5). P3-24 골든 점검은 P3-M4로 미뤘다. 성능 시드는 계획의 644k행이 아니라 약 544k행이다(OFS 전용 31%와 16개 키를 유지, 실제 약 340k의 1.6배).

## 현재 테스트 파일 (P3-M3, 2026-12-16, 이슈 #90)

OpenDART·LLM 실호출 없음(가짜 `/fnlttSinglAcntAll.json` fetch만). 통합·E2E는 테스트 DB `dart_api_test`와 일회용 DB만 쓴다. 공용 하네스는 `tests/support/fin-full.ts`(`fullRowsFor`, `createFullHarness`, `seedSnapshot`).

| 파일 | 내용 |
| ---- | ---- |
| `tests/unit/financials/full-rows.test.ts`(28) | 정규화: 금액 십진 문자열(2^53+1), `''`/`-` → null, 범위 밖·형식 오류 → 거부, 길이 상한, 비표준 id 개수, 다른 `corp_code` 거부, SCE 상세 |
| `tests/unit/financials/full-plan.test.ts`(23) | 대상 항목: 없는 항목, `{L, L−1}` 주간 갱신, 실패 쿨다운 15분/1시간/6시간/24시간, `manual`의 `attempted_at >= requestedAt` 건너뛰기 |
| `tests/unit/lib/full-statement-view.test.ts`(57) | 정렬(표준 `account_id`, IS+CIS 합침, 중복 id, 앵커 병합, 비표준 본문), 기준·통화 안내, 열 상태와 안내(관심 회사 여부별 힌트), 단위·반올림, 2^53+1 `won`, `NaN`/`Infinity`/`-0` 없음 |
| `tests/unit/lib/full-statement-query.test.ts`(30), `tests/unit/lib/fin-full-labels.test.ts`(4) | URL 기본값·문제 코드·직렬화, 관리자 오류 라벨(`all_rows_rejected`, `unstorable_response` 포함) |
| `tests/unit/server/full-statement-static.test.ts`(24) | 웹 파일이 `core/financials`·`opendart`를 임포트하지 않음, 읽기 모델이 `fin_raw_statement`를 참조하지 않음, 금액에 `Number(` 없음, `dangerouslySetInnerHTML` 없음 |
| `tests/integration/opendart/full-statement-client.test.ts`(30) | 쿼리 문자열(`fs_div` 포함), 시도마다 원장 1행(`fin_full`, `corp_code`), 013, HTML-200, 크기 상한, 파라미터 `TypeError`(원장 전) |
| `tests/integration/financials/fetch-full.test.ts`(35) | 항목 10개 적재, 재실행 변경 0(`rows`·`rcept_no`·`updated_at`), 정정 → 새 원본 버전, 항목 실패 후 계속, 소프트 상한 KST 일 단위 재개, 중단·취소·양보, 모두 거부 → `all_rows_rejected`(기존 `ok` 보존), 빈 목록 → `no_data`, `\u0000` → `unstorable_response`(롤백·계속), 로그에 본문·키 없음, 110회 |
| `tests/integration/financials/full-sweep.test.ts`(26) | `FIN_FULL_ENABLED` 게이트, 활성 관심 상장사만, 디듀프, 15분 작업 실패 쿨다운, 제거된 회사 제외 |
| `tests/integration/financials/full-route.test.ts`(33) | 401 → 403 → 429 → 400 → 404 → 409 → 202, 엄격 본문, 423·감사 행 없음, 동시 요청에서 작업 1건 |
| `tests/integration/queries/full-statements-read.test.ts`(30) | DTO 모양, 방문자 DTO에 관리자 열 없음(SQL에서 NULL), 대기 플래그, 결산일, 출처 링크 선택, `fin_raw_statement` 미조회 |
| `tests/integration/queries/full-statements-no-side-effects.test.ts`(3) | 보기가 행·작업·원장·`llm_call`·감사·버킷을 바꾸지 않음, 읽기 전용 `REPEATABLE READ` 트랜잭션 |
| `tests/integration/queries/full-statements-perf.test.ts`(6) | 스냅숏 2,000개(행 230개) 시드, 실제 SQL `EXPLAIN`(`Seq Scan` 없음, 인덱스는 `fin_full_statement_pk` 하나), p95 약 11.9 ms(한도 200 ms, `P95_LIMIT_MS` 명시) |
| `tests/integration/db/migration-0012.test.ts`(9, 일회용 DB `dart_api_m0012_test`) | `0011` 상태 DB에서 `0012` 적용, 새 테이블 2개만 추가, 기존 구조·행 불변, 열 타입·PK·CHECK 17개·FK 없음·PK 인덱스만, 멱등, 빈 DB 결과 일치 |
| `tests/integration/db/migration-rollback.test.ts`(55, 수정), `schema-constraints.test.ts`(244, 수정) | `rollback-0012` 블록을 가장 먼저 실행, 체인 0012 → 0004, 저널 `when` 일치, `fin_full` 원장 행·0011 테이블 보존, 재마이그레이션. 새 테이블 PK·CHECK 전부·22001·23502·FK 없음 |
| `tests/integration/db/migration-0008/0009/0010/0011.test.ts`(수정) | 이력 12 → 13행, 마지막 행 0012. `migration-0011`은 잘린 저널 폴더(`folder0011`)로 0011까지만 적용 |
| `tests/integration/{opendart/ledger-softcap,workspace/backfill-handler,worker/handlers-report-registration,worker/llm-handlers}.test.ts`(수정) | `fin_full` 소프트 상한 목록, `fin.fetch_full` 등록·dart 레인 |
| `tests/unit/server/no-outbound-static.test.ts`(수정) | 라우트 파일 수 24 → 25 |
| `tests/e2e/compare-statements.spec.ts`(33 × 2 프로젝트), `tests/e2e/support/full-statement-data.ts` | S11 흐름(관리자 버튼 → 202 대화상자 → 대기 → 시드로 완료 → 폴링 갱신 → 정렬 표), 방문자 HTML·RSC에 관리자 컨트롤·경로·오류 분류 없음, 상태별 인라인 안내(관심 회사 여부별 힌트), 탭·연도·기준·통화 안내, 출처 링크, 부작용 없음, 라벨 있는 스크롤 영역·`th scope`·axe·375px·키보드 |
| `tests/e2e/{xss,key-leak}.spec.ts`, `tests/e2e/support/{matrix,status-data}.ts`(수정) | 계정명 XSS 텍스트 렌더, `/compare`·`/compare/statements`를 키 누출 검사 경로에 추가, 행렬에 `/compare/statements` 6개 페이지(방문자·관리자), `resetStatusData`가 새 두 테이블도 비움 |

2026-12-16 최종 결과(2회차): 단위 2361(86개 파일), 통합 2972(119개 파일, 약 298초 단독), E2E 994(20개 파일, 데스크톱·모바일·`no-encryption-key`). 1회차는 단위 2356, 통합 2968, E2E 992였다. 수정 1회차에서 `fetch-full.test.ts` +4, `full-statement-view.test.ts` +1, 새 `fin-full-labels.test.ts` 4개가 늘었다.

알려진 한계: `fin.fetch_full`을 실제 워커 루프(claim → handler → DB)로 도는 스모크 테스트는 없다. `22P05` 외 `22P02`·`22021`의 분류와, 데이터 예외가 아닌 DB 오류가 여전히 작업을 실패시키는지는 별도 테스트가 없다(DB 오류 주입 하네스 없음). 대체됨 (2026-12-16, [ADR-113](DECISIONS.md)): ~~`/compare` E2E 스펙은 2021–2025를 하드코딩해 2027-01-01(KST)에 깨진다~~ P3-M4에서 연도 하드코딩을 제거했다(원래 가설은 재현되지 않음). 관리자 429는 통합 테스트만 커버한다. P3-24 골든 점검은 P3-M4다.

## 현재 테스트 파일 (P3-M4, 2026-12-16, 이슈 #96)

OpenDART·LLM 실호출 없음(골든 평가 `eval:fin`은 테스트가 아니라 로컬 평가이며 CI에 없다). 통합·E2E는 테스트 DB `dart_api_test`와 일회용 DB만 쓴다.

| 파일 | 내용 |
| ---- | ---- |
| `tests/unit/lib/compare-csv.test.ts`(76) | BOM·CRLF·RFC 4180 따옴표·12열 헤더, 수식 접두(`= + - @` 탭 CR → `'`), 숫자 셀은 음수도 접두 없음, 숫자 형식이 틀리면 텍스트로 낮춤, 행 종류별 값·단위·비고(전환·빈 셀 사유), 파일 이름 |
| `tests/unit/lib/compare-chart.test.ts`(67), `tests/unit/components/compare-chart-render.test.ts`(12, `renderToStaticMarkup`) | BigInt 좌표(2^53 초과 포함), 0 포함 영역·0선, 빈 셀로 선 끊김, `currency_mixed`/`no_values` 상태, 18개 지표, 단일 회사, 마크업의 `<title>`·`<desc>`·`<figcaption>`·범례·`style=` 없음 |
| `tests/unit/lib/compare-query.test.ts`, `full-statement-query.test.ts`(수정) | `metric` 기본값·조용한 대체·직렬화 순서·`compareExportHref`, 깊은 동등 비교의 `metric: 'revenue'` |
| `tests/unit/lib/compare-metrics.test.ts`(수정) | 값 셀 `exact`/`measure`, `formatAmountBig(exact, unit)`이 `text`와 같음, H19 `non_krw` 안내 문구(4) |
| `tests/unit/lib/full-statement-view.test.ts`(수정) | H7 `rejectedCount`·`fraction_rejected` 안내(원화가 아닌 `ok` 열만, 통화 목록 `(JPY, USD).`, 버려진 행 사례) |
| `tests/unit/server/compare-static.test.ts`, `no-outbound-static.test.ts`(수정) | `compare-csv.ts`·`compare-chart.ts`를 `FILES`와 `Number(` 금지 목록에 추가, `CompareChart.tsx`의 `style=` 금지·색 토큰·SVG 접근성 마크업·서버 컴포넌트, CSV 라우트 계약. 라우트 파일 수 25 → 26과 공개 허용 목록 |
| `tests/unit/eval/fin-golden-lib.test.ts`(약 200+), `tests/unit/eval/eval-db-guard.test.ts`(수정) | 허용 오차 `2|s−g·m| ≤ m`, 단위·숫자 파싱, `isUnitStatement`, sha256 고정, 저장소의 정답 파일 검증(48쌍), `finGoldenReadUrl`·`evalDbUrls`의 호스트·포트·DB 이름·쿼리 매개변수 허용 목록(`host`·`hostaddr`·`port`·`dbname`·`db`·`user`·`options` 거부, `sslmode`·`application_name` 허용, 마스킹된 메시지), `assertSelectOnly`, 호출 상한 |
| `tests/unit/tooling/eval-not-in-ci.test.ts`(수정), `retrieval-plan-limit.test.ts`(3, H17), `e2e-years.test.ts`(16, H1) | `eval:fin`만 `eval:qa`와 함께 허용(연쇄·CI·playwright 금지), `measureBlocks`에 `P95_LIMIT_MS` 명시, E2E 지원 코드에 2021–2025 리터럴 없음 |
| `tests/integration/compare/export-route.test.ts`(40) | 200 헤더·바이트(BOM·CRLF), 400 3종, 403 교차 출처, GET만, 부작용 없음(테이블 행 수·`fetch` 스파이), 수식·따옴표 이스케이프 |
| `tests/integration/opendart/full-statement-client.test.ts`, `financials/fetch-full.test.ts`(수정) | H3: `000` + `list` 없음/`null`/문자열/객체 → `DartInvalidResponseError`와 항목 실패 `invalid_response`(기존 `ok` 스냅숏 보존, 처음이면 `failed`), `list: []` → `no_data`. 이전의 "000 인데 list 가 없으면 빈 목록이다"는 의도적으로 뒤집음 |
| `tests/integration/queries/full-statements-read.test.ts`(수정), `qa/retrieval-plan.test.ts`(수정) | H7: `rejectedCount`가 방문자·관리자에게 같은 값, 뷰 모델 안내. H17: `P95_LIMIT_MS` 명시 |
| `tests/e2e/compare.spec.ts`(수정, 데스크톱·모바일) | D8 차트 14개(기본 지표, 좌표·표식·범례, 0선, 제목·설명이 표 값과 같음, 키보드 지표 폼, `metric`이 단위·기준·바꾸기에 유지, 알 수 없는 `metric`, USD 혼합 안내와 비율 그림, 값 없음, 단일 회사, 표 없으면 차트·CSV 링크 없음), D10 CSV 10개(다운로드, 파일 이름, BOM 바이트, 12열, 모든 값 셀이 `unit=won` 표와 같음, 빈 셀 비고, 출처 URL, 부작용 없음, 400/403/405), 이름이 `=`로 시작하는 회사(CSV 중화·화면 텍스트), a11y·CSP |
| `tests/e2e/{key-leak,xss}.spec.ts`, `support/{matrix,compare-data,full-statement-data,years}.ts`(수정·신규) | 차트 페이지 3곳·CSV URL 2개의 본문·헤더에 키 없음, 차트 `<title>`·`<desc>`·범례와 CSV의 `<script>` 이름, `matrix.ts`에 차트 상태 3개(`a11y`·`responsive`), `years.ts`의 `latestFullYear`(H1), `YEARS`/`Y0..Y4`, `seedNamedCompany` |
| `tests/support/{compare-view,csv}.ts`(신규) | 비교 뷰 픽스처, 독립 RFC 4180 파서(단위·통합·E2E 공용) |

2026-12-16 최종 결과: 단위 2838(92개 파일), 통합 3023(120개 파일, 약 298초), E2E 전체 1134(데스크톱·모바일·`no-encryption-key`, 불안정·건너뜀 0)이고 수정 1회차 뒤에는 영향받은 스펙(`compare-statements compare a11y responsive xss key-leak`)의 `desktop`·`mobile` 240개가 통과했다. 시드 시계를 1년 늦춘 `E2E_FAKE_NOW=2027-01-05T00:00:00Z`로 `compare.spec.ts` 데스크톱 63개도 통과했다. 정답 파일 sha256은 테스트 전후 그대로다.

알려진 한계: `pnpm test:integration`의 총 테스트 수 임계값을 단언하는 테스트는 없다(수동 확인). 메트릭 `<select>`의 ArrowDown 경로는 플랫폼 의존(macOS Chromium은 목록을 연다)이라 테스트하지 않았고 Tab과 보기 버튼의 Enter만 실제 키 입력으로 검증한다. `assertSelectOnly`가 `SELECT ... INTO`·`set_config(...)`를 거부하지 않는 것은 명세가 없어 고정하지 않았다(대체됨 (2026-12-16, 이슈 #99): ~~고정하지 않았다~~ 이제 거부하고 테스트로 고정한다, 아래 "Phase 3 이월 정리 테스트"). H7 안내는 `rejectedCount`가 소수 금액 때문인지 버려진 행 때문인지 구분하지 못해 문구만 검증한다. H1의 원래 가설(`/compare` E2E가 연말에 깨짐)은 재현되지 않았다.

### Phase 3 이월 정리 테스트 (이슈 #99, 2026-12-16)

| 파일 | 내용 |
| --- | --- |
| `tests/unit/financials/full-persist-body.test.ts`(신규, 11개) | `sanitizeFullBodyEnvelope`: `list` 같은 참조 통과, 봉투 문자열·키·중첩 값의 `\u0000` 제거와 외톨이 서로게이트 치환, 키 충돌 시 깨끗한 키 우선, `__proto__` 키 안전, 입력 비변경, 숫자·불리언·null 보존. 중첩 값이 키로 바뀌던 결함(콜백 인자 불일치)의 회귀 포함 |
| `tests/unit/components/company-search-hint.test.ts`(신규) | `companySearchEmptyText`: 보이는 결과가 있으면 null, 모두 제외되면 `excludedHint`, 정말 없으면 `emptyHint` |
| `tests/unit/lib/compare-chart.test.ts`(수정), `components/compare-chart-render.test.ts`(수정) | 0 근처에서 최댓값·최솟값 라벨 유지와 0 눈금 `label: null`, 렌더 마크업에서 눈금선 y가 유일하고 0 기준선 y에는 진한 선 하나만 있음(키 중복 회귀. SSR은 React `key` 경고를 검증하지 못해 마크업으로 대신 고정) |
| `tests/unit/lib/full-statement-view.test.ts`(수정) | `stockCode: null`이면 관심·미관심 안내 모두 `hint === null` |
| `tests/unit/eval/fin-golden-lib.test.ts`(수정) | `assertSelectOnly`가 `INTO`·`set_config`·`pg_sleep`·`pg_sleep_for`·`PG_SLEEP_UNTIL`을 거부하고 `AS pg_sleep_ms` 별칭은 허용 |
| `tests/integration/financials/fetch-full.test.ts`(수정) | 봉투(`message`)의 `\u0000`은 `ok`로 저장, `list[0].account_nm`의 `\u0000`은 `unstorable_response` |
| `tests/e2e/compare.spec.ts`(수정) | 다른 슬롯 회사만 일치하는 검색의 새 안내 문구 |

2026-12-16 최종 결과: 단위 2873(94개 파일), 통합 3025(120개 파일, 약 294초), E2E 전체 1054(1회차 실행)와 `compare-statements compare` 데스크톱·모바일 192(수정 뒤 재실행) 모두 통과, `pnpm typecheck`·`lint`·`format:check`·`build` 통과. 1회차 테스트는 중첩 값 손상 결함으로 `FAIL`이었고 수정 뒤 `Sufficient automated evidence`다. 알려진 한계: React `key` 중복 경고 자체는 SSR로 검증하지 못한다(jsdom 클라이언트 렌더 테스트는 의존성 없이 불가). 근접 0 차트는 시드 매출이 모두 양수라 브라우저 QA 대신 단위·SSR 마크업으로 검증했다. `stockCode`가 비어 있는 시드 회사가 없어 안내 숨김은 단위 테스트로만 고정한다.

### /compare/statements 선택기·폼 통합 테스트 (이슈 #108, 2026-12-16)

| 파일 | 내용 |
| --- | --- |
| `tests/unit/lib/compare-query.test.ts`(수정) | `compareSelectionTarget`/`compareSelectionHref`: 보존 쿼리, a·b 순서, `compareHref`와 동치(단위·기준·지표·a/b 조합 전부), 같은 회사·잘못된 코드, 왕복 |
| `tests/unit/lib/full-statement-query.test.ts`(수정) | `fullStatementsSelectionTarget`: `a`/`b`/`metric` 제외, `fullStatementsHref`와 동치, 창 밖 연도 |
| `tests/unit/lib/full-statement-view.test.ts`(수정) | `selection`·`links` 10건(D1-a: 명시한 창 안 연도 유지, 경계 연도, 창 밖·빈 창은 제외, 바꾸기는 두 슬롯 모두일 때만, 지우기는 슬롯별, 직렬화 가능, `compareHref` 불변) |
| `tests/unit/lib/compare-metrics.test.ts`(수정) | `selectorSlotProblem` 4건 |
| `tests/unit/components/compare-options-render.test.ts`(신규, 10) | `renderToStaticMarkup`으로 두 `kind`의 `action`·라벨·제목 id·`data-testid`·숨은 입력·선택된 라디오 |
| `tests/unit/server/compare-static.test.ts`(수정) | 클라이언트 선택기는 `compare-query`만 임포트(zod·`full-statement`·`fin-full`·`fetch` 없음), `compare-query` zod 없음, `CompareOptions` 서버 컴포넌트, 표(columns)가 있을 때만 연도 전달, 경로별 대기 문구 |
| `tests/e2e/compare-statements.spec.ts`(수정) | `#108` 블록 17건 + 슬롯 안내 핀 갱신(`full-notice-*` → `compare-slot-problem-a|b`), 수정 1회차에서 보이지 않는 연도가 URL에 고정되지 않음 단언 2건 보강 |
| `tests/e2e/compare.spec.ts`(수정), `support/full-statement-data.ts`(수정) | `#108 회귀`(선택기가 단위·기준·지표를 유지하고 `/compare`에 머묾), `seedSelectorSearchable`(검색이 `fin_key_account` 행을 요구하므로 선택 가능한 회사를 시드, `seedFullStatements`에서는 호출하지 않음) |

2026-12-16 결과: 1회차 단위 2912, 통합 3025, E2E 전체 1092 통과. 코드 리뷰 수정 뒤 단위 2914(95개 파일), 통합 3025(120개 파일), 영향 E2E(`compare-statements compare a11y responsive`) 데스크톱·모바일 각 122 통과, `typecheck`·`lint`·`format:check`·`build` 통과. 불안정 테스트 없음.

### P3-M4 골든 평가 실행 (로컬 전용, CI 아님)

평가는 테스트가 아니며 `pnpm test*`에 포함되지 않는다. 실제 OpenDART 호출(`fetch` 단계, 상한 10회·실제 8회)과 로컬 Docker PostgreSQL(`localhost:54339`의 개발 DB `dart_api` 읽기 전용과 일회용 `dart_api_eval`)이 필요하다. 결과는 [골든 평가 결과](research/2026-12-16-p3-m4-fin-golden.md).

| 단계 | 명령(환경 변수는 이름만) | 설명 |
| ---- | ------------------------ | ---- |
| 가져오기 | `EVAL_CACHE_DIR=<저장소 밖 디렉터리> pnpm eval:fin --phase=fetch` | 개발 DB에서 (회사, 연도, 기준)별 `rcept_no`를 읽고 `document.xml` 8개를 캐시(0700/0600)에 저장. 호출 전 상한 검사, 캐시가 있으면 0회 |
| 추출 | `pnpm eval:fin --phase=extract` | 연결재무제표·재무제표 절의 표 행과 `(단위 : …)` 문장을 `spikes-output/p3m4-fin-golden/`(gitignore)에 씀. `sections: 0`이면 비정상 종료 |
| 비교 | `pnpm eval:fin --phase=compare --truth=docs/research/data/p3-m4-fin-golden-truth.json --expect-sha256=<해시>` | 정답 파일 sha256이 다르면 거부, 48쌍 허용 오차 비교와 게이트 |
| 대조 | `pnpm eval:fin --phase=crosscheck` | `fin_key_account`와 `fin_raw_statement` 대조(독립 출처 아님) |
| 삭제 | `pnpm eval:fin --phase=drop` | `dart_api_eval` 삭제(캐시는 남김) |

- 스크립트는 `tsx --env-file-if-exists=.env`로 실행한다(`server-only`를 쓰지 않아 `--conditions=react-server`가 없다). 가드의 순수 부분은 위 단위 테스트가, 실제 동작은 평가 출력이 근거다. CLI 자체(단계 연결, 캐시 읽기·쓰기, 추출 휴리스틱)는 자동 테스트가 없다.

## 현재 테스트 파일 (P4-M1, 2026-12-17, 이슈 #111)

OpenDART·LLM 실호출 없음(가짜 `fetch`와 모의 서버만 사용). 통합·E2E는 테스트 DB `dart_api_test`와 일회용 DB(`dart_api_m0013_test`, `dart_api_mrb_test`)만 쓰며 개발 DB는 건드리지 않는다.

| 파일 | 내용 |
| ---- | ---- |
| `tests/unit/ownership/{parse,rows,plan}.test.ts` | 파서(쉼표·`-`·빈 값·음수·`NN.NN%`·각주·세 날짜 형식이 0이 되지 않음, 84), 행 정규화(`raw`·`hadUnreadableOwnRow`·중복·다른 회사 행), 계획기(초기·재시도·갱신·이벤트·수동, 연도 L `no_data` 느린 재확인과 주간 상한 `1 + N_nd`) |
| `tests/unit/lib/ownership-run-value.test.ts` | `ownershipRunValueSchema`의 이전 형태·`pendingManual`·잘못된 형태 5종·strict |
| `tests/unit/components/ownership-status-render.test.ts` | `renderToStaticMarkup`으로 보류 안내 문구(halt·`soft_cap`·중립이 각각 정확히 한 문구)와 실패 칸(모르는 코드는 한 번만, 아는 코드 변화 없음) |
| `tests/unit/server/ownership-boundary-lint.test.ts`, `no-outbound-static.test.ts`(수정), `tests/unit/config/env.test.ts`(수정) | `core/ownership` 웹 금지 5곳, 라우트 파일 수 26 → 27, `OWNERSHIP_*` env |
| `tests/integration/opendart/ownership-client.test.ts`(48), `ledger-softcap.test.ts`(수정) | 엔드포인트별 정확한 쿼리 키, `bgn_de=20150101`, `reprt_code` 허용 목록(`TypeError`가 원장·`fetch` 전), 시도마다 원장 1행, DS002 비표준 503 → `dart_db_error`(재시도 없음), `SOFT_CAP_PURPOSES` 목록 |
| `tests/integration/ownership/refresh.test.ts` | 첫 적재 순서·쿼리 키·원장, `013`·HTML-200·`list` 없음·`021`·5xx의 데이터 보존, 재실행 변경 0(`xmin` 불변), 대체 표시 규칙과 완전성 보호 장치(읽지 못한 행·잘린 목록·D001 뒤 페이지 `013`), 알림·전송 행 0, 센티널 키가 로그·`jobs.last_error`·DB에 없음 |
| `tests/integration/ownership/resume.test.ts` | 중단 3종·소프트 상한(날짜별 이어하기, URL 중복 없음)·중단 중 `020`·`aborted`, 보류된 수동 요청의 `pendingManual` 기록·재등록·정리, `ownership_run` 쓰기(항목 보존, 이전 형태 호환) |
| `tests/integration/ownership/sweep.test.ts` | P4-7 호출 수(회사 3곳 46행, 11곳 165 ≤ 154 + 11), 디듀프·실행 중·15분 실패 쿨다운, 이전·비관심 회사 제외, 보류된 수동 요청 스윕, 연도 L `no_data` 재확인 종단 간 |
| `tests/integration/ownership/route.test.ts`(36) | 401 → 403 → 429 → 400 → 404 → 409 → 202 순서, 병렬 8개 → 202 1 + 409 7, 페이로드 `{corpCode, reason:'manual', requestedAt}`, 감사 행·423 없음, 외부 `fetch`·원장 0 |
| `tests/integration/queries/status-ownership.test.ts` | 집계, 출처 5개 고정 순서, 방문자 `failures === null`이고 실패 쿼리 미실행, 방문자 JSON에 오류 코드·상태·회사 코드·이름 없음, 관리자 최대 50건 최신순, `pendingManual` 비노출 |
| `tests/integration/worker/{scheduler-ownership,worker-loop-smoke}.test.ts`, `handlers-report-registration`·`llm-handlers`·`workspace/backfill-handler`(수정) | 스윕의 중단·소프트 상한 게이트와 `OWNERSHIP_ENABLED=false`에서도 보류된 수동 요청 재등록, 공용 워커 루프 스모크(D11-c: 실제 루프로 `fin.fetch_full`과 `ownership.refresh`, 알림·전송 0), 레지스트리 키 목록에 `ownership.refresh` |
| `tests/integration/db/migration-0013.test.ts`(12), `migration-rollback.test.ts`·`migration-0008`~`0012`(수정) | 0012 상태에서 업그레이드 시 테이블 7개만 추가, 이력 14개, 기존 구조 불변, 열 형식·PK·CHECK·FK 없음·PK 외 인덱스 없음, `rollback-0013` 블록 정적 검사와 실행(0013 먼저, 원장·다른 작업·다른 `system_state` 키 보존, 이력 행 제거, 재마이그레이션), 롤백 순서 `0013 → 0012 → … → 0004` |
| `tests/e2e/status.spec.ts`(수정), `support/status-data.ts`(수정), `a11y.spec.ts`(수정) | P4-M1 11개 × 데스크톱·모바일(방문자 HTML·RSC에 관리자 전용 값 없음, 클라이언트 이동 RSC, 관리자 실패 목록, axe, 가로 스크롤 없음, 라우트 401과 202 → 409 → 404, 중단 사유별 재개 문구), 전체 화면 행렬 테스트에 `test.setTimeout(90_000)`(단언 불변) |
| `tests/support/ownership.ts`(신규) | 지분 픽스처·가짜 서버·시드 도우미 |

최종 결과(2026-12-17, 수정 1회차 뒤): 단위 3126(101개 파일), 통합 3285(129개 파일, 약 371초), E2E `status`·`a11y`·`responsive` 172(데스크톱·모바일). 최초 전체 실행: E2E 데스크톱 558·모바일 558·무키 6. 수정 2회차 뒤 최종 전체: 단위 3126, 통합 3300(첫 실행의 `schema-constraints.test.ts` 훅 시간 초과 1건은 부하로 인한 환경 문제, 재실행 통과), E2E 데스크톱 559·모바일과 무키 565. 새 회귀 테스트가 수정 전 코드에서 실패하는지는 확인하지 않았다(변이 검사 없음). `unstorable_response`는 NUL 정리 때문에 종단 간으로 유발할 수 없어 라벨·분류 매핑만 테스트한다.

## 현재 테스트 파일 (P4-M2, 2026-12-17, 이슈 #114)

OpenDART·LLM 실호출 없음. 통합·E2E는 테스트 DB `dart_api_test`만 쓰며 개발 DB는 건드리지 않는다.

| 파일 | 내용 |
| ---- | ---- |
| `tests/unit/lib/ownership-format.test.ts` | 정확한 주식 수(2^53 초과)·지분율(보고된 소수 자릿수)·증감·날짜, `-0` 없음, 잘못된 값은 빈 칸(`NaN` 없음) |
| `tests/unit/lib/ownership-view.test.ts` | `pickGroupTotal`(보통주 우선, 합산 없음, 합계 없음·여러 개), `groupHolders`(D4-B, `가나`/`가나다` 분리, 빈 키 보정), 타임라인 합치기·300건 상한·메타데이터 행 라벨, 구획 상태, 라벨 상수 |
| `tests/unit/server/ownership-static.test.ts` | 새 웹 파일 정적 가드(`core/ownership`·`fetch` 임포트 없음, 쓰기 SQL 없음, 읽기 모델은 `REPEATABLE READ READ ONLY`, 진단 열 미조회, `Number()` 제한) |
| `tests/unit/components/ownership-render.test.ts` | `renderToStaticMarkup`: `th scope`, 스크롤 영역(`role=region`, `tabindex`, `aria-label`), sr-only 사유, 그룹 지분율을 고를 수 없을 때 보이는 사유(`aria-hidden`)와 값이 있을 때 없음, `break-keep`·최소 폭 클래스, `NaN`·`Infinity`·`-0` 없음, 관리자가 아니면 버튼 없음 |
| `tests/integration/queries/ownership-read.test.ts` | 관심 순서, 이전 관심 회사 규칙, 최신 `ok` `hyslr` 선택(더 새로운 `no_data` 무시), 365일 KST 경계(UTC/KST 자정 이동 포함), 대체된 행 제외와 건수, D001 `NOT EXISTS`, 출처 링크, 읽기 전용 트랜잭션 |
| `tests/integration/queries/ownership-no-side-effects.test.ts` | 전 테이블 행 수 불변(`jobs`·`api_call_ledger`·`llm_call` 포함), `fetch` 0, 쓰기 감지 양성 대조군, 방문자·관리자 모든 시나리오 |
| `tests/integration/queries/ownership-perf.test.ts` | 200개 회사(관심 11곳, 무거운 회사 400건) 픽스처, 기록한 제품 SQL의 `EXPLAIN`(순차 스캔 비활성 시 `own_*` PK 인덱스 사용, 쓰기·`raw`·진단 열 없음), p95 < 200 ms |
| `tests/support/ownership-seed.ts` | 통합 테스트용 SQL 시드 도우미 |
| `tests/e2e/ownership.spec.ts`(32개), `tests/e2e/support/ownership-data.ts` | 결정적 시드(활성 4 + 이전 2, 정확한 문자열, 2^53+1 값, XSS 이름, 센티널 오류 클래스, 대기 작업). 목록 행·정확 문구, 이전 관심 회사 표, 상세 세 구획 정확 값, 출처 링크 `href`, 두 지분율 라벨, 잘못된 코드 200, P4-9 방문자 HTML·`RSC: 1` 필요 문자열 없음 + 관리자 양성 대조군, 갱신 버튼 202·409, 아무것도 바뀌지 않음(P4-10), 내비게이션 `aria-current`, 키보드, 375 px 이름 칸 줄바꿈과 가로 스크롤 |
| `tests/e2e/support/matrix.ts`(수정), `a11y.spec.ts`(수정), `key-leak.spec.ts`(수정), `xss.spec.ts`(수정), `responsive.spec.ts`(행렬 경유) | 행렬에 지분 화면 4개(목록, 상세 전체, 상세 빈 회사, 잘못된 코드)와 이전 관심 회사 시드, 기존 axe·키보드 행렬은 지분 화면을 제외하고 90초 한계를 올리지 않음, 지분 화면은 별도 `지분 화면 × 방문자/관리자` describe(기본 시간 제한), key-leak·XSS 경로 추가 |

최종 결과(2026-12-17): 단위 3252 → 수정 1회차 뒤 3257(105개 파일), 통합 3354(132개 파일, 약 365초), E2E 전체 1192(전 스펙 × 데스크톱·모바일·무키, 다섯 묶음). 수정 1회차 뒤 `ownership`·`a11y`·`responsive`·`xss` E2E 데스크톱 54·모바일 54. 코드 리뷰 수정(라벨 캡션) 뒤 단위 3257, 빌드, 지분 E2E 64개 통과. 성능: 상세 p95 약 20 ms, 무거운 회사 약 24 ms, 목록 약 11 ms(DB 리뷰 재측정 28/26/13 ms).

알려진 한계: (1) 목록의 그룹 지분율 사유 표시는 단위 테스트로만 덮인다(E2E 시드에 합계 행 없는 회사가 없고 추가하면 행 수 고정 단언이 바뀐다). (2) 성능 테스트의 목록 EXPLAIN 단언은 `enable_seqscan=off`에서의 PK 사용이며 자연 계획은 작은 표에서 순차 스캔을 고를 수 있다(DB 리뷰 수용). (3) 새 L2·L3 테스트가 수정 전 코드에서 실패하는지는 확인하지 않았다. (4) 실제 OpenDART 응답과 실제 워커 실행은 범위 밖이다(갱신 흐름은 대기 작업 등록까지, 완료는 DB로 흉내).

## 현재 테스트 파일 (P4-M3, 2026-12-17, 이슈 #117)

OpenDART·LLM 실호출 없음(골든 평가 `eval:own`은 테스트가 아니라 로컬 평가이며 CI에 없다). 통합·E2E는 테스트 DB `dart_api_test`만 쓰며 개발 DB는 건드리지 않는다.

| 파일 | 내용 |
| ---- | ---- |
| `tests/unit/lib/ownership-chart.test.ts`(29) | 차트 기하: BigInt 고정소수점, x는 연도 비례, 선은 틈에서 끊김, 눈금 순서·최소 간격, 0선 유지·0 라벨 생략, `NaN`·`Infinity`·`-0` 없음 |
| `tests/unit/lib/ownership-view.test.ts`(수정) | `trend` 점(오름차순, `ok`만, 요약 셀과 같은 `rateText`, `bsis` 점 없음, 합계 없음·여러 개·보통주 아님 사유, 보통주 우선), `ownershipTrendPointText`, 공유 헬퍼, 결정 9의 `의결권 있는 보통주`·`isPreferredStockKind`와 신한지주형 합계가 `picked`가 되는 사례 |
| `tests/unit/lib/ownership-csv.test.ts`(약 40) | 13열 머리글, BOM·CRLF, 구획 순서, 구획별 줄, 300건 상한과 안내 줄(경계 300·301, 구획 끝, 주식 수 구획 앞, 빈 내보내기는 안내 줄만으로 비어 있지 않게 되지 않음), 2^53 초과 정확 값, `NULL` → 빈 값·단위, 잘못된 숫자는 텍스트로 낮춤, 수식 시작 문자 `= + - @` 탭 CR, 따옴표 왕복, 파일 이름 ASCII, 화면 셀과 같은 문구 |
| `tests/unit/components/ownership-render.test.ts`(수정) | 차트 마크업(계열 하나, `<title>`/`<desc>`/`<figcaption>`, `role=img`·`aria-labelledby`, `style=` 없음, 점 없음 안내, 요약 표 바로 뒤, XSS 라벨 이스케이프, `<desc>` = 표 셀)와 목록 표의 합계 없음 사유(H-b) |
| `tests/unit/eval/own-golden-lib.test.ts`(84+) | 예산·원장(상한 75/10/12/100, 적재 예상 계산식), sha256 거부, 엄격한 정답 스키마, 허용 오차 경계, 정확한 십진수·주식 수 파싱, stride 비교기, 게이트, 순수성, 헤딩 매칭 `ownSectionKindOf`(`그` 변형, 번호 + 제목 합쳐진 문단, 번호 없는 문장·`나.` 하위 제목은 절을 열지 않음), 결정 9의 `normalizeShareKind`·`stockKindKey` |
| `tests/unit/ownership/plan.test.ts`(수정) | 결정 8: `hyslr` 연도별 항목 17개, 새해 경계, 격년 시절 상태 15개만 있는 회사는 `hyslr|L−1`·`hyslr|L−3` 두 항목만 `initial`(배포 직후 회귀, 코드 리뷰 LOW 2) |
| `tests/unit/server/ownership-static.test.ts`, `no-outbound-static.test.ts`(수정) | 라우트 파일 28개, 공개 내보내기 라우트 허용 목록(GET 전용, `assertSameOrigin`, `requireAdmin` 없음), `Number`·`Math` 금지 범위에 차트·CSV·라우트·컴포넌트 포함 |
| `tests/unit/tooling/eval-not-in-ci.test.ts`(수정) | `eval:own`을 허용된 평가 스크립트(`eval:qa`·`eval:fin`과 함께 3개)로 추가하고 연쇄·CI·playwright 호출을 금지(로컬 전용) |
| `tests/integration/ownership/export-route.test.ts`(51+) | 헤더·본문 바이트, KST 파일 이름, 2^53+1 정확, `NULL`, 수식 중화, 잘못된 입력 400 ×10, 404 ×6, 교차 출처 403과 순서, 방문자 본문 = 관리자 본문, 쓰기·`fetch` 없음, GET 전용, 300건 자르기 안내 줄과 정확히 300건 경계 |
| `tests/integration/queries/ownership-link.test.ts`(신규) | 12개 회사 상태에서 `ownershipHref !== null` ⇔ 상세 화면 `ok`(`getAlerts`·`getFilingDetail`), 방문자 = 관리자, 읽기 전용, `corp` 행 없는 회사는 두 형태 모두 false, `ownershipAvailableSql` 두 형태 동일(DB 리뷰 LOW 1) |
| `tests/integration/ownership/alert-regression.test.ts`(신규, 4) | P4-20: 토글 켜짐 → 알림, 꺼짐 → 없음, 지분 작업은 `alert`·`notification_delivery` 행 0, `CLASSIFIER_VERSION` 불변, 스냅숏이 `xmin`까지 같음 |
| `tests/integration/ownership/{refresh,resume,sweep}.test.ts`, `worker/worker-loop-smoke.test.ts`, `alerts/alert-dto-pin.test.ts`, `queries/filing-detail.test.ts`(수정) | 결정 8의 고정값(항목 15 → 17, 호출 14 → 16 등)과 DTO의 `ownershipHref` 키. 어떤 단언도 약화·삭제하지 않았다 |
| `tests/e2e/ownership.spec.ts`(수정), `support/ownership-data.ts`, `support/matrix.ts`, `key-leak.spec.ts`, `xss.spec.ts`(수정) | P4-17 7개(서버 렌더 SVG, `<desc>`, 계열 하나, 연도별 점, 틈을 가로지르는 선 없음, 캡션, 표 바로 위, 점 하나(0%), 점 없음, 빈 회사에는 차트 없음, axe, 가로 스크롤 없음, 콘솔·CSP 오류 없음), P4-27 8개(링크 ⇔ 라우트 200이 10개 회사 상태에서 일치, 내려받기 바이트·BOM·CRLF·파일 이름, 화면 셀과 같은 값, 방문자 = 관리자 바이트, 400/404/403/405, 부작용 없음), P4-28(알림 행·공시 상세의 방문자·관리자 링크, 관리자가 눌러도 읽음 상태 불변), 행렬 행 "지분 상세 (추세 차트)", 적대적 이름의 차트·CSV XSS, 키 누출 검사에 내보내기 라우트 |
| `tests/support/ownership.ts`(수정) | 지분 테스트 시드 도우미 확장 |

최종 결과(2026-12-17): `pnpm typecheck`·`lint`·`format:check`·`build` 통과, 단위 3452, 통합 3422(135개 파일), E2E 데스크톱 619·모바일 619·무키 6. 통합 1차 실행에서 `getStatus: 시장 구분 일괄 갱신` 안의 테스트 1개가 부하 시 한 번 실패했고 같은 스위트가 두 번 더 통과했다("불안정 테스트" 참고).

알려진 한계: (1) 변이 검사(새 회귀 테스트가 수정 전 코드에서 실패하는지)는 하지 않았다. (2) >300건 회사의 CSV 내려받기는 E2E가 아니라 통합 라우트 테스트가 응답 바이트를 확인한다. (3) 실제 OpenDART 응답으로 결정 8 이후의 연도별 `hyslr` 적재를 검증하지 않았다.

### P4-M3 골든 평가 실행 (로컬 전용, CI 아님)

평가는 테스트가 아니며 `pnpm test*`에 포함되지 않는다. 실제 OpenDART 호출(상한 100회 누적, 실제 77회)과 로컬 Docker PostgreSQL(`localhost:54339`의 일회용 `dart_api_eval`만, 개발 DB 접근 없음)이 필요하다. 결과는 [골든 평가 결과](research/2026-12-17-p4-m3-own-golden.md)에 있다. 호출 원장 `attempts.jsonl`과 캐시는 저장소 밖(`EVAL_CACHE_DIR` 아래 `p4m3-own-golden/`, 디렉터리 0700·파일 0600)이다.

| 단계 | 명령(환경 변수는 이름만) | 설명 |
| ---- | ------------------------ | ---- |
| 계획(건식) | `pnpm eval:own --phase=plan` | 호출 0회, DB 연결 없음. 단계별 예상 호출·상한·누적 사용량을 출력한다. 항상 먼저 돌린다 |
| 적재 | `pnpm eval:own --phase=ingest` | 평가 DB에 회사·관심 회원을 심고 실제 `runOwnershipRefresh`로 4개 회사를 적재한다(예상 69회: 결정 8 이후 `4 × 16 + D001 페이지`). 평가 DB에 대상 `own_*` 행이 있으면 거부(먼저 `drop`) |
| 연도 간격 | `pnpm eval:own --phase=stride` | `hyslrSttus` 2024·2022(예상 8회, 캐시가 있으면 0회)로 인접 보고 쌍의 기초·기말을 비교한다(ADR-122 기록용) |
| 문서 | `pnpm eval:own --phase=fetch-docs` | 저장된 `rcept_no`의 `document.xml` 예상 8회 |
| 추출 | `pnpm eval:own --phase=extract` | 최대주주·주식 총수 절을 `spikes-output/p4m3-own-golden/`(gitignore)에 씀. 보유자 이름이 있어 저장소 밖으로 내보내지 않는다 |
| 비교 | `pnpm eval:own --phase=compare --truth=docs/research/data/p4-m3-own-golden-truth.json --expect-sha256=<해시>` | 정답 파일 sha256이 다르면 거부, 호출 0회, 게이트 판정과 `compare.json` |
| 삭제 | `pnpm eval:own --phase=drop` | `dart_api_eval` 삭제(캐시와 원장은 남겨 누적 사용량이 초기화되지 않는다) |

- 정답 파일은 블라인드 라벨러(DB·결과 파일 접근 없음)가 쓰며 수정하지 않는다. 같은 호출 상한 안에서는 결정 8 이후의 적재를 다시 돌릴 수 없다(사용 77 + 예상 69 > 100).

## 현재 테스트 파일 (로컬 Docker 배포, 2026-12-17, 이슈 #120)

OpenDART·LLM 실호출 없음(스모크는 OpenDART를 닿지 않는 `127.0.0.1:9`로 돌려 실호출 0회). 통합은 일회용 DB `dart_api_guard_test`(테스트 DB 서버)만 쓴다.

| 파일 | 내용 |
| ---- | ---- |
| `tests/docker/smoke.sh`(75개 확인) | 컨테이너 스모크. 아래 "컨테이너 스모크 (`pnpm test:docker`)" 참고 |
| `tests/unit/tooling/docker-config.test.ts` | 정적 설정 검사와 `docker compose config` 해석: 모든 호스트 포트가 `127.0.0.1:`로 시작, `db` 블록(포트 54339·initdb·볼륨·헬스체크) 불변, `ARG`·`COPY .env` 없음, `.dockerignore`의 비밀 패턴과 `**/` 짝, 런타임 단계 `USER node`, 워커 `stop_grace_period` ≥ 30초, 기반 이미지 다이제스트 고정(공통 다이제스트 하나, 외부 `FROM` 없음, `npm install -g` 없음), `APP_BASE_URL` 공유 앵커, 이미지 태그 `${DART_IMAGE_TAG:-local}`. compose CLI가 없으면 해석 테스트만 건너뛴다(이번 실행은 있었음) |
| `tests/unit/server/health-route.test.ts` | `GET /api/health` 200, 본문 정확히 `{status:'ok'}`, `no-store` |
| `tests/unit/worker/heartbeat.test.ts` | 하트비트 ISO 시각 기록, 쓰기 실패는 던지지 않고 한 번만 경고 |
| `tests/unit/config/env.test.ts`(수정) | `WORKER_HEARTBEAT_FILE` 선택·절대 경로, 상대 경로 거부 |
| `tests/unit/db/migrate-pending.test.ts` | 임시 저널 폴더에서 미적용 목록을 순수 계산 |
| `tests/integration/db/migrate-guard.test.ts`(35) | 빈 DB 적용, 최신이면 무동작, 보호 모드 미적용 거부(임시 미래 항목), 보호 없음 적용, `db-ahead`(보호 모드 거부·보호 없음 무동작·행 수 불변), `public` 테이블이 있으면 fresh 아님(기록 TRUNCATE·고아 테이블), advisory lock 직렬화(동시 실행 두 개가 `fresh-applied`+`up-to-date`, 다른 세션이 락을 쥐면 대기 후 진행, 종료 뒤 잔여 락 없음), 연결 제한 시간(도달 불가 주소에서 15초 미만 실패), CLI 종료 코드 3(`db-ahead`, 고아 테이블 + `pg_dump` 안내) |
| `tests/unit/server/proxy-headers.test.ts`(수정) | 깨진 경로 7종 → 400 + `text/plain` + `no-store` + 보안 헤더 + 본문, https에서 HSTS, 정상 경로·쿼리 문자열 통과 |
| `tests/unit/server/no-outbound-static.test.ts`(수정) | 라우트 수 28 → 29, `src/app/api/health/route.ts` 명시 허용 목록(나머지 라우트의 가드 검사와 변경 메서드 검사는 그대로) |
| `tests/integration/alerts/alert-dto-pin.test.ts`, `tests/integration/alerts/unread.test.ts`, `tests/integration/queries/filing-detail.test.ts`(수정) | 구성원 이력 없는 회사 `isFormer: false`, 이전 회사 `true` 유지([ADR-130](DECISIONS.md)) |
| `tests/unit/lib/ownership-chart.test.ts`(수정) | `Y_TICK_MIN_GAP` 17단위: 14~17단위 간격이면 0 라벨 생략, 눈금 간격 스윕 |
| `tests/e2e/malformed-path.spec.ts` | 프로덕션 빌드에서 깨진 경로 8종 → 400(500 아님), CSP·nosniff, `/api/ownership/export/%ZZ` 400, 정상 인코딩 통과, 이후 `/api/health` 정상 |
| `tests/e2e/former-badge.spec.ts` | 알림·공시 상세의 배지: 이전 회사에만 표시, 한 번도 관심 회사가 아닌 회사에는 없음 |
| `tests/e2e/ownership.spec.ts`(수정) | 차트 렌더 글자 크기(computed font-size × SVG 폭 / 400) 375px에서 ≥ 11px, 1280px에서 SVG ≥ 640px·글자 ≤ 16px, 폭 9종 스윕에서 가로 스크롤·라벨 겹침 없음 |

### 컨테이너 스모크 (`pnpm test:docker`)

- 로컬 전용이다. `pnpm test`·CI에 포함되지 않는다(Docker, 이미지 빌드, 네트워크 필요, 약 몇 분). 실행: `pnpm test:docker`(= `bash tests/docker/smoke.sh`). 깨끗한 클론과 같은 사본(`git ls-files -co --exclude-standard`)에서 돌리면 `.env`·빌드 산출물이 없는 상태를 확인할 수 있다.
- 격리: compose 프로젝트 `dart-api-smoke-<pid>`, 호스트 포트 DB 54349·웹 3390, 이미지 태그 `smoke-<pid>`(`DART_IMAGE_TAG`), 저장소 밖 임시 env 파일(합성 비밀 값은 실행 시 생성, `^SECRET=` 같은 리터럴 줄 없음), 상속된 `DART_*` 환경 변수는 비운다, OpenDART는 `http://127.0.0.1:9`. 정리 때 `down -v`는 프로젝트 이름이 `dart-api-smoke-`로 시작할 때만 실행한다. 실행 전후로 개발 DB 컨테이너 ID와 `dart-api-{web,worker}:local` 이미지 ID가 같음을 단언한다.
- 단언 요약(75개): 빌드 성공, `migrate` 종료 코드 0과 "fresh" 로그, 웹·워커 `healthy`, `GET /api/health` 200, `/login` 200과 CSP, 로그인 POST(`Origin: http://127.0.0.1:3390`, `X-Requested-With: fetch`) 204와 비 `__Host-`·비 Secure 쿠키, 쿠키로 `/status` 200, 웹·워커·마이그레이션의 `APP_BASE_URL` 일치, 워커가 90초 안에 `jobs`에 시도 ≥ 1인 행을 남김과 `worker.started` 로그, `docker compose stop worker`가 40초 안에 끝나고 `worker.stopped` 로그, 두 번째 `up -d`에서 migrate "no pending" 종료 0, 깨진 경로 4종 → 400, DB-ahead 시나리오(가짜 기록 행 → 종료 코드 3과 안내, 행 수 불변, 행 삭제), 이미지에 `.env*` 없음·`docker history`에 `ARG`·비밀 이름 없음·합성 비밀은 런타임 env에만 있음, 호스트 포트가 `127.0.0.1`만, 웹·워커 비루트(uid ≠ 0), `gitleaks`가 있으면 내보낸 파일 시스템 검사(미설치면 건너뜀).
- 알려진 한계는 아래 "불안정 테스트"와 [기능 기록](features/2026-12-17-local-docker-deploy.md)의 "후속 작업"을 본다.

## QA 시나리오

브라우저 QA(Claude in Chrome)는 UI 변경 시 필수. 재사용 시나리오(요구사항 S1–S20 기반):

1. 비로그인 방문자: 알림함/피드/상세/원문 뷰어 열람, 변경 UI 비노출.
2. 관리자 로그인 → 회사 검색 → 관심 회사 추가/제외 → 회사별 대량보유 알림 켜기/끄기(`aria-pressed`, 켜짐/꺼짐 태그) → 제약 위반 메시지(중복, 11곳 초과) 확인. (2026-12-03: 경쟁사/우리 회사 교체 시나리오 대체됨)
3. 피드 필터/정렬/페이지네이션이 URL에 반영되고 새로고침 후 유지.
4. 알림 상세: 필드, 정정 배지/원본 링크, AI 라벨, 요약 상태 라벨, 인용 클릭 → 원문 하이라이트와 포커스.
5. 배너: halt, 키 설정 오류, 점검, 소프트 상한, 폴링 지연, 마스터 없음, 워크스페이스 미구성, Slack 비활성.
6. 375px 및 1280px에서 가로 스크롤 없음, 키보드만으로 주요 흐름 수행.

### P4-M2 QA 시나리오 추가 (2026-12-17, 이슈 #114)

- `/ownership`(방문자): 관심 목록 순서와 열(회사·최대주주 그룹 지분율·기준일·최근 1년 5% 보고·최근 5% 보고일·상태), 데이터 없는 회사의 안내 행, `—`와 "데이터 없음", "이전 관심 회사" 표와 배지(데이터 없는 이전 회사는 없음), 회사 링크 → 상세, "출처: 금융감독원 DART"와 지분율 기준 안내.
- `/ownership/{corpCode}`: 최대주주 현황(기간별 요약, 보고별 표와 합계 행, 변동 내역, 그룹 지분율을 고를 수 없을 때 보이는 사유), 5% 대량보유 보고(보유자별 최신 보고, 최신순 타임라인, 부호 있는 증감, 대체된 보고 안내, 수치 없는 메타데이터 행 라벨), 주식 수 이력, 큰 값(2^53 초과) 정확 표시, 출처 링크(저장된 공시 내부 링크, 나머지 "(새 창) ↗"), 두 지분율 라벨 분리.
- 잘못된 코드: `/ownership/abc`, 7자리, 9자리, 없는 회사, 관심 회사가 아닌 회사 모두 HTTP 200과 인라인 안내와 돌아가기 링크. 깨진 퍼센트 인코딩(`%E0%A4%A`)은 HTTP 500(Next.js 기존 동작, `/filings`·`/qa`와 동일, 이월).
- 공개 범위(ADR-047): 방문자 HTML과 `RSC: 1` 요청에 `ownership-refresh`·`지금 갱신`·`OwnershipRefreshButton`·`/api/admin/ownership/refresh`·시드한 센티널 오류 클래스·`dart_` 오류 코드가 없음. 관리자: 활성 회사에만 버튼, 목록 빈 행에 안내, 이전 관심 회사와 비관심 회사에는 버튼 없음.
- 갱신 흐름(관리자, 워커 없이): "지금 갱신" 클릭 → 대화상자 → Enter로 닫으면 제목으로 포커스 → 버튼 "갱신 중"(비활성) + 대기 안내, `ownership.refresh` 대기 작업 정확히 1건, `api_call_ledger`·`llm_call` 0건. 두 번째 요청 409 `already_running`, 비관심 회사 404 `not_watched`, CSRF 헤더 없음 403.
- 실패·부분 상태(관리자): 경고 안내만 보이고 오류 코드·분류가 없다. 마지막 갱신 시각은 KST.
- 키보드·반응형·XSS: 모든 스크롤 영역(`role=region`, `tabindex=0`)이 Tab으로 도달하고 방향키로 스크롤, 1280·375 px에서 페이지 가로 스크롤 없음(375 px에서 이름·라벨 칸이 한 글자씩 줄바꿈되지 않음), 스크립트 형태 이름이 문자 그대로 보임(`window.__xss` 미설정), 콘솔·네트워크 오류 0.
- 한계: Chrome 확장 창이 500px로 고정되어 1280·375 px는 Playwright(헤드리스 Chromium)로 관찰했다. 워커가 끝낸 뒤의 폴러 전환은 E2E로만 확인했다. 시드는 합성 데이터다.

### P4-M3 QA 시나리오 추가 (2026-12-17, 이슈 #117)

- 차트(`/ownership/{corpCode}`): 요약 표 바로 뒤에 한 계열, x가 연도에 비례(저장하지 않은 연도는 간격), 합계 행 없음·여러 개인 연도는 점 없는 틈과 사유(선이 틈을 가로지르지 않음), 한 점뿐인 0%, 점 없음 안내, 데이터 없는 회사에는 차트 없음, `<desc>`가 모든 보고 연도의 값·사유를 나열, 캡션이 정확한 값은 표에 있음을 알림. 1280·375 px에서 라벨 겹침·잘림 없음(375 px에서 라벨 약 9.5 px로 작음, 수용).
- CSV: "CSV 내려받기" 링크는 내보낼 행이 있을 때만(라우트 200과 일치), 내려받은 파일은 BOM·CRLF·13열, 값이 화면 셀과 같음, 쉼표·따옴표·줄바꿈이 든 이름이 왕복됨, `=`·`@`·`+`로 시작하는 셀이 `'`로 중화됨(`-` 한 글자 비고도 `'-`, 수용), 방문자와 관리자의 본문이 같음. 형식이 틀린 코드·없는 회사는 400·404.
- 링크: 알림 행(`/`)과 공시 상세(`/filings/{rceptNo}`)에서 "지분 현황" 링크는 활성 관심 회사(데이터가 없어도)와 데이터가 있는 이전 관심 회사에만 보이고 관심 목록 밖 회사와 데이터 없는 이전 관심 회사에는 없음. 알림 행의 링크를 눌러 이동해도 읽음 상태와 안 읽음 배지가 바뀌지 않음(관리자). 공시 페이지를 열면 읽음 처리되는 것은 기존 동작.
- 한계: Chrome 확장 창이 500px로 고정되어 1280·375 px는 Playwright(헤드리스 Chromium)로 관찰했다. 시드는 합성 데이터이며 워커·OpenDART를 쓰지 않았다.

### M3 QA 시나리오 추가

- 설정 화면 "LLM 설정": 제공자 라디오 적용 후 새로고침 유지, 현재 적용 제공자와 출처(DB/.env) 표시, 상태 페이지 라벨.
- Ollama: "모델 목록 새로고침"(워커 필요) → 텍스트 생성 모델만 선택 상자에 표시, 모델 저장, "연결 테스트" 결과(ResultDialog + 인라인 텍스트).
- Claude/OpenAI: API 키 저장(마지막 4자만 표시, 입력 비움)/삭제, `APP_ENCRYPTION_KEY` 없음 안내, 연결 테스트 `missing_key` 안내.
- 워커 SIGTERM 중단 시 UI가 "결과를 받지 못함"을 표시하는지.
- 방문자 화면은 읽기 전용(콤보박스/키/테스트 결과 없음), 키보드 조작, 375px/1280px 가로 스크롤 없음.

### P3-M1 QA 시나리오 추가 (2026-12-15)

- `/status`에 "재무 데이터 적재 (주요계정)" 섹션이 시장 구분 갱신 뒤·Slack 전에 있다. 빈 상태(방문자: 안내만, 관리자: 시작 힌트)와 시드 행(완료·일시 중단·실패·적재 중)의 상태 배지는 텍스트로 표시된다.
- 방문자 HTML과 RSC 페이로드에 corp_code 범위·오류 분류·관리자 버튼이 없다. 관리자에게는 연도별 실패 배치 목록이 보이고 상태 코드가 중복 표시되지 않는다.
- 관리자 버튼 "재무 데이터 지금 갱신": 키보드로 초점 → Enter → 202 ResultDialog → 작업 줄 "대기 중", 두 번째는 409, 상장사 없음은 412. 표 스크롤 영역은 키보드 초점과 라벨이 있다.
- 한계: 실제 375px 뷰포트와 429는 검증하지 못했다(iframe 시뮬레이션과 E2E 모바일 프로젝트로 대체).

### P3-M2 QA 시나리오 추가 (2026-12-15)

- 내비게이션 "재무 비교"(방문자도 보임, `aria-current`). 빈 상태: 선택기 2개, 안내, 관심 회사 빠른 선택 칩, 옵션 폼, 산식, "출처: 금융감독원 DART".
- 키보드 검색: 회사 A 콤보박스에 입력 → 방향키·Enter로 선택 → URL에 `a`. 데이터 없는 회사는 결과에 없다. A만 고르면 "두 번째 회사를 선택하세요"는 "안내"(오류 아님). B 검색 결과에 A는 없다.
- 바꾸기·지우기·빠른 선택 칩·새로고침·뒤로 가기 후 상태 복원. 옵션 폼(단위·기준 라디오 → 적용)이 URL에 `unit`/`basis`를 싣고 표 캡션이 바뀐다.
- 표: 21개 핵심 행 + "출처 공시" 행, 연도 우선 열, 열마다 연결/별도 배지·결산일, 차이 열은 최근 연도에만. 값·반올림·증감률을 시드 산술과 대조. 결측은 "—"와 스크린 리더용 "데이터 없음"(0이 아님). 자본잠식·분모 0 사유, YoY 흑자전환/적자전환/적자지속, USD 열(통화 배지·"억 USD"·차이 "—"), 비12월 결산 머리글, 금융업 `영업이익(손실)` 각주.
- 출처 링크: 저장된 공시는 같은 탭 `/filings/{rceptNo}`, 나머지는 DART 새 창(`noopener noreferrer`). 접근 가능한 이름이 "보기"로 시작한다.
- 잘못된 입력(`a=bad`, 같은 회사 두 번, 없는 회사, 데이터 없는 회사, `unit`/`basis` 오류, 스크립트 문자열): 모두 200, 인라인 안내, 스크립트는 텍스트로만 보임.
- 375px(500px 창에서 `srcdoc` iframe으로 측정)과 1280px: 페이지 가로 스크롤 없음, 표 영역만 스크롤(포커스 가능, 라벨 `재무 비교 표 (가로 스크롤)`). Tab 순서: 건너뛰기 링크 → 헤더 → 내비게이션 → 선택기 → 옵션 → 표 영역 → 출처 링크.
- 관리자 대 방문자: 적재 기간이 없을 때(`no_years`) 관리자에게만 `/status` 링크 안내. 방문 후 `jobs`·`api_call_ledger`·`llm_call`·`admin_audit_log` 행 수 0.
- 한계: 실제 375/1280px 상호작용 세션, 실제 DART 링크 클릭, 스크린 리더 재생, axe 직접 실행은 하지 않았다(axe는 E2E가 담당).

### P3-M3 QA 시나리오 추가 (2026-12-16)

- `/compare`의 "전체 재무제표 보기" 링크가 `a`·`b`·`unit`·`basis`를 싣는다(회사가 하나라도 유효할 때만). `/compare/statements`는 입력이 없으면 안내와 `/compare` 링크만 보인다.
- 탭 3개(재무상태표 / 손익계산서(포괄손익 포함) / 현금흐름표, 자본변동표 탭 없음)와 연도 링크 5개가 `aria-current`를 갖고, 옵션 폼의 `unit`/`basis`가 URL에 남아 새로고침·뒤로 가기에서 복원된다.
- 정렬: 같은 표준 `account_id`가 한 행에 놓이고 B에만 있는 앵커는 앞선 공통 계정 뒤에 들어간다. 비표준·중복 행은 회사별 "표준 계정 코드 없음" 본문에 있고 값만 보인다(차이 열·비율 없음). 빈 칸은 `—`와 스크린 리더용 "데이터 없음"/"비교 대상 아님", 음수는 ASCII `-`와 색, 2^53+1 금액이 정확히 보인다.
- 통화가 다르면 경고 안내와 "억 USD" 같은 열별 단위, 기준이 섞이면 경고와 연결/별도 배지, 엄격 기준에서 기준이 없으면 "다른 기준만 있음".
- 상태별 인라인 안내: 불러옴 / 아직 없음(관심 회사는 "관심 회사는 자동으로 불러옵니다", 아니면 "관심 회사로 추가하면 자동으로 불러옵니다") / DART 자료 없음 / 실패 / 대기 중. `ok` 스냅숏에 이후 실패 분류가 붙어도 값과 출처 링크가 유지된다.
- 관리자: 회사별 "전체 재무제표 불러오기" 버튼을 키보드로 실행 → 202 대화상자(초점은 "확인") → Escape 후 버튼 "불러오는 중"(비활성)과 초점이 회사 제목으로 이동 → 완료되면 폴링이 새로고침 없이 표를 보여준다. 이미 대기 중이면 409 대화상자. "최근 조회 오류" 라벨(`all_rows_rejected`, `unstorable_response` 포함)은 관리자에게만 보인다.
- 방문자: HTML과 RSC 페이로드에 버튼 문구, `full-fetch`, `/api/admin/financials/full-statements`, 오류 분류 문구가 없다. 무인증 POST는 401, GET은 405.
- 잘못된 입력(`a=bad`, 같은 회사, 없는 회사, `year=1999`/`sj=zz`/`unit=xyz`): 200, 인라인 안내 또는 조용한 기본값, 대화상자 없음. 스크립트 계정명은 텍스트로만 보임.
- 375px(`srcdoc` iframe)과 1280px: 페이지 가로 스크롤 없음, 표 영역만 스크롤(라벨 `전체 재무제표 표 (가로 스크롤)`, 포커스 가능). 콘솔 오류 0, 외부 호스트 요청 없음.
- 한계: Chrome 창이 500px로 고정되어 375/1280은 같은 출처 `srcdoc` iframe으로 측정했다(스크립트 제거, 1280은 수치만). 404/429 대화상자는 UI 경로가 없어 통합 테스트가 커버한다. 내부 `/filings/…` 링크의 href 값은 도구 제한으로 읽지 못했다.

### P3-M4 QA 시나리오 추가 (2026-12-16)

- 추세 차트: 기본 지표 매출액, 표와 같은 연도(왼쪽 오래된 해), 회사 A 실선·원형, 회사 B 점선·사각형과 범례 글자, 18개 지표 모두 그려짐, 빈 해에서 선이 끊김(제목·설명에 사유), 음수 지표의 0선, USD 혼합 매출액은 "보고 통화가 달라 금액 추세를 그리지 않습니다 (환산 없음). 비율 지표를 선택하세요." 안내이고 비율 지표는 그려짐, 자본잠식 부채비율은 점 없음과 사유, 값이 있는 회사 하나일 때 한 계열만.
- 접근성·상태: `<svg role="img">`의 `<title>`·`<desc>`(모든 값을 글자로)·`<figcaption>`, 지표 폼의 라벨·키보드 조작(select → 보기 → Enter, 초점 링 보임), 폼이 `a`·`b`·`unit`·`basis`를 유지하고 `metric`이 바꾸기·지우기·옵션 폼·선택기에 유지됨, 알 수 없는 `metric`은 기본값. 콘솔 오류·CSP 위반 0, 인라인 `style` 없음(차트 부분), 375px(에뮬레이션)에서 차트 요소가 넘치지 않음.
- CSV: 링크 "CSV 내려받기 (정확한 금액)"(표 구역 머리글, `download`, 표가 없으면 없음, 키보드로 도달·초점 링). 응답 헤더(`text/csv; charset=utf-8`, ASCII 파일 이름, `no-store`, `nosniff`)와 바이트(BOM, CRLF 232줄, 마지막 줄 CRLF, 12열), 금액이 `unit=won` 표와 같음(90/90), 비율 소수 첫째 자리, 전환·빈 셀의 비고, 이름이 `=`·`+`·`@`·`-`로 시작하거나 쉼표·따옴표가 있는 회사의 이스케이프(음수 숫자는 접두 없음), 외화 열의 통화·단위, 교차 출처 403·`Sec-Fetch-Site: none` 200·POST 405, 입력 오류 400, 부작용 0.
- H7: `/compare/statements`에서 USD 보고 회사(`rejected_count > 0`)에 `full-notice-fraction_rejected` 안내(안내 라벨), 원화 쌍에는 없음.
- 한계: Chrome 창이 500px로 고정되어 375px는 `documentElement.style.width`로 에뮬레이션했고 1280px 실관찰은 하지 못했다(자동 반응형 스펙이 커버). 다운로드 링크를 실제로 눌러 파일을 저장하지 않았고(바이트·헤더는 `fetch`·curl로 확인), 엑셀에서 열어 보지 않았다(바이트 수준 증거). 메트릭 `<select>`의 네이티브 ArrowDown은 수동으로 재확인하지 못했다.

### 이슈 #108 QA 시나리오 추가 (2026-12-16)

- `/compare/statements`: 회사 없는 화면에 선택기와 옵션 폼 보임, 키보드로 A·B 선택(URL은 `/compare/statements`에 머묾), 같은 회사 입력 방지 안내, 슬롯 안내가 선택기 아래 인라인(안내 라벨), 바꾸기·지우기, 옵션 변경 시 회사·연도·탭 유지, 돌아가기 링크가 새 회사 쌍과 단위를 따름, `/compare`와의 왕복, 입력 오류·없는 회사 화면은 200 + 인라인.
- 한계: Chrome 창이 500px로 고정되어 375px는 에뮬레이션했고 1280px·axe는 관찰하지 못했다(E2E 데스크톱·모바일이 대체). 수정 1회차 뒤 QA 재확인 PASS(Q1~Q10, 보이지 않는 연도 미고정·대기 문구 확인. 375px는 이번 재확인에서 창 크기 변경이 안 되어 모바일 E2E로 대체), 2차 델타 재검토 code `No blocking findings`(LOW 1: 문서의 대기 표기 → 반영), security `No security blockers`.

### P4-M1 QA 시나리오 추가 (2026-12-17, 이슈 #111)

- `/status` "지분 데이터 적재"(방문자): 빈 상태(작업 없음·실행 없음·출처 5개 0건), 채운 상태(출처별 회사 수·KST 마지막 성공·실패 항목 수), 실행 결과 배지(`completed`·`noop`·`yielded`·`deferred`), 보류 안내(halt 3종은 "OpenDART 호출 중단이 해제되면 자동으로 재개합니다.", `soft_cap`은 "일일 상한이 초기화되는 다음 날(KST)에 자동으로 재개합니다.", `aborted`·없음은 "다음 실행 때 다시 시도합니다.", 보류 시작 KST 시각), 깨진 `ownership_run` 값.
- 공개 범위(ADR-047): 방문자 HTML과 `RSC: 1` 요청에 오류 코드·오류 라벨·DART 상태·회사 이름·실패 표가 없음. 관리자: 실패 표(회사·출처·연도·오류 라벨 + 코드 + 상태 코드·연속 실패·KST 시각, 최근 시도 순, 모르는 코드는 한 번만), 실패 0건이면 "기록된 실패 항목이 없습니다.".
- 키보드·반응형: 표 스크롤 영역(`role="region"`)에 Tab으로 도달·초점 링·방향키 스크롤. 1280·375 px에서 가로 페이지 스크롤 없음(표는 영역 안에서만 스크롤), 기존 `/status` 섹션 순서·내용 불변, 콘솔·CSP·네트워크 오류 0.
- 관리자 라우트(워커 없이): 익명 401, 잘못된 `corpCode` 400, 관심 회사가 아니면 404, 202와 대기 작업 1건, 두 번째는 409, OpenDART 호출 없음.
- 한계: Chrome 확장 창이 500px로 고정되어 1280·375 px는 Playwright(헤드리스 Chromium)로 관찰했다(1차 QA는 이 때문에 `BLOCKED`였고 2차에서 `PASS`). 지분 화면과 관리자 "지금 갱신" 버튼은 P4-M2다.

### 관심 회사 전환 QA 시나리오 추가 (2026-12-03)

- 설정 "관심 회사" 섹션: 카운트 "N / 11곳", 추가("관심 회사로 추가"/"선택 취소"), 제외(2단계 확인), 11곳일 때 안내문과 서버 409 ResultDialog, 카드의 "대량보유 알림 켜짐/꺼짐" 태그와 토글(접근 이름 "{회사명} 대량보유 알림", `aria-pressed`).
- 방문자: 목록과 알림 상태 텍스트는 보이고 버튼은 없다.
- 홈/상태/피드/검색/`<meta name=description>`에 "우리 회사/경쟁사/자사" 문구 없음. 상태 배너 "관심 회사가 아직 없습니다. 설정 화면에서 관심 회사를 추가하세요."

### M4 QA 시나리오 추가 (2026-12-05)

시드는 테스트 DB(`dart_api_test`)만 쓴다. 워커는 띄우지 않고 Slack 호출도 없다.

- 알림함(방문자): `/`에 최신순 50건, 이전 관심 회사 배지, 읽음 UI/배지 없음, `/?unread=1`은 `/`로 리다이렉트, 페이지 2는 나머지. 같은 화면을 관리자로 보면 "안 읽음" 텍스트 배지, "안 읽음만" 필터(`aria-current`), 항목별 "읽음", "모두 읽음"이 보인다.
- 읽음 흐름(관리자, 키보드): 전체 보기에서 "읽음" 후 같은 항목의 "상세 보기"로 포커스, `?unread=1`에서 첫/중간/마지막 항목은 다음 → 이전 항목 링크, 마지막 하나는 `#alerts-list-heading`(BODY로 빠지지 않음), "모두 읽음"은 모달 다이얼로그에 건수, 닫으면 목록 제목으로 포커스. 목록을 연 뒤 SQL로 새 알림을 넣고 "모두 읽음"을 눌러도 그 알림은 읽지 않음으로 남는다.
- 공시 상세: 알림 있음/없음("알림 대상 아님"), 정정 공시(원공시가 저장되어 있으면 내부 링크 + DART 링크, 없으면 "앱에 저장되지 않은 공시" + DART 링크), 존재하지 않는 번호/형식 오류는 404, 요약 섹션 없음. 관리자가 읽지 않은 알림의 상세를 열면 POST 정확히 1회와 배지 감소, 이미 읽음이면 POST 0회, 방문자는 POST 0회.
- 배지: 다른 탭이나 SQL로 알림을 읽지 않음으로 바꾸고 새로고침 없이 약 60초 안에 배지가 나타난다. 세션을 DB에서 지우면 읽음 클릭이 ResultDialog "관리자 로그인이 필요합니다."로 끝난다.
- 상태 페이지: 시드한 전송 행으로 "Slack 알림 사용 중", 상태별 건수, 최근 결과 불명/실패 항목의 한국어 사유와 상세 링크, 재전송하지 않는다는 안내. 웹훅 URL은 어떤 페이지 HTML에도 없다.
- 레이아웃: 약 500px(Chrome 최소 너비)에서 `/`, `/?unread=1`, `/status`, 공시 상세에 가로 스크롤이 없다. 375px은 E2E 모바일 프로젝트가 검증한다.
- 정리: 서버는 PID로 종료하고 시드 데이터를 되돌린다.

### M5 QA 시나리오 추가 (2026-12-10)

시드는 테스트 DB(`dart_api_test`)만 쓴다.

- 상세 요약 섹션(방문자): 요약 완료(글머리표 5개, 인용 링크 "인용 n 원문 보기", AI 라벨, 부분/절단 안내, `제공자 · 모델 · 생성 시각 (KST)`, "출처: 금융감독원 DART"), 상태별 라벨(생성 중, 원문 없음, 요약 검증 실패 — 원문 확인 + DART 링크, 요약 한도 초과, 요약 실패, 요약 비활성), 요약 행이 없는 공시는 섹션 없음.
- 알림함 배지(관리자): 요약 상태 문구, 요약 행이 없는 항목은 배지 없음, `ul[aria-label=공시 구분]` 안에 있음.
- 인용 → 원문 뷰어: `?cite=`로 열면 하나의 `<mark>`가 인용 문구와 같고 포커스를 받으며 화면 안으로 스크롤된다(깊은 문단 포함). 다른 파일의 인용은 그 파일을 열고 파일 전환 링크에 `aria-current=page`. `?file=`로 전환. 미수집 5가지 상태 문구와 DART 링크.
- 잘못된 입력: `/filings/abc/source`와 없는 접수번호는 404. `cite=zzz`/`99999`/`-1`/`"1;2"`/아주 큰 수, `file=..%2Fx`, 다른 공시의 인용은 200이며 하이라이트 없음.
- XSS: 글머리표와 문단의 `<script>`, `<img onerror>`가 글자 그대로 보이고 실행되지 않는다.
- 레이아웃/접근성: 375/1280px 가로 스크롤 없음(200자 이상 공백 없는 표 행 포함), 키보드(Tab → 인용 링크 → Enter → `<mark>` 포커스 → 뒤로), 콘솔 오류와 CSP 위반 0, 새 라우트의 CSP 헤더.
- 방문자와 관리자 동일(P9): 요약 섹션과 뷰어의 내용이 같다.
- 실제 실행(선택, GPU/로컬 Ollama 필요): 실제 워커를 빌드해 테스트 DB에 대해 `ollama`/`qwen3:8b`로 한 건을 요약한다. 알림, `filing_summary(queued)`, `filing_document(pending)`, `document.fetch` 작업은 실제 `createSummaryOutboxHook`으로 만든다. 마스터/시장 동기화와 폴링은 미리 막아 OpenDART 호출이 문서 1건뿐이게 한다. `ready`가 되면 워커를 끄고 `ollama stop <model>`로 모델을 내린다. 정리 시 `pkill -f next-server`처럼 넓은 패턴을 쓰지 않는다(다른 로컬 Next.js 서버를 종료할 수 있다).

### M6 QA 시나리오 추가 (2026-12-10)

- 방문자 `/status`: 같은 페이지의 HTML과 RSC(`RSC:1`)에서 시드한 `dartMessage`, Slack 이슈 보고서 이름, 오류 코드(`http_5xx`, `timeout` 등), "최근 오류" 열, 관리 작업 문자열이 없고 집계와 배지, "상세 진단 정보는 관리자에게만 표시됩니다."가 보인다.
- 관리자 `/status`: `dartStatus`/`dartMessage` 리터럴, Slack 이슈 행, 회사별 한국어 오류 라벨, 문서·요약 건수(0 포함), ZIP 총량.
- `config_error` 중단 시드 → "지금 폴링" 423 대화상자(작업 0건) → "중단 해제" 204 대화상자와 감사 행 → 버튼이 사라지면 구역 제목으로 포커스. `rate_limited` 중단이면 "중단 해제"는 숨겨지고 API는 409. 중단이 없을 때 "지금 폴링" 202 → 한 번 더 409.
- 배너 공개 범위를 방문자와 관리자로 각각 확인(중단, 소프트 상한, `poll_stale`은 모두에게, 관심 회사 없음 안내는 관리자에게만). `poll_stale`은 오래된 `last_success_at`을 시드해 확인.
- 3000문단 원문의 `?cite=`(범위 밖 문단): 안내문과 DART 링크, `<mark>` 1개와 포커스, 응답 크기. 소규모 문서는 안내 없음.
- 375/1280 가로 스크롤 없음, 키보드 Tab 순서와 대화상자 포커스 복귀. 한계: Chrome 확장은 창 크기를 바꾸지 못해 375px은 srcdoc 에뮬레이션(또는 Playwright Chromium)이며 CSP 때문에 axe를 주입할 수 없다(E2E `a11y.spec`이 담당). "처리 중 비활성"은 요청이 빨라 브라우저에서 직접 보기 어렵다.

### P2-M1 QA 시나리오 추가 (2026-12-10)

- `/status`의 "문서·요약·사업보고서" 제목과 "사업보고서 색인" 5개 타일(`pipeline-report-waiting_source|queued|indexing|ready|failed`, 0은 "0건")과 "대체된 이전 버전 N건"(`pipeline-report-superseded`)을 방문자와 관리자로 열어 값과 DOM 텍스트가 같은지 본다. 시드한 값을 DB에서 바꾸고 새로고침해 반영을 확인한다.
- 방문자 HTML(`credentials: 'omit'`), 관리자 HTML, `Accept: RSC` 페이로드에 숨은 보고서의 `rcept_no`, 오류 코드 센티널, `report_discovery`가 없는지 검색한다.
- 피드 불변식: `origin='report_discovery'` 숨은 공시(예: 2025-03-10 사업보고서 12건)를 시드하고 `/feed`를 기본, `category=periodic_report`, 회사, 날짜 범위, `former=1` 조합으로 열어 숨은 행이 나타나지 않는지, 숨은 공시만 있는 회사가 "공시가 없는 회사"로 나오는지(`filing_count` 0), 숨은 공시의 상세 `/filings/{rceptNo}`가 200으로 열리는지 확인한다.
- 1280에서 가로 스크롤 없음과 타일 5열, 375(에뮬레이션)에서 2열과 넘침 없음, 제목 순서(h1 > h2 > h3), 새 구역에 포커스 가능한 요소가 없음(탭 정지 없음), 콘솔·CSP·네트워크 오류 0. 한계: Chrome 확장은 실제 375px 뷰포트를 만들지 못해 모바일은 에뮬레이션이며 Playwright `responsive.spec.ts` 모바일 프로젝트가 보완한다.
- 워커·실제 OpenDART 경로는 브라우저 QA 범위가 아니다. 실제 호출 확인은 메인 세션의 일회용 DB 점검(3회 호출)으로 수행했다([기능 기록](features/2026-12-10-phase2-report-qa.md)).

### P2-M2 QA 시나리오 추가 (2026-12-10)

- 방문자 `/status`: "질의 가능 청크 N개"(`pipeline-report-chunks`)와, 색인 중일 때 "색인 진행 E / T 청크"(`pipeline-report-progress`)를 확인한다. 목표 모델이 아닌 모델로 임베딩된 청크는 진행 수에 들어가지 않는다(예: 10개 중 목표 모델 4개, 이전 모델 2개 → `4 / 10`).
- 방문자 HTML(`credentials: 'omit'`)과 RSC 페이로드에 `rcept_no`, 색인 오류 코드, `reportIndexFailures`, `reportId`가 없는지 검색한다. `report-index-failures` 구역이 없어야 한다.
- 관리자 `/status`: "사업보고서 색인 실패" 목록(회사, 사업연도, 오류 라벨, KST 시각, 최신순), 재시도 가능 행에만 "재색인 {회사} {사업연도}" 버튼, 원문 수집 실패 행은 "원문 수집 후 재색인 가능"(버튼 없음), 알 수 없는 코드는 원시 코드 표시. 빈 상태는 "실패한 사업보고서가 없습니다".
- 키보드: 제목에서 Tab으로 버튼, Enter → 성공 대화상자("재색인 작업을 등록했습니다. 워커가 곧 실행합니다."), Enter로 닫으면 포커스가 목록 제목 또는 버튼으로 돌아간다. DB에서 보고서가 `queued`, 작업 1건, 감사 행 `report.reindex`가 같은 트랜잭션으로 생겼는지 본다.
- 오래된 화면: 화면을 연 뒤 DB에서 보고서를 `queued`로 바꾸고 "재색인"을 누르면 409 오류 대화상자와 목록 새로고침이 보이고 작업·감사 행은 늘지 않는다.
- 1280/375 가로 스크롤 없음, 제목 순서, 콘솔·CSP 위반 0. 한계: Chrome 확장은 실제 375px 뷰포트를 만들지 못해 iframe으로 측정했고 Playwright 모바일 프로젝트가 보완한다. 공유 테스트 DB는 다른 에이전트의 통합 실행이 비우므로 QA 중 상태가 사라질 수 있다.
- 워커·실제 Ollama 경로는 브라우저 QA 범위가 아니다.

### 하드닝 배치 QA 시나리오 추가 (2026-12-03)

- 요청 제한 429: 서버를 `ADMIN_MUTATION_RATE_LIMIT_PER_MIN=2`, `LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR=1`로 띄우고 설정 화면에서 대량보유 알림 토글을 창 안에서 3번 변경 → 3번째가 ResultDialog "요청이 너무 많습니다. 잠시 후 다시 시도하세요."(제목 "대량보유 알림 설정", 태그 "오류"), 포커스가 "확인" 버튼으로 이동, Enter로 닫으면 포커스가 토글로 복귀, 토글 상태 불변, 창이 지난 뒤 다시 성공.
- `X-Requested-With` 없는 변경 요청은 403이고 횟수에 포함되지 않는다. 연결 테스트(Ollama)는 첫 클릭 202와 작업 1건, 두 번째 클릭은 429이고 새 작업 없음(전역 창 리셋 후에야 제공자 버킷이 판정됨에 유의).
- 감사 로그: 실제 변경마다 `admin_audit_log` 1행, 같은 값 PATCH는 0행. 시험 뒤 `DELETE FROM rate_limit_bucket;`.
- 개발 서버: `pnpm dev`가 `127.0.0.1:3000`에서만 리스닝(LAN IP 요청 거부), `localhost:3000`과 `127.0.0.1:3000` 로그인 페이지 200, `APP_BASE_URL=http://localhost:3000`일 때 `localhost:3000`에서 변경 요청 성공, 저장소 루트에 `AGENTS.md`가 생기지 않음.

### M2 QA 시나리오 추가

7. `/feed`: 카테고리/정정/기간/알림만/이전 관심 회사 필터가 URL에 반영되고 새로고침·뒤로 가기에서 유지, 50건 페이지네이션, 정규 URL 리다이렉트(과거 `?role=` 링크는 제거됨), 필터 초기화 후 입력값 갱신.
8. 피드 항목: "이전 관심 회사" 배지(활성 회사에는 역할 배지 없음), 정정 배지와 "추정 원본" 링크, "과거" 라벨, DART 원문 링크(새 탭, `rel="noopener noreferrer"`), 빈 상태 "최근 N일간 공시 없음"과 마지막 성공 시각.
9. 설정: "시장 구분 갱신" 버튼 → 모달 결과(포커스 복원, Esc 닫기, 375px). 상태 페이지의 시장 구분 섹션(마지막 갱신, 미확인 수, 오류 라벨).

## 테스트 계정

- 관리자 계정은 `.env`의 `ADMIN_USERNAME`과 `ADMIN_PASSWORD_HASH`로 구성한다. 해시는 `pnpm hash-password`로 생성(대화형 프롬프트 권장). 비밀번호는 문서화하지 않는다.
- 방문자는 계정이 필요 없다.

## 불안정 테스트

- 이슈 #120(2026-12-17): 통합 첫 전체 실행에서 마이그레이션 CLI 테스트 2개가 실패했고 단독 3회·전체 1회 재실행에서 통과했다(원인 미확정, 긴 스위트 중 부하로 추정). `tests/docker/smoke.sh` 1회 실패는 `set -o pipefail` 아래 `logs | grep -q`의 SIGPIPE였고 로그를 변수에 담아 here-string으로 `grep`하도록 고쳤다(수정 뒤 연속 통과).
- P4-M3(2026-12-17, 이슈 #117): 통합 1차 실행에서 `getStatus: 시장 구분 일괄 갱신` 안의 테스트 1개가 한 번 실패했다(실행 약 438초, 무거운 DB 작업과 동시에 도는 부하 상태). 오류 문구를 잡지 못해 원인은 확정하지 못했고 환경 불안정으로 분류한다. 같은 스위트는 두 번 더 3422/3422로 통과했다. 이 변경의 코드·테스트와 무관해 보인다. 상태: **관찰 중**. 재발하면 `pnpm test:integration -- -t "getStatus"`로 단독 실행해 문구를 잡는다. 작성 중 실패는 모두 테스트 결함이었다(`strict-null` 타입 오류 등). E2E는 불안정·건너뜀 0.
- P4-M1(2026-12-17, 이슈 #111): `tests/e2e/a11y.spec.ts:71`(전체 화면 × 방문자·관리자 행렬 "배너 표시 상태")이 기본 30초 한계 부근에서 불안정했다. 전체 실행 두 번 연속 실패(데스크톱·모바일 각 1회, 33.5초), 단독 실행은 29.6초로 통과, 세 번째 전체 실행은 통과. 이 변경과 무관한 타이밍 문제이며 메인 세션이 그 테스트에 `test.setTimeout(90_000)`만 추가했다(단언 불변, 코드 리뷰 2회차가 정당하다고 확인). 상태: 관찰 중(재발하면 화면 수에 따른 분할 검토). 알림 E2E 교착은 이번 전체 통합 실행 2회에서 나타나지 않았다. 보안 리뷰어가 진행 중인 다른 테스트와 같은 테스트 DB를 공유해 `TRUNCATE` 교착(`40P01`)이 난 적이 있어(리뷰어 실행이 무효) 테스트 DB 공유 실행은 피한다.
- 이슈 #99(2026-12-16): 불안정 테스트 없음. 1회차 테스트 실패는 제품 결함(중첩 값 손상)이었고 수정했다.
- P3-M4(2026-12-16, 이슈 #96): 불안정 테스트 없음(전체 E2E 1134개 불안정·건너뜀 0). 알림 E2E 교착은 이번 전체 실행에서 나타나지 않았다. 작성 중 실패는 모두 테스트 결함이었다(`getByRole('option')`이 새 메트릭 `<select>`의 옵션까지 셈, 한글 자동 완성·ArrowDown 의존, `TextDecoder`의 BOM 제거 등).
- P3-M3(2026-12-16, 이슈 #90): 불안정 테스트 없음. 작성 중 실패는 모두 테스트 결함이었다. 알림 E2E 교착(아래)은 두 전체 실행에서 나타나지 않았다. `compare-statements.spec.ts`는 실제 시계로 `L`(KST 연도 − 1)을 계산하므로 연초 경계는 서버와 데이터가 같은 값을 쓴다.
- **알림 E2E 교착(관찰 중, 2026-12-15, 이슈 #84)**: `tests/e2e/alerts.spec.ts`(모바일)의 시드 단계에서 `deadlock detected`가 `tests/e2e/support/feed-data.ts:26`의 reset(truncate)에서 한 번 발생했다. 같은 spec 단독 54개와 전체 재실행 848개는 통과했다. P3-M1 파일과 무관하며 동시 쓰기 주체는 특정하지 못했다(신뢰도 중간). reset을 재시도에 안전하게 만드는 일은 별도 작업이다.

- **P2-M5 이월 정리(2026-12-15, 이슈 #75, [ADR-085](DECISIONS.md)) 정책 변경**: `retrieval-plan.test.ts`의 지연 단언은 측정 블록을 최대 3번 반복하고 한 블록이라도 p95 < 200 ms면 통과한다(`measureBlocks`, `MAX_BLOCKS = 3`). 호스트 경쟁은 지연을 한쪽으로만 늘리므로 한 블록의 통과는 그 호스트에서 제품 쿼리가 목표를 만족한다는 직접 증거다. 실제 회귀(트라이그램 스캔 재도입 0.7~0.9초, 순차 스캔)는 모든 블록을 올려 계속 실패한다. 한도 200 ms, 표본 수, p95 정의, 계획 단언, 모든 블록의 정확성 단언은 그대로이고 실패 메시지는 모든 블록의 p95와 `loadavg`를 담는다. 아래 P2-M5 항목의 "규칙"(평가·무거운 작업과 동시에 돌리지 않기)은 여전히 유효하다. 상태: 관찰 중, 수정 후 최종 통합 전체 실행(약 243초)은 `loadavg` 5 안팎에서 통과했다. 새 위험: 간헐 회귀가 일부 블록에만 나타나면 가려질 수 있다(결정적 SQL 계획과 계획 단언이 구조적 원인을 막는다).

- **P2-M5 `tests/integration/qa/retrieval-plan.test.ts`의 현실형 키워드 블록과 50k 블록(관찰 중, 환경 의존)**: 호스트 부하가 높을 때 실패한다. 조용한 호스트에서는 현실형 블록 키워드 p95가 약 77 ms(최대 88.9 ms, 200 ms 한도의 약 2.5배 여유)이지만 부하(load average 12–16)에서 단독 3회 실행이 299, 345, 318 ms로 실패했고, 부하 15–29에서 50k 블록의 벡터 p95 단언도 두 번 실패했다. 같은 기간 `tests/unit/server/*-boundary-lint.test.ts`(첫 ESLint 기동 5초)와 `scrypt-format.test.ts`(30초)도 시간 초과가 났다. 분류: 환경(평가의 GPU·Docker 작업과 동시 실행). 제품 결함이 아니다. 한도는 올리지 않았고 단언 메시지에 `loadavg`(1/5/15분)를 포함해 부하 때문인지 구분한다. 규칙: 이 테스트와 전체 스위트는 평가 실행이나 다른 무거운 작업과 동시에 돌리지 않는다. 한도를 넘으면 먼저 `loadavg`를 확인하고, 조용한 호스트에서도 실패하면 제품 회귀로 다룬다(약화 금지). 합성 본문은 실제 한국어보다 엔트로피가 높아 보수적인 최악 사례다(실제 보고서 풀링 p95는 34.5 ms).

- P2-M4: 불안정 테스트 없음. 첫 전체 실행의 `M4-10` 마지막 행 삭제 테스트 3건 실패는 제품 결함(삭제 대화상자 공급자 위치, ADR-074)이었고 수정 후 `qa.spec.ts`를 두 번 연속 통과(110개)했다. 시계 의존 테스트: 숨겨진 탭은 시뮬레이션이고 폴링은 실제 5초 간격 + 10초 한도로 확인한다.
- P2-M3: 불안정 테스트 없음. 신규·시간 민감 스위트(`tests/integration/qa`, `scheduler-qa-sweep`, `llm-lane-serialization`, `queries/qa`, `summaries/summary-pipeline`)를 각 보고 때마다 두 번 반복해 모두 통과했다. 작성 중 실패는 모두 test-engineer의 기대값 오류였다. 참고: `retrieval-plan` 테스트는 200 ms 한도에 대해 약 14–17 ms를 측정하므로(약 10초 실행) 훨씬 느린 환경에서는 한도를 먼저 재검토한다.
- P2-M2: 불안정 테스트 없음. 첫 전체 E2E의 실패 4건(2 테스트 × 데스크톱·모바일)은 시드의 `embed_model` 누락이라는 결정적 테스트 결함으로, 시드를 고쳐 해결했다. 통합 파일은 첫 실행에 모두 통과했다. 참고: 통합 테스트는 공유 DB `dart_api_test`를 비우므로 같은 DB를 쓰는 QA·다른 실행과 동시에 돌리면 상태가 사라진다.

- **`tests/e2e/alert-detail.spec.ts` 관리자 자동 읽음(M4-14), 데스크톱 (관찰 중, 기준선)**: P2-M1 첫 전체 E2E에서 1회 실패했다(`expect(await alertReadAt(db, seeded.formerAlert)).not.toBeNull()`, 화면의 "읽음" 텍스트가 나타난 직후 DB의 `read_at`이 아직 `null`). 단독 `--repeat-each=3`(21/21)과 두 번째 전체 실행(648/648)에서 재현되지 않았다. P2-M1이 이 스펙·알림 코드·시드를 건드리지 않았고 보고서 행도 없어 변경과 무관한 기준선으로 분류했다(확신도 중간, 기준 리비전에서의 확인은 안 함). 추정 원인: 읽음 POST의 DB 쓰기와 화면 갱신 사이의 타이밍 경쟁(`alert-detail.spec.ts:339-346`에서 DB 읽기를 폴링하지 않음). 재발하면 DB 단언을 폴링으로 바꾸는 테스트 수정을 검토한다(제품 결함이 아님을 먼저 확인).
- 해소됨(안정화 적용, 2026-12-10, 이슈 #50; 근본 원인은 증명되지 않음, 확신도 중간): 아래 이력은 보존한다. 적용 내용은 위 "a11y 안정화 규칙", 검증은 데스크톱 ×20 + 모바일 ×10 반복과 전체 E2E 2회 통과, 리뷰 후 `gotoCell` 수정 뒤 3회 재실행 24/24 통과. 재발하면 제품 결함(갱신 중 `<title>` 소실)으로 다루고 테스트를 완화하지 않는다.
- **`tests/e2e/a11y.spec.ts:31` `[공시 상세 / admin]` (desktop)**: M6 첫 전체 E2E에서 1회 실패(axe `document-title`). 같은 스펙 단독 재실행(8/8)과 두 번째 전체 실행(632/632)에서는 통과했다. 추정 원인(재현 불가, 확신도 중간): `MarkReadOnView`가 읽음 처리 후 `router.refresh()`를 호출하는 동안(`src/components/MarkReadOnView.tsx:29`) `<title>`이 잠시 없는 상태에서 axe가 실행된다. 스펙은 이미 `toHaveTitle(/.+/)`를 기다리지만 갱신이 시작되기 전에 통과할 수 있다. 상태(이전): 관찰 중, 프로덕션 결함은 확인되지 않았다. 권고(이슈 #50에서 적용): 읽음 처리 요청에 `waitForResponse`를 걸고 `toHaveTitle`을 다시 확인한 뒤 axe를 실행(규칙과 임계값은 그대로, 재시도로 위반을 숨기지 않기). 설정 토글 수정 작업 중 프런트엔드 개발자도 원인 불명의 간헐 실패 1건과 로그인 헤딩 대기 실패(환경 상태 의심, 단독 실행 시 통과)를 보고했다.
- **`tests/e2e/llm-settings.spec.ts:171` LS1 (desktop)**: 하드닝 배치 E2E 첫 전체 실행에서 1회 실패했으나 이후 전체 3회(262/262)와 단독 25회 반복(`--workers=1`)에서 재현되지 않았다. 실패 단언 메시지를 캡처하지 못해 원인 불명(무거운 통합/빌드 직후의 느린 첫 서버 기동이 의심되나 미확인). 상태: **관찰 중**. 재발하면 `pnpm test:e2e 2>&1 | tee <file>`로 첫 단언 메시지와 trace를 확보한다. 참고: `--workers`를 올린 반복 실행은 공유 DB 경쟁으로 무효이므로 쓰지 않는다.
- M4 새 테스트(7개 신규 통합 파일 3회 반복, 전체 E2E 2회 실행)에서는 불안정이 관찰되지 않았다. 타이머 의존 테스트는 실제 30ms `AbortSignal.timeout`(전송 타임아웃)과 Playwright 브라우저 시계(60초 폴링)를 쓴다.
- 그 외 알려진 불안정 테스트 없음(M1·M2 통합/E2E 2회 이상 반복 실행 안정). M1 리뷰 2회전에서 테스트 격리 문제를 수정했다. M3: `llm-settings.spec.ts`의 하이드레이션 전 입력 경쟁은 `fillHydrated` 헬퍼로 해소했다. 잔여(수용): `tests/e2e/support/ui.ts`의 공유 `expectResultDialog`가 포커스 안정화 경쟁(focus-settle) 헬퍼를 공유한다.

## 브라우저 QA 이력과 한계

- P3-M2(2026-12-15): QA `PASS`, 결함 없음, 권고 `Ready for acceptance`. 시나리오 Q1~Q23(위 "P3-M2 QA 시나리오"). 테스트 DB `dart_api_test`와 빌드한 `next start`(워커 없음), 합성 시드. 한계: Chrome 창이 500px로 고정되어 상호작용은 500px에서 했고 375/1280px은 같은 출처 `srcdoc` iframe으로 레이아웃만 측정했다(실제 상호작용 세션 아님). 관찰: `?a=X&b=X`는 페이지 안내가 아니라 슬롯 B 문제로 표시된다(프런트엔드 보고와 달리 `compare-slot-problem-b`).
- P2-M4(2026-12-12): QA `PASS`, 결함 없음(Q1~Q20). 테스트 DB `dart_api_test`, 빌드한 `next start`, 워커 없음, 합성 시드. 한계: Chrome 창 viewport가 500px로 고정되어(`resize_window`가 반영되지 않고 앱이 `X-Frame-Options: DENY`를 보내 `window.open`·iframe 모두 막힘) 상호작용은 500px에서만 확인했고 1280/375px 레이아웃은 서버 렌더링 HTML을 스크립트 없는 샌드박스 `srcdoc` iframe에 넣어 측정했다(하이드레이션 없음). 1280/375 상호작용은 E2E가 덮는다. 방문자 키보드 전체 순회와 400/409 질문 오류 대화상자의 브라우저 확인은 하지 않았다.
- M6(2026-12-10): QA `PASS`, 결함 없음, 권고 `Ready for acceptance`. 시나리오 Q1–Q16(위 "M6 QA 시나리오"). 로컬 테스트 DB와 빌드한 `next start`, 워커 없음(외부 호출 없음). 375px은 실제 세션 쿠키로 가져온 HTML을 375px srcdoc iframe에 스크립트 없이 렌더링해 CSS 레이아웃만 확인했다. 한계: Chrome 확장 창 크기 조정 불가, axe 주입 불가(CSP), "요청 중 비활성"은 직접 관찰 못 함, `/settings` 토글의 접근 가능한 이름은 DOM 검사만.
- M5(2026-12-10): QA `PASS`, 결함 없음, 권고 `Ready for acceptance`. 시나리오 A1–A14와 실제 실행 B1–B2(위 "M5 QA 시나리오"). 실제 실행: 접수번호 `20260313000741`, OpenDART 호출 1회, 문서 91문단, 요약 114.7초, 글머리표 5개/인용 13개(1개 제외로 부분 안내), 13개 인용 모두 두 너비에서 하이라이트 일치. 한계: Chrome 확장 창 크기 조정이 `innerWidth`를 바꾸지 못하고 CSP `frame-ancestors 'none'`으로 iframe 에뮬레이션도 불가해 **375px 검사는 Playwright 번들 Chromium(뷰포트 375×800, 모바일 에뮬레이션)으로 수행**했다(1280px은 Chrome과 Playwright). Chrome JS 도구가 쿼리 문자열 관련 반환을 거부해 일부 확인은 curl/Playwright로 다시 했다. axe는 QA에서 다시 돌리지 않았고 E2E(`summary.spec.ts` 66/66)가 담당한다. 정리 중 `pkill -f next-server`가 다른 로컬 Next.js 서버를 종료했을 수 있다(관찰되지 않음).
- M4(2026-12-05): QA 1회전 `FAIL`(LOW 결함 D1 1건: "안 읽음만" 보기에서 개별 읽음 후 포커스가 `BODY`로 빠짐, 나머지 시나리오 통과) → 프런트엔드 수정(포커스 후보 목록) 후 재QA. 재QA의 첫 시도는 `BLOCKED`(관리자 로그인 자격증명을 읽는 것이 샌드박스에서 거부됨, 우회하지 않음), 재실행 `PASS`(R1–R11, 권고 `Ready for acceptance`). 한계: 재QA는 약 500px에서만 수행했고(데스크톱 1280은 1회전에서 확인) 배지 폴링, 401 오류 경로, 99+ 배지, `visibilitychange`, 50건 페이지네이션, XSS 픽스처는 1회전 결과이며 재실행하지 않았다(수정과 무관). 네트워크 추적은 첫 `read_network_requests` 호출부터 시작되어 개별/모두 읽음 POST는 DOM/포커스 상태로 확인했다. 실제 워커로 가짜 Slack 엔드포인트에 전송하는 시나리오는 수행하지 않았다.
- 하드닝 배치(2026-12-03): QA `PASS`(한 번 `BLOCKED` 후 재실행). 시나리오 S1–S7: 429 다이얼로그와 키보드 동작, 창 이후 복구, CSRF 헤더 순서, 연결 테스트 제공자 버킷, 감사 행, 피드 필터 `autocomplete`, 개발 서버 loopback 바인딩, 회귀 스모크. 한계: Chrome 최소 창 너비 500px라 375px 미확인(500px에서 가로 스크롤 없음, 375px은 E2E), 피드 필터 편집은 `form_input`이라 Chrome 자체 폼 복원은 진짜로 검증하지 못했다. 관찰 O1(낮음): `APP_BASE_URL=http://localhost:3000`에서 `127.0.0.1:3000` 페이지로 변경 요청 시 403(기존 Origin 검사, 문서화된 설정과 일치).

- 관심 회사 전환(2026-12-03): QA `PASS`(D1 포커스 수정과 토글 눌림 스타일 수정 후 재QA 포함). 한계: Chrome 창 최소 너비 500px로 실제 375px 브라우저 너비는 확인하지 못했고 375px은 E2E(모바일 프로젝트)가 검증한다.

- M3: QA `PASS` 3회전. 실제 워커 + 로컬 Ollama로 모델 목록 새로고침과 연결 테스트를 수행했고 워커 SIGTERM 중단 시 결과 미기록과 "결과를 받지 못함" 안내를 확인했다. `APP_ENCRYPTION_KEY`가 없을 때의 UI(키 입력 비활성 + 안내)는 QA로만 검증했고 자동 E2E는 없다. 클라우드 제공자 연결 테스트는 모의 fetch 통합 테스트가 담당한다.

- M1: 전체 QA + 수정 후 표적 재QA 모두 `PASS`.
- 한계 1: Chrome 창을 500px 아래로 줄일 수 없어 375px은 에뮬레이션으로 확인했다(실기기 아님).
- 한계 2: CSP 때문에 axe를 주입할 수 없어 수동 접근성 감사를 수행했다. axe E2E(`@axe-core/playwright`)는 M6에서 전 화면으로 구현되었다(`a11y.spec.ts`).
- 한계 3: 브라우저 확장 프로그램 오버레이 때문에 콤보박스 옵션을 마우스로 클릭하는 동작은 QA에서 검증하지 못했다. 이 동작의 E2E가 M2 이월 항목이다.

- M2: 전체 QA 2회 모두 `PASS`(Chrome 확장). 375px은 에뮬레이션, axe는 CSP로 주입 불가하여 수동 접근성 감사(axe E2E는 M6). 콤보박스 마우스 클릭은 이제 E2E(`combobox.spec.ts`)로 검증한다. 시장 구분 갱신 버튼 결과가 화면 아래에 가려지고 포커스를 잃던 문제는 ResultDialog로 해결(ADR-029).

## 미해결 질문

- 없음.
