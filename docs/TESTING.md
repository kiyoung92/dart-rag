# 테스트 전략

최종 수정: 2026-12-02

상태: M0 테스트 인프라와 단위/통합 테스트 구현됨. 아래 검증 매트릭스의 나머지 테스트는 계획.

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

M0 결과(2026-12-02): 단위 133/133, 통합 111/111(연속 3회 통과). E2E 스펙은 아직 없다(`pnpm test:e2e`는 exit 0).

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

## 테스트 계정

- 관리자 계정은 `.env`의 `ADMIN_USERNAME`과 `ADMIN_PASSWORD_HASH`로 구성한다. 해시는 `pnpm hash-password`로 생성(대화형 프롬프트 권장). 비밀번호는 문서화하지 않는다.
- 방문자는 계정이 필요 없다.

## 불안정 테스트

알려진 불안정 테스트 없음(통합 테스트 연속 3회 통과).

## 미해결 질문

- 없음.
