# 프로젝트 현황

최종 수정: 2026-12-02

## 현재 목표

- **M0 완료, M1 대기** — 사용자가 `OPENDART_API_KEY`를 `.env`에 넣으면 스파이크 S1–S3 실행 후 결과를 기록하고 M1로 진행한다.
- 활성 기능 기록: [Phase 1 공시 모니터링 및 알림](features/2026-12-01-phase1-disclosure-monitoring.md)

마일스톤 목록 (Phase 1):

| 마일스톤 | 내용                                                                                                             | 상태                       |
| -------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------- |
| M0       | 스캐폴드(의존성, compose, env/로거, Drizzle, `jobs` 큐/러너/워커 골격, 스파이크 스크립트, 테스트 인프라)          | 완료 (커밋 예정)           |
| M1       | 전체 Phase 1 DB 스키마(`0002`), OpenDART 클라이언트 코어, 회사 마스터, 워크스페이스, 인증, `contracts.ts`, 설정 UI | 계획                       |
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
- 2026-12-02: M0 완료 및 검증. 리뷰 결과(수정 1회전 후): code-reviewer `No blocking findings`, security-reviewer `No security blockers`, db-reviewer `No DB blockers`. 커밋 해시: 커밋 예정.

## 다음 할 일

1. 사용자: `.env`에 `OPENDART_API_KEY` 추가(S5는 선택적으로 LLM 키 또는 Ollama).
2. 스파이크 S1–S3 실행(`pnpm spike:corpcode`, `pnpm spike:list`, `pnpm spike:document`) 후 결과를 `docs/`에 기록하고 분류 규칙, 추출기 태그 세트, 쿼터 초기화 시각, G5 폴백 조정(M2/M4 전 게이트).
3. M1 진행(아래 이월 항목 포함).

## M1 이월 항목

- 웹 env의 `ADMIN_PASSWORD_HASH`를 `parseScryptHash`로 검증(잘못된 해시면 시작 시 실패).
- 로그인 scrypt 검증에 전역 동시성 상한 필요(검증 1회당 메모리 약 128 MiB).
- 로거가 복수형/접두 토큰 키(`tokens`, `tokenValue`, `token_hash`)도 마스킹하거나, 원본 세션 토큰을 로그에 남기지 않을 것.
- M4: 문서 수집기의 ZIP 크기 제한과 `rcept_no` 검증.
- `last_error`는 텍스트로만 렌더링.
- M2: 러너 `loop_error` 테스트와 워커 SIGTERM 테스트.
- M1 백필 핸들러는 `memberId`가 더 이상 활성이 아니면 no-op.
- 백필 dedupe 키 `backfill:<memberId>`.
- `next build`는 `src/app`이 생기는 M1 프론트엔드 전까지 실패한다.

## 블로커

- `OPENDART_API_KEY` 미제공 — 스파이크 S1–S3 실행 불가(사용자 조치 필요).

## 알려진 이슈

- 이용약관(G10) 미확인: 공시 원문 및 LLM 요약의 공개 표시 허용 범위가 불명. 사용자 확인 필요.
- G3(쿼터 초기화 시각), G11(뷰어 URL) 수동 확인 대기.
- `pnpm build`(`next build`)는 `src/app`이 없어 실패한다(M1 프론트엔드 이후 해결 예정).
- 과거 prettier가 `docs/`를 재포맷한 적이 있어 `docs/`를 `.prettierignore`에 추가했다.

## 최근 검증 결과

| 날짜       | 명령                                                 | 결과                                                          |
| ---------- | ---------------------------------------------------- | ------------------------------------------------------------- |
| 2026-12-02 | `pnpm install`, `typecheck`, `lint`, `format:check`  | 통과                                                          |
| 2026-12-02 | `pnpm test`                                          | 단위 133/133 통과                                             |
| 2026-12-02 | `pnpm test:integration`                              | 111/111 통과, 연속 3회 실행 모두 통과                         |
| 2026-12-02 | `pnpm test:e2e`                                      | exit 0 (스펙 없음)                                            |
| 2026-12-02 | `pnpm db:migrate`, `db:migrate:test`, `build:worker` | 통과                                                          |
| 2026-12-02 | `pnpm hash-password`                                 | 통과 (대화형 프롬프트 권장)                                   |
| 2026-12-02 | `pnpm audit`                                         | 깨끗함 (esbuild GHSA-67mh-4wv8-2f99는 override로 처리)         |
| 2026-12-02 | `pnpm build` (`next build`)                          | 실패 — `src/app` 없음(예상된 상태)                            |
| 2026-12-02 | `pnpm spike:*`                                       | 미실행 (`OPENDART_API_KEY` 필요)                              |

## 미해결 질문

- G8, G9, G12, G13, G15는 정의만 있고 미해결이다(`PROJECT_CONTEXT.md` 참고).
