# 테스트 전략

최종 수정: 2026-12-02

상태: M0 테스트 인프라 + M1 단위/통합/E2E 테스트 구현됨. 아래 검증 매트릭스의 M2 이후 테스트는 계획이며, 매트릭스의 파일명은 계획값으로 M1 실제 파일과 다를 수 있다(아래 M1 표 참고).

## 테스트 종류와 도구

| 종류         | 도구                                                       | 위치                   | 명령어                  | 명명 규칙   |
| ------------ | ---------------------------------------------------------- | ---------------------- | ----------------------- | ----------- |
| 단위         | Vitest                                                     | `tests/unit/**`        | `pnpm test`             | `*.test.ts` |
| 통합         | Vitest + 실제 Postgres 테스트 DB(`dart_api_test`, compose) | `tests/integration/**` | `pnpm test:integration` | `*.test.ts` |
| E2E / 접근성 | Playwright + `@axe-core/playwright`                        | `tests/e2e/**`         | `pnpm test:e2e`         | `*.spec.ts` |

공통 원칙: 가짜 OpenDART/Slack HTTP 서버, 주입 `fetch`/시계, `LLM_PROVIDER=mock`(테스트 전용)으로 실제 외부 호출을 하지 않는다. 지원 코드는 `tests/support/*`, 픽스처는 `tests/fixtures/*`(키 없는 스파이크 산출물에서 선별). E2E 웹 서버는 `next build && next start` + 워커 + 가짜 서버.

### 검증 매트릭스 (AC → 테스트)

| 인수 기준        | 증거 유형         | 테스트                                                                                                                          |
| ---------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| AC1              | 통합(성능)        | `tests/integration/master/company-search.test.ts` (합성 10만 회사, 200 쿼리, p95 < 500ms, 정렬)                                 |
| AC2              | 통합              | `tests/integration/master/master-sync.test.ts`                                                                                  |
| AC3              | 통합 + E2E        | `tests/integration/workspace/workspace-rules.test.ts`, `tests/e2e/settings.spec.ts`                                             |
| AC4              | 통합              | `tests/integration/ingestion/backfill.test.ts`                                                                                  |
| AC5              | 통합 + E2E        | `tests/integration/ingestion/membership-lifecycle.test.ts`, `tests/e2e/feed.spec.ts`                                            |
| AC6              | 통합              | `tests/integration/ingestion/poll-paging.test.ts`                                                                               |
| AC7              | 통합              | `tests/integration/ingestion/dedupe.test.ts`                                                                                    |
| AC8              | 단위 + 통합       | `tests/unit/ingestion/schedule.test.ts`, `tests/integration/ingestion/alert-latency.test.ts`                                    |
| AC9              | E2E               | `tests/e2e/alert-detail.spec.ts`                                                                                                |
| AC10             | 단위              | `tests/unit/classification/classify.test.ts` + `tests/fixtures/classification/report-names.json` (실제 ≥40, 라벨은 사람이 확인) |
| AC11             | 단위 + 통합       | `tests/unit/alerts/eligibility.test.ts`, `dedupe.test.ts` 케이스                                                                |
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
| AC27             | E2E               | `tests/e2e/auth-mutations.spec.ts` (모든 변경 라우트 비인증 401, 교차 출처 403, 방문자 탐색 시 가짜 서버 호출 카운터 0)         |
| AC28             | E2E + 브라우저 QA | `tests/e2e/responsive.spec.ts`                                                                                                  |
| AC29             | E2E + 브라우저 QA | `tests/e2e/a11y.spec.ts`                                                                                                        |
| AC30             | 단위 + E2E        | `tests/unit/opendart/mask.test.ts`, `tests/e2e/key-leak.spec.ts`                                                                |
| AC31             | 단위 + E2E        | `tests/unit/notifications/slack-format.test.ts`, `tests/e2e/xss.spec.ts`                                                        |
| AC32             | 통합 + E2E        | `workspace-rules.test.ts`, `settings.spec.ts`                                                                                   |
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

### 실행 방법

1. `docker compose up -d` (Postgres `127.0.0.1:54339`)
2. `pnpm db:migrate:test` (테스트 DB 마이그레이션)
3. `pnpm test` / `pnpm test:integration` / `pnpm test:e2e`

### 테스트 DB 안전 장치

`TEST_DATABASE_URL`의 DB 이름은 반드시 `_test`로 끝나야 하며(예: `dart_api_test`), 그렇지 않으면 테스트 지원 코드가 truncate를 거부한다.

## QA 시나리오

브라우저 QA(Claude in Chrome)는 UI 변경 시 필수. 재사용 시나리오(요구사항 S1–S20 기반):

1. 비로그인 방문자: 알림함/피드/상세/원문 뷰어 열람, 변경 UI 비노출.
2. 관리자 로그인 → 회사 검색 → 경쟁사 추가/제거/우리 회사 교체 → 제약 위반 메시지 확인.
3. 피드 필터/정렬/페이지네이션이 URL에 반영되고 새로고침 후 유지.
4. 알림 상세: 필드, 정정 배지/원본 링크, AI 라벨, 요약 상태 라벨, 인용 클릭 → 원문 하이라이트와 포커스.
5. 배너: halt, 키 설정 오류, 점검, 소프트 상한, 폴링 지연, 마스터 없음, 워크스페이스 미구성, Slack 비활성.
6. 375px 및 1280px에서 가로 스크롤 없음, 키보드만으로 주요 흐름 수행.

### M2 QA 시나리오 추가

7. `/feed`: 역할/카테고리/정정/기간/알림만/이전 경쟁사 필터가 URL에 반영되고 새로고침·뒤로 가기에서 유지, 50건 페이지네이션, 정규 URL 리다이렉트, 필터 초기화 후 입력값 갱신.
8. 피드 항목: 역할 배지(자사/경쟁사/이전 경쟁사), 정정 배지와 "추정 원본" 링크, "과거" 라벨, DART 원문 링크(새 탭, `rel="noopener noreferrer"`), 빈 상태 "최근 N일간 공시 없음"과 마지막 성공 시각.
9. 설정: "시장 구분 갱신" 버튼 → 모달 결과(포커스 복원, Esc 닫기, 375px). 상태 페이지의 시장 구분 섹션(마지막 갱신, 미확인 수, 오류 라벨).

## 테스트 계정

- 관리자 계정은 `.env`의 `ADMIN_USERNAME`과 `ADMIN_PASSWORD_HASH`로 구성한다. 해시는 `pnpm hash-password`로 생성(대화형 프롬프트 권장). 비밀번호는 문서화하지 않는다.
- 방문자는 계정이 필요 없다.

## 불안정 테스트

알려진 불안정 테스트 없음(M1·M2 통합/E2E 2회 이상 반복 실행 안정). M1 리뷰 2회전에서 테스트 격리 문제를 수정했다.

## 브라우저 QA 이력과 한계

- M1: 전체 QA + 수정 후 표적 재QA 모두 `PASS`.
- 한계 1: Chrome 창을 500px 아래로 줄일 수 없어 375px은 에뮬레이션으로 확인했다(실기기 아님).
- 한계 2: CSP 때문에 axe를 주입할 수 없어 수동 접근성 감사를 수행했다. axe E2E(`@axe-core/playwright`)는 M5에 추가 예정.
- 한계 3: 브라우저 확장 프로그램 오버레이 때문에 콤보박스 옵션을 마우스로 클릭하는 동작은 QA에서 검증하지 못했다. 이 동작의 E2E가 M2 이월 항목이다.

- M2: 전체 QA 2회 모두 `PASS`(Chrome 확장). 375px은 에뮬레이션, axe는 CSP로 주입 불가하여 수동 접근성 감사(axe E2E는 M6). 콤보박스 마우스 클릭은 이제 E2E(`combobox.spec.ts`)로 검증한다. 시장 구분 갱신 버튼 결과가 화면 아래에 가려지고 포커스를 잃던 문제는 ResultDialog로 해결(ADR-029).

## 미해결 질문

- 없음.
