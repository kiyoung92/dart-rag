# 프로젝트 현황

최종 수정: 2026-12-02

## 현재 목표

- **M0, M1 완료(M1은 `05cd709`), 다음은 M2(분류, 폴링, 백필, 영속화, 피드)** — S5(LLM)는 사용자가 LLM 키 또는 Ollama를 제공할 때까지 보류. 스파이크 결과: [스파이크 결과](research/2026-12-02-opendart-spikes.md).
- 활성 기능 기록: [Phase 1 공시 모니터링 및 알림](features/2026-12-01-phase1-disclosure-monitoring.md)

마일스톤 목록 (Phase 1):

| 마일스톤 | 내용                                                                                                             | 상태                       |
| -------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------- |
| M0       | 스캐폴드(의존성, compose, env/로거, Drizzle, `jobs` 큐/러너/워커 골격, 스파이크 스크립트, 테스트 인프라)          | 완료 (`a83254e`)           |
| M1       | 전체 Phase 1 DB 스키마(`0002`), OpenDART 클라이언트 코어, 회사 마스터, 워크스페이스, 인증, `contracts.ts`, 설정 UI | 완료 (`05cd709`)           |
| M2       | 분류, 폴링, 백필, 영속화, 피드                                                                                   | 계획                       |
| M3       | 알림, Slack, 알림함, 공시 상세                                                                                   | 계획                       |
| M4       | 문서 수집/추출, LLM 요약, 인용 원문 뷰어                                                                         | 계획                       |
| M5       | 상태 페이지, 배너, 하드닝, 접근성, 전체 E2E                                                                      | 계획                       |

후속 단계 로드맵:

| Phase   | 내용                                              | 상태 |
| ------- | ------------------------------------------------- | ---- |
| Phase 2 | 사업보고서 Q&A (인용 포함, pgvector 활성화)       | 계획 |
| Phase 3 | 경쟁사 재무 비교(계정 정규화, 선택적 Python 워커) | 계획 |
| Phase 4 | 지분/주주 변동 추적                               | 계획 |

## 최근 완료

- 2026-12-01: Phase 1 요구사항 및 기술 계획 사용자 승인(ADR-010 포함 모두 승인 확인). 문서 세트 초기 작성.
- 2026-12-02: M0 완료 및 검증. 리뷰 결과(수정 1회전 후): code-reviewer `No blocking findings`, security-reviewer `No security blockers`, db-reviewer `No DB blockers`. 커밋 해시: `a83254e`.
- 2026-12-02: 스파이크 S1–S3 실행 및 기록(G1, G2, G4, G5, G14 해결). ADR-013 ~ ADR-018 추가, AC1/AC24 문구 갱신.

- 2026-12-02: M1 완료 및 검증(`05cd709`). 20개 테이블 스키마, OpenDART 코어, 마스터 동기화/검색, 워크스페이스, 관리자 인증(throttle/CSRF/부팅 검증), 설정/로그인 UI. 검증: 단위 306/306, 통합 524/524, E2E 38/38, `next build` 통과, 브라우저 QA `PASS` 2회, 리뷰 2회전 모두 통과. ADR-019 ~ ADR-024 추가.

## 다음 할 일

1. M2 진행(아래 이월 항목 포함).
2. 사용자: S5용 LLM 키 또는 Ollama 제공(G16 검증). 수동 확인: G3, G10, G11. 제품 결정: 비회원 회사의 시장(`corp_cls`) 표시.
3. M4 구현 시 요약 파이프라인은 ADR-020 규약을 따른다.

## M2 이월 항목

- `backfill.company` 핸들러 구현: M1에서 enqueue된 작업이 `queued`로 남아 있으며 핸들러가 생기면 처리된다. `memberId`가 더 이상 활성이 아니면 no-op, `running`/`paused_cap` 상태를 회귀시키지 않을 것.
- `list.json` 항목으로 `corp.corp_cls` 업서트. 비회원 회사의 시장은 unknown으로 남는다(제품 결정 사용자 대기).
- 수집 시 빈 `stock_code`를 NULL로 정규화(ADR-019).
- `clearExpiredDartHalt`를 스케줄러 tick에 연결(ADR-022).
- E2E: 콤보박스 옵션 마우스 클릭(M1 QA는 확장 프로그램 오버레이 때문에 검증 못함).
- 피드 쿼리는 `corp`에 LEFT JOIN하거나 `filing.corp_name` 사용(`filing.corp_code`에 FK 없음).
- "t 시점 활성" 쿼리는 반개구간 `effective_from <= t AND (effective_to IS NULL OR t < effective_to)`.
- M2: 러너 `loop_error` 테스트와 워커 SIGTERM 테스트.

## 이후 마일스톤 이월 항목

- M4: 요약 재생성 시 `citation`을 명시적으로 삭제(FK 없음). `llm_call`은 제공자 호출 전 `pending` 삽입, 응답 도착 시 `succeeded`(검증 실패여도), 전송 오류 시 `failed`(ADR-020). 문서 수집기 ZIP 크기 제한과 `rcept_no` 검증.
- M5: axe E2E(`@axe-core/playwright`) 추가(M1 QA는 CSP 때문에 axe 주입 불가, 수동 감사로 대체).
- `last_error`는 텍스트로만 렌더링.
- 공개 노출 전: 로그인 엔드포인트에 IP 허용 목록 또는 MFA(ADR-023).
- (해결됨) M0 이월이던 `ADMIN_PASSWORD_HASH` 시작 시 검증, scrypt 동시성 상한, 로거 세션 토큰 마스킹, `next build` 실패는 M1에서 모두 처리했다. M1 백필 핸들러 항목은 M2로 이동했다.

## 블로커

- S5(G16) 실행에 LLM 키 또는 Ollama 필요(M4 LLM 요약 전 게이트, M1에는 영향 없음).

## 알려진 이슈

- 이용약관(G10) 미확인: 공시 원문 및 LLM 요약의 공개 표시 허용 범위가 불명. 사용자 확인 필요.
- G3(쿼터 초기화 시각, 기본 00:00 KST 설정 가능), G6(색인 지연 분포), G11(뷰어 URL) 미검증.
- 브라우저 QA 한계: Chrome 창 500px 미만 불가(375px은 에뮬레이션), CSP로 axe 주입 불가(수동 감사 수행, axe E2E는 M5).
- `TRUSTED_PROXY_HOPS=0`(기본)에서는 전역 15분 100회 실패 상한 소진으로 관리자 잠금이 가능하다. 해제: `pnpm auth:clear-throttle`. 공개 노출 전 IP 허용 목록 또는 MFA 필요(ADR-023).
- 과거 prettier가 `docs/`를 재포맷한 적이 있어 `docs/`를 `.prettierignore`에 추가했다.

## 최근 검증 결과

| 날짜       | 명령                                                 | 결과                                                          |
| ---------- | ---------------------------------------------------- | ------------------------------------------------------------- |
| 2026-12-02 | `pnpm typecheck`, `lint`, `format:check`             | 통과 (M1)                                                     |
| 2026-12-02 | `pnpm test`                                          | 단위 306/306 통과 (M1)                                        |
| 2026-12-02 | `pnpm test:integration`                              | 524/524 통과, 여러 번 반복 실행 안정 (M1)                     |
| 2026-12-02 | `pnpm test:e2e`                                      | 38/38 통과 (데스크톱 1280 + 모바일 375) (M1)                  |
| 2026-12-02 | `pnpm build` (`next build`)                          | 통과 (M1)                                                     |
| 2026-12-02 | 브라우저 QA                                          | `PASS` 2회(전체 + 수정 후 표적 재QA). 한계는 알려진 이슈 참고 |
| 2026-12-02 | 리뷰 1·2회전                                         | code `No blocking findings`, security `No security blockers`, db `No DB blockers` (두 회전 모두) |
| 2026-12-02 | `pnpm audit`, `db:migrate*`, `build:worker` (M0)     | 통과 (M0 시점 기록)                                           |
| 2026-12-02 | `pnpm spike:*` (S1–S3)                               | 실행 완료, 총 143회 호출, 결과는 research 문서에 기록. S5 미실행 |

## 미해결 질문

- G8, G9, G12, G13, G15는 정의만 있고 미해결이다(`PROJECT_CONTEXT.md` 참고).
