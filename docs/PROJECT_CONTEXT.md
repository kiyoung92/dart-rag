# 프로젝트 컨텍스트

최종 수정: 2026-12-17

## 새 세션 시작 가이드

읽는 순서:

1. 이 문서 (`docs/PROJECT_CONTEXT.md`)
2. `docs/PROJECT_STATUS.md` — 현재 마일스톤과 미해결 항목
3. `docs/DECISIONS.md` — 확정된 의사결정(ADR)
4. 활성 기능 기록: [로컬 Docker 배포와 Phase 4 이월 정리](features/2026-12-17-local-docker-deploy.md)(이슈 #120, 구현·검증·리뷰 완료, 커밋·병합 전, [ADR-129](DECISIONS.md)·[ADR-130](DECISIONS.md)), [Phase 4 지분/주주 변동 추적](features/2026-12-16-phase4-ownership.md)(구현 완료, 이슈 #102, P4-M0~M2 병합, P4-M3 이슈 #117 병합됨(feature `a5be9ce` → develop `cff6284` PR #118 → main `29b5b7e` PR #119), [ADR-115](DECISIONS.md) ~ [ADR-128](DECISIONS.md), [골든 평가](research/2026-12-17-p4-m3-own-golden.md)), [Phase 3 회사 간 재무 비교](features/2026-12-15-phase3-peer-comparison.md)(진행 중, 이슈 #78, P3-M0 결과는 [스파이크 문서](research/2026-12-15-p3-m0-spike.md), P3-M1 주요계정 일괄 적재는 이슈 #84로 완료·병합, P3-M2 비교 읽기 모델과 UI는 이슈 #87로 완료·병합, P3-M3 전체 재무제표 조회는 이슈 #90으로 완료·병합(PR #91·#92, 개발 DB `0012` 적용, [재측정 문서](research/2026-12-16-p3-m3-full-statement-remeasure.md)), 결정은 [ADR-096](DECISIONS.md)~[ADR-107](DECISIONS.md)), [Phase 1 공시 모니터링 및 알림](features/2026-12-01-phase1-disclosure-monitoring.md)
5. 2026-12-03 모델 변경(우리 회사/경쟁사 → 관심 회사)은 [ADR-033](DECISIONS.md)와 기능 기록의 "관심 회사 전환" 절 참고
6. 2026-12-03 하드닝 배치(감사 로그, DB 요청 제한, catch-up 백필 등)는 [ADR-034~039](DECISIONS.md)와 기능 기록의 "하드닝 배치" 절 참고
7. 2026-12-05 M4(알림함, Slack 전송, 공시 상세, 읽음 처리)는 [ADR-040~041](DECISIONS.md)과 기능 기록의 "M4" 절 참고
8. 2026-12-10 M5(문서 수집/추출, LLM 요약, 인용 원문 뷰어)는 [ADR-042~046](DECISIONS.md), 기능 기록의 "M5" 절, [S5 스파이크 결과](research/2026-12-09-s5-llm-spike.md) 참고
9. 2026-12-10 M6(상태 페이지 공개 범위, `poll_stale`, 관리 작업, 뷰어 창, 하드닝, 인덱스 마이그레이션 `0006`, 전 화면 감사, README)은 [ADR-047~052](DECISIONS.md)와 기능 기록의 "M6" 절 참고. **Phase 1(M0–M6) 완료**, 다음은 Phase 2 계획
10. 2026-12-10 **Phase 2(사업보고서 Q&A) 시작**(이슈 #51). 사용자 결정 D1–D11, 마일스톤 P2-M0~M5, 인수 기준 P2-1~26은 [Phase 2 기능 기록](features/2026-12-10-phase2-report-qa.md), P2-M0 스파이크(이슈 #52, 완료) 결과는 [스파이크 결과](research/2026-12-10-p2-m0-spike.md), 결정은 [ADR-053~054](DECISIONS.md) 참고. **P2-M1(보고서 탐색과 수집, 이슈 #57) 완료**: 마이그레이션 `0007_p2_reports`, 숨은 공시 `filing.origin`, `report.discover`, 보고서 모드 `document.fetch`는 [ADR-055~057](DECISIONS.md), 기능 기록의 "P2-M1" 절, [아키텍처](ARCHITECTURE.md)의 "사업보고서 탐색과 수집" 참고. **P2-M2(청크·임베딩, 이슈 #60) 완료**: 마이그레이션 `0008_p2_chunks`, `report.index`(`llm` 레인, 양보 프리미티브), bge-m3 임베딩, 관리자 재색인은 [ADR-058~063](DECISIONS.md)(ADR-057은 ADR-061로 대체), 기능 기록의 "P2-M2" 절, [아키텍처](ARCHITECTURE.md)의 "사업보고서 청크와 임베딩 색인" 참고. **P2-M3(Q&A 백엔드, 이슈 #66) 완료(커밋 `3e74c99`, PR #67)**: 마이그레이션 `0009_p2_qa`(`qa_question`, `qa_answer`), 관리자 질문 라우트 `POST /api/admin/qa/questions`와 `DELETE /api/admin/qa/questions/{questionId}`, 워커 `qa.answer`(`llm` 레인 우선순위 20), 하이브리드 검색, D7 숫자 경고, `QA_DAILY_CAP`은 [ADR-064~071](DECISIONS.md), 기능 기록의 "P2-M3" 절, [아키텍처](ARCHITECTURE.md)의 "사업보고서 Q&A" 참고. **P2-M4(Q&A 화면, 이슈 #69) 완료(GitHub flow로 반영)**: 페이지 `/qa`, `/qa/{questionId}`(공개 읽기, 관리자 전용 질문 폼·삭제·진단), `router.refresh()` 5초 폴링, `/status`의 "오늘 요약 LLM 호출"·"오늘 Q&A 호출"은 [ADR-072~075](DECISIONS.md), 기능 기록의 "P2-M4" 절, [아키텍처](ARCHITECTURE.md)의 "Q&A 화면" 참고. **P2-M5(평가와 하드닝, 이슈 #72) 완료(develop 스쿼시 `674da52`, PR #73, 릴리스 PR #74, main 병합 커밋 `c77ef7c`)**: P2-25 평가 통과(검색 `hit@prompt` 14/14, 답변 14/14), 키워드 레그를 정확 부분 문자열 IDF로 교체(p95 265 → 34.5 ms), 호모글리프 구분자 무력화, DB 오류 로그 위생, 스윕 순서 수정은 [ADR-076~081](DECISIONS.md), [평가 결과](research/2026-12-14-p2-m5-qa-eval.md), 기능 기록의 "P2-M5" 절 참고. **Phase 2(P2-M0~M5) 완료**(#72·#51 닫힘). 이어서 **P2-M5 이월 정리(이슈 #75)**: 미사용 trgm GIN 삭제(마이그레이션 `0010_p2_drop_chunk_trgm`, [ADR-082](DECISIONS.md)), D7 월·일 규칙([ADR-083](DECISIONS.md)), Q&A 시간 초과 공유 기본 300초([ADR-084](DECISIONS.md)), 지연 테스트 best-of-3-블록([ADR-085](DECISIONS.md))
11. 필요 시 `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/API.md`, `docs/TESTING.md`, `docs/REQUIREMENTS.md`

주의: 2026-12-03에 "우리 회사 + 경쟁사" 모델이 단일 "관심 회사" 목록(최대 11곳, 회사별 대량보유 알림 설정)으로 전환되었고 마이그레이션 `0004_watchlist`가 추가되었다(ADR-033). 이전 문서의 `our`/`peer` 표기는 대체된 이력이다. 공개 저장소이며 누구나 자기 키로 로컬 실행한다(README "Bring your own keys"). M0, M1은 완료(`9d828f0`, `d39520a`). M2(분류, 폴링, 백필, 영속화, `/feed`, 시장 구분 일괄 갱신, ResultDialog)는 2026-12-02 구현·검증 완료이며 bb10205이다. M3(LLM 설정 UI: 제공자 선택, Ollama 모델 목록, API 키 암호화 저장, 워커 연결 테스트)는 2026-12-02 구현·검증 완료(`8cd77c5`)다. M4(알림함 `/`, Slack 전송, 공시 상세 `/filings/[rceptNo]`, 관리자 전용 읽음 상태와 헤더 배지, 상태 페이지 Slack 섹션)는 2026-12-05 구현·검증·리뷰 완료이고 `2b83b9b`이며 다음은 M5다. LLM 설정은 DB가 env보다 우선한다([ADR-032](DECISIONS.md)). 마일스톤은 M3 LLM 설정 UI, M4 알림+Slack, M5 문서+요약, M6 상태/하드닝으로 재번호되었다(ADR-026). 알림함은 M4에서 구현되었고(`ComingSoon` 삭제) 상태 페이지는 시장 구분과 Slack 섹션이 있고 나머지는 M6이다.

## 프로젝트 개요

- 목적: OpenDART(금융감독원 전자공시) 오픈API 기반 웹 앱. FDE(Forward Deployed Engineer) 포트폴리오 프로젝트.
- 대상 사용자(페르소나): 상장사 회사 집합을 추적하려는 누구나(공개 저장소, 각자 자기 키로 로컬 실행). 분석 대상은 동등한 "관심 회사" 0~11곳(2026-12-03, ADR-033). 이전: 한국 상장사 IR 팀, 우리 회사 1 + 경쟁사 0~10(대체됨).
- 제외 범위: Innoforest 류의 스타트업 데이터(국민연금 고용, 투자 라운드, 특허 등).
- 단계별 로드맵:
  1. Phase 1 — 공시 모니터링 및 알림 (출처 인용이 있는 LLM 요약 포함)
  2. Phase 2 — 사업보고서 Q&A (인용 포함) — 완료(2026-12-10 시작, P2-M0~M5 완료, P2-25 평가 통과, 이슈 #72의 PR 병합과 릴리스 PR 후 #51 닫음)
  3. Phase 3 — 회사 간 재무 비교 (계정과목 정규화) — 진행 중(2026-12-15, 이슈 #78, 제품 결정 D1–D12는 [ADR-086](DECISIONS.md), 기록은 [기능 기록](features/2026-12-15-phase3-peer-comparison.md)). P3-M0 스파이크 완료(이슈 #81, [결과](research/2026-12-15-p3-m0-spike.md), [ADR-087](DECISIONS.md)~[ADR-090](DECISIONS.md)), P3-M1 완료·병합(이슈 #84, 마이그레이션 `0011`, 큐 `fin.bulk_load`, [ADR-091](DECISIONS.md)~[ADR-095](DECISIONS.md)), P3-M2 완료·병합(이슈 #87, 공개 `/compare`, [ADR-096](DECISIONS.md)~[ADR-102](DECISIONS.md)), P3-M3 완료·병합(이슈 #90, PR #91·#92, 마이그레이션 `0012` 개발 DB 적용, 실호출 재측정 [결과](research/2026-12-16-p3-m3-full-statement-remeasure.md), 큐 `fin.fetch_full`, 공개 `/compare/statements`, [ADR-103](DECISIONS.md)~[ADR-107](DECISIONS.md)), P3-M4 완료·병합(이슈 #96, PR #97·#98, main `77d3bcb`, 이슈 #78 종료, 이월 정리 이슈 #99 진행 중, [ADR-114](DECISIONS.md)), 공개 `GET /api/compare/export` CSV, `/compare` 추세 차트(`metric`), 골든 평가 `pnpm eval:fin`, [결과](research/2026-12-16-p3-m4-fin-golden.md), [ADR-108](DECISIONS.md)~[ADR-113](DECISIONS.md)). Phase 3 구현은 P3-M4 병합으로 끝났다. 대체됨 (2026-12-16): ~~다음은 P3-M4~~, ~~P3-M1 병합 대기, 다음은 P3-M2~~. D4 확정(Python 없음)
  4. Phase 4 — 지분/주주 변동 추적 — 구현 완료(2026-12-16, 이슈 #102, 제품 결정 D1–D11은 [ADR-115](DECISIONS.md), 기록은 [기능 기록](features/2026-12-16-phase4-ownership.md)). 마일스톤 P4-M0(스파이크)·P4-M1(적재)은 병합, P4-M2(읽기 모델과 화면, 이슈 #114)는 병합, P4-M3(차트·CSV·링크·골든 평가, 이슈 #117)는 구현·검증 완료·병합 전이며 Phase 4 구현이 끝났다. 대체됨 (2026-12-17): ~~다음은 P4-M0 스파이크. 구현은 시작하지 않았다.~~ 이월 정리 이슈 #99는 병합 완료(PR #100·#101, main `53a2a57`)
- 핵심 설계 원칙: 로컬 우선(Docker Compose Postgres), 웹과 워커는 별도 프로세스, 외부 호출은 워커만 수행(신뢰 경계), LLM은 제공자 중립 인터페이스 + 우리 코드에서 인용문 검증.

## 기술 스택

(모두 승인된 Phase 1 계획 기준. 버전은 설치 시점 최신 안정판이며 `pnpm-lock.yaml`로 고정 예정)

| 영역             | 선택                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| 런타임           | Node 24 (`.nvmrc` = `24`, `engines.node >=24`). 로컬 확인: Node `v24.18.0`                        |
| 패키지 매니저    | pnpm 11 (로컬 확인: `11.9.0`)                                                                     |
| 컨테이너 (이슈 #120) | Docker Compose, 다단계 `Dockerfile`(기반 `node:24-bookworm-slim` 다이제스트 고정, 웹은 Next.js standalone), DB는 `pgvector/pgvector:pg17`(고정하지 않음). 새 npm 의존성 없음 |
| 저장소 형태      | 단일 패키지(모노레포 아님), 진입점 2개: Next.js 웹, `src/worker/main.ts`                          |
| 웹               | Next.js App Router (16.x), React 19, 읽기는 RSC, 변경은 Route Handler(Server Action 미사용)       |
| 스타일           | Tailwind CSS v4 (컴포넌트 라이브러리 없음)                                                        |
| DB               | PostgreSQL 17 (`pgvector/pgvector:pg17` 이미지, Phase 1에서는 vector 확장 미생성), `pg_trgm` 사용 |
| ORM/마이그레이션 | Drizzle ORM + `pg` + drizzle-kit, SQL 마이그레이션은 `drizzle/`에 커밋                            |
| 작업 큐          | 자체 구현 Postgres `jobs` 테이블 (`FOR UPDATE SKIP LOCKED`)                                       |
| HTTP             | 전역 `fetch`를 모든 클라이언트에 주입                                                             |
| ZIP / 파싱       | `fflate`, `htmlparser2`                                                                           |
| 검증             | `zod`                                                                                             |
| LLM              | `@anthropic-ai/sdk`, `openai`, Ollama는 HTTP API 직접 호출                                        |
| 인증             | node:crypto `scrypt` + DB 기반 불투명 세션 토큰                                                   |
| 로깅             | 자체 JSON 로거(비밀값 마스킹 필수)                                                                |
| 워커 빌드        | `tsx`(개발), `tsup`(번들)                                                                         |
| 테스트           | Vitest, Playwright, `@axe-core/playwright`                                                        |
| 린트/포맷        | ESLint 9 flat config + Prettier                                                                   |

운영 의존성(승인됨): `next`, `react`, `react-dom`, `drizzle-orm`, `pg`, `zod`, `fflate`, `htmlparser2`, `@anthropic-ai/sdk`, `openai`, `server-only`.
개발 의존성: `typescript`, `@types/node`, `@types/react`, `@types/react-dom`, `@types/pg`, `drizzle-kit`, `tsx`, `tsup`, `tailwindcss`, `@tailwindcss/postcss`, `eslint`, `eslint-config-next`, `typescript-eslint`, `prettier`, `vitest`, `@playwright/test`, `@axe-core/playwright`.

Phase 3에서만 Python 워커가 추가될 수 있다(정규화 전용, ADR-001/ADR-007 참고). 단 Phase 3 결정 D4(ADR-086)는 Python 없이 TS 매핑을 쓰며, P3-M0에서 비표준 계정 비중이 크면 재검토한다.

## 명령어

2026-12-03 관심 회사 전환 검증 기준(`typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과). M6(2026-12-10)은 인덱스 전용 마이그레이션 `0006_m6_indexes`를 추가했다(웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작, README "Upgrading to migration 0006", 롤백은 [데이터 모델](DATA_MODEL.md)). 현재 마이그레이션은 `0000`–`0006`이다. M4(2026-12-05)는 마이그레이션이 없어 `db:migrate` 순서 제약이 없다(`0005`까지 적용 상태 유지, 코드 되돌리기만으로 롤백). 업그레이드 시 `pnpm db:migrate` 전에 `pg_dump` 백업(README "Upgrading to the watchlist model"). 2026-12-03 하드닝 배치: 마이그레이션 `0005_audit_rate_limit`은 새 코드를 시작하기 **전에** 적용해야 한다(README "Upgrading to migration `0005_audit_rate_limit`", 없으면 관리자 변경 요청이 500). "검증됨"은 M0 검증에서 실제 실행되어 통과한 항목이다.

| 용도                                 | 명령어                                                                            | 검증 여부                                                              |
| ------------------------------------ | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 의존성 설치                          | `pnpm install`                                                                    | 검증됨                                                                 |
| 로컬 DB 기동 (개발 흐름)             | `docker compose up -d db` (Postgres `127.0.0.1:54339`, 환경 변수 `DART_DB_PORT`. 2026-12-17부터 인자 없는 `docker compose up -d`는 웹·워커까지 띄우므로 개발에는 `db`를 지정한다. 모든 compose 명령에 `.env`(또는 `DART_ENV_FILE`)가 필요하다) | 검증됨 (통합 테스트가 이 DB를 사용)                                    |
| 로컬 전체 배포 (이슈 #120)            | `docker compose build` → `docker compose up -d`(db → migrate → web `127.0.0.1:3000`(`DART_WEB_PORT`) + worker). 첫 실행 절차(`hash-password`, 키 생성)는 README "Local deployment (Docker Compose)". 업그레이드는 `docker compose up -d --build` | 스모크로 검증됨(`pnpm test:docker` 75/75, 2026-12-17). 개발 DB 볼륨에서의 실제 배포는 병합 후 진행 예정 |
| 컨테이너 스모크 (로컬 전용)           | `pnpm test:docker` (= `bash tests/docker/smoke.sh`, 격리 프로젝트·포트·이미지 태그, [테스트 전략](TESTING.md)) | 검증됨 (2026-12-17, 75/75 연속 3회 + 메인 세션 재실행 1회, 깨끗한 복사본. 첫 실행 1회는 스크립트 결함으로 실패 후 수정) |
| 수동 마이그레이션 (컨테이너)          | `docker compose run --rm migrate node dist/migrate.js` (`migrate` 서비스의 보호 모드가 거부했을 때, `pg_dump` 백업 뒤) | 스모크·통합 테스트로 검증됨 |
| DB 마이그레이션                      | `pnpm db:migrate`                                                                 | 검증됨                                                                 |
| 테스트 DB 마이그레이션               | `pnpm db:migrate:test`                                                            | 검증됨                                                                 |
| 마이그레이션 생성                    | `pnpm db:generate` (0004 생성에 사용. 관심 회사 전환 후 실행 시 변경 없음 확인. 컬럼 추가+삭제를 한 번에 생성하면 대화형 rename 프롬프트가 뜨므로 2단계 생성 절차 사용) | 검증됨 (2026-12-03, 변경 없음) |
| 관리자 비밀번호 해시 생성            | `pnpm hash-password` (대화형 프롬프트 권장)                                       | 검증됨                                                                 |
| 웹 개발 서버                         | `pnpm dev` (= `next dev -H 127.0.0.1`, http://localhost:3000, loopback만 바인딩. LAN 노출은 README의 옵트인 참고. `APP_BASE_URL`과 같은 호스트명으로 접속해야 변경 요청이 통과한다) | 검증됨 (2026-12-03 QA: `127.0.0.1:3000`만 리스닝, 로그인 200, 변경 요청 200)   |
| 워커 개발 실행                       | `pnpm dev:worker`                                                                 | 미검증                                                                 |
| 웹 빌드                              | `pnpm build`                                                                      | 검증됨 (2026-12-03 통과)                                               |
| 워커 빌드                            | `pnpm build:worker`                                                               | 검증됨                                                                 |
| 프로덕션 실행                        | `pnpm start`(= `next start -H 127.0.0.1`, loopback만 바인딩), `pnpm start:worker` | `pnpm start` 검증됨(E2E), `start:worker` 미검증                        |
| 로그인 throttle 비상 해제            | `pnpm auth:clear-throttle [--all]` (`scripts/clear-login-throttle.ts`)            | 구현됨 (`auth-maintenance.test.ts` 가 테스트 DB 로 직접 실행 검증)      |
| pre-commit 비밀 스캔 훅 활성화(선택) | `git config core.hooksPath .githooks` (gitleaks가 있으면 사용, 없으면 내장 패턴. ADR-039) | 검증됨 (`tests/unit/tooling/pre-commit-hook.test.ts`, gitleaks 분기는 미검증) |
| 린트                                 | `pnpm lint`                                                                       | 검증됨                                                                 |
| 포맷                                 | `pnpm format` / `pnpm format:check`                                               | `format:check` 검증됨                                                  |
| 타입체크                             | `pnpm typecheck`                                                                  | 검증됨                                                                 |
| 단위 테스트                          | `pnpm test`                                                                       | 검증됨 (3126, P4-M1 수정 1회차 2026-12-17)                                   |
| 통합 테스트                          | `pnpm test:integration`                                                           | 검증됨 (3285, P4-M1 수정 1회차 2026-12-17)                                  |
| E2E 테스트                           | `pnpm test:e2e`                                                                   | 검증됨 (P4-M1 최초 실행 2026-12-17: 데스크톱 558, 모바일 558, 무키 6, 이후 `status`·`a11y`·`responsive` 172 재실행. 이전 기록: 818, 회귀만, P2-M5 2026-12-14. 데스크톱 1280 + 모바일 375 + `no-encryption-key` 프로젝트(포트 3101)) |
| 로컬 평가(Q&A, CI 아님) | `pnpm eval:qa --phase=<단계>`(단계: index, restore, measure, retrieval, answer, drop) (실제 OpenDART 2회, 로컬 Ollama `bge-m3`·`qwen3:8b`, 일회용 `dart_api_eval`. [테스트 전략](TESTING.md)의 "P2-M5 평가 실행") | 검증됨 (2026-12-13~14 실행, [평가 결과](research/2026-12-14-p2-m5-qa-eval.md)) |
| 로컬 평가(재무 수치 골든, CI 아님) | `pnpm eval:fin --phase=<단계>`(단계: fetch, extract, compare, crosscheck, drop. `compare`는 `--truth`와 `--expect-sha256` 필요) (실제 OpenDART `document.xml` 최대 10회·실제 8회, 개발 DB `dart_api` 읽기 전용, 일회용 `dart_api_eval`. [테스트 전략](TESTING.md)의 "P3-M4 골든 평가 실행") | 검증됨 (2026-12-16 실행, [평가 결과](research/2026-12-16-p3-m4-fin-golden.md)) |
| 로컬 평가(지분 골든, CI 아님) | `pnpm eval:own --phase=<단계>`(단계: plan, ingest, stride, fetch-docs, extract, compare, drop. `compare`는 `--truth`와 `--expect-sha256` 필요, `plan`은 호출 0회 건식 실행) (실제 OpenDART 누적 상한 100회·실제 77회, 일회용 `dart_api_eval`만 사용. [테스트 전략](TESTING.md)의 "P4-M3 골든 평가 실행") | 검증됨 (2026-12-17 실행, [평가 결과](research/2026-12-17-p4-m3-own-golden.md)) |
| 스파이크(실제 API 사용, `.env` 필요) | `pnpm spike:corpcode`, `pnpm spike:list`, `pnpm spike:document`, `pnpm spike:llm`, `pnpm spike:fin`, `pnpm spike:ownership` | `spike:ownership`은 2026-12-16 P4-M0로 실행됨(호출 68회, 예산 100회, 단계 `--phase=corp\|db\|ds004\|ds002\|periods\|nodata\|list\|join\|analyze`, `--with-db`는 읽기 전용 개발 DB, [결과](research/2026-12-16-p4-m0-spike.md)). `spike:fin`은 2026-12-15 P3-M0로 실행됨(호출 99회, 누적 예산 150회, 캐시로 재실행 무비용, [결과](research/2026-12-15-p3-m0-spike.md)). `spike:corpcode/list/document`는 2026-12-02 실행됨. S5(LLM)는 2026-12-09 로컬 Ollama로 1회 실행(스크립트 임시 변형, 아래 "S5" 참고) |

참고: `docs/`는 `.prettierignore`에 등록되었다(과거 prettier가 문서를 재포맷한 적이 있음).

로컬 도구 확인됨: Node `v24.18.0`, pnpm `11.9.0`, Docker `28.5.1`, Docker Compose `v2.40.3`(앱 서비스의 `required: true` env_file은 compose 2.24 이상 필요).

## 디렉터리 구조

(M5: `core/{documents,summaries}`와 `core/llm/generate*.ts`(워커 전용, 웹 임포트 금지), `server/queries/source.ts`, `app/filings/[rceptNo]/source`, `components/{SummarySection,SourceViewer,SourceHighlightFocus}`, 워커 레인 `dart`/`side`/`llm`)

(단일 패키지. M2까지 `core/{config,shared,jobs,opendart,master,workspace,auth,classify,ingestion,audit,rate-limit}`, `server/{auth,queries(feed,status,workspace)}`, `app/{api,login,settings,status,feed,filings}`(M4: 알림함 `/`와 `filings/[rceptNo]`), `components`(+`ui/ResultDialog.tsx`), `lib`(`feed-query.ts`, `categories.ts`, `market-sync-errors.ts`, `kst-format.ts`), `worker/{scheduler,handlers}`, `core/notifications`(M4, 워커 전용 Slack 전송), `server/{alerts.ts,queries(alerts,filing)}`(M4), `proxy.ts`, `instrumentation*.ts` 구현됨. 분류는 `src/core/classify`, 수집은 `src/core/ingestion`(poll/backfill/persist/schedule), 시장 배치는 `src/core/master/{market-sync,market-state,corp-cls}.ts`)

| 경로                                         | 역할                                                                                                                                                                                    |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/**`                                | 도메인 로직(서버 전용). 웹/워커 공용. `config`, `shared`(M6: `poll-schedule.ts` 순수 폴링 일정 헬퍼), `opendart`, `master`, `workspace`, `classification`, `ingestion`, `alerts`, `notifications`, `documents`, `summaries`, `jobs`, `financials`(P3-M1, **워커 전용**: `accounts`, `parse`, `plan`, `persist`, `bulk-load`, P3-M3 추가 `full-rows`, `full-plan`, `full-persist`, `fetch-full`. 웹 코드는 ESLint로 임포트할 수 없고 웹은 `@/db/schema/financials`, `@/lib/fin-bulk`, `@/lib/fin-full`만 쓴다) |
| `src/db/**`                                  | Drizzle 스키마와 클라이언트                                                                                                                                                             |
| `drizzle/`                                   | SQL 마이그레이션 `0000`–`0009`(`0009_p2_qa`: `qa_question`, `qa_answer`, 대기 질문 1건 부분 유니크 인덱스; `0007_p2_reports`: `vector` 확장, `report`, `report_discovery_state`, `filing.origin`; `0008_p2_chunks`: `report_chunk`(`vector(1024)`), `report` 색인 메타데이터 열)                                                                                                                                                                        |
| `src/worker/**`                              | 워커 진입점, 스케줄러, 핸들러 레지스트리                                                                                                                                                |
| `src/server/**`                              | 웹 전용 백엔드: 인증/세션, HTTP 헬퍼, 읽기 모델 쿼리(`queries/`), DTO(`contracts.ts`), 웹 쓰기 모듈(`alerts.ts`, M6 `system.ts`)                                                                                                 |
| `src/lib/**`                                 | 양쪽에서 쓰는 동형 헬퍼 (피드 URL 쿼리, KST 표시 포맷)                                                                                                                                  |
| `src/app/api/**`                             | Route Handler (백엔드 소유)                                                                                                                                                             |
| `src/app/**` (api 제외), `src/components/**` | 프론트엔드 UI (한국어)                                                                                                                                                                  |
| `scripts/`                                   | `migrate.ts`, `hash-password.ts`, `spikes/*`, `eval/*`(P2-M5 로컬 Q&A 평가와 P3-M4 `fin-golden*.ts` 재무 골든 평가, 제품 코드가 가져오지 않음)                                                                                                                                            |
| `tests/`                                     | `unit/`, `integration/`, `e2e/`, `support/`, `fixtures/`                                                                                                                                |
| `.githooks/`                                 | 선택형 pre-commit 훅(`pre-commit`, 비밀 스캔, ADR-039)                                                                                                                                  |
| `Dockerfile`, `.dockerignore`, `docker-compose.yml` | 이슈 #120: 다단계 이미지(`web`·`worker` 대상), 빌드 컨텍스트 제외 목록, 서비스 `db`·`migrate`·`web`·`worker`([아키텍처](ARCHITECTURE.md)의 "배포 구조") |
| `tests/docker/`                              | 컨테이너 스모크 `smoke.sh`(로컬 전용, `pnpm test:docker`) |
| `docker/initdb/`                             | 테스트 DB 생성 SQL                                                                                                                                                                      |
| `spikes-output/`                             | 스파이크 결과물(git 제외, 키 마스킹)                                                                                                                                                    |

(P3-M2, 이슈 #87: 공개 비교 화면. `src/lib/compare-query.ts`(URL 상태), `src/lib/compare-format.ts`(BigInt 포맷), `src/lib/compare-metrics.ts`(순수 엔진·DTO·뷰 모델), `src/server/queries/compare.ts`(`getCompare` 스냅샷 읽기), `src/app/compare/page.tsx`, `src/components/compare/{CompareSelector,CompareOptions,CompareTable}.tsx`, 공개 라우트 `src/app/api/compare/companies/search/route.ts`, `src/core/master/search.ts`의 `requireFinancials` 옵션. 테스트 지원은 `tests/support/{compare-seed,measure}.ts`, `tests/e2e/support/compare-data.ts`. 마이그레이션·새 의존성 없음.)

(P3-M3, 이슈 #90: 전체 재무제표. `src/lib/fin-full.ts`(저장 행 스키마·라벨·디듀프 키, 웹·워커 공용), `src/lib/full-statement-query.ts`(URL 상태), `src/lib/full-statement-view.ts`(순수 정렬·포맷·뷰 모델), `src/server/queries/full-statements.ts`(`getFullStatements` 스냅숏 읽기), `src/app/compare/statements/page.tsx`, `src/components/compare/{FullStatementTable,FullStatementFetchButton,FullStatementPoller}.tsx`, 관리자 라우트 `src/app/api/admin/financials/full-statements/route.ts`, 마이그레이션 `drizzle/0012_p3_fin_full_statement.sql`. 테스트 지원은 `tests/support/fin-full.ts`, `tests/e2e/support/full-statement-data.ts`. 새 의존성 없음.)

(P3-M4, 이슈 #96: CSV·차트·골든 평가. `src/app/api/compare/export/route.ts`(공개 GET CSV), `src/lib/compare-csv.ts`(순수 CSV 작성기·수식 방어), `src/lib/compare-chart.ts`(순수 차트 뷰 모델, BigInt 좌표), `src/components/compare/CompareChart.tsx`(서버 컴포넌트 SVG), `src/lib/compare-query.ts`(`metric`·`compareExportHref`), `scripts/eval/fin-golden{,-lib}.ts`(`pnpm eval:fin`). 공개 라우트는 `GET /api/compare/export?a=&b=&basis=`와 `GET /api/compare/companies/search` 둘이다.)

(P4-M2, 이슈 #114: 지분 화면. `src/server/queries/ownership.ts`(읽기 모델, `REPEATABLE READ READ ONLY` 스냅숏), `src/lib/ownership-view.ts`(DTO·뷰 모델·문구), `src/lib/ownership-format.ts`(정확 서식), `src/app/ownership/page.tsx`, `src/app/ownership/[corpCode]/page.tsx`, `src/components/ownership/*`(서버 컴포넌트 + 클라이언트 `OwnershipRefreshButton`·`OwnershipPoller`). 새 API·스키마 없음, [ADR-124](DECISIONS.md).)
(P4-M3, 이슈 #117: 지분 차트·CSV·링크·골든 평가. `src/lib/ownership-chart.ts`(순수 차트 뷰 모델, BigInt 좌표), `src/components/ownership/OwnershipTrendChart.tsx`(서버 SVG), `src/lib/ownership-csv.ts`(순수 CSV 작성기), `src/app/api/ownership/export/route.ts`(공개 GET CSV), `src/server/queries/ownership.ts`의 `ownershipAvailableSql`(알림·공시 링크 술어), `scripts/eval/own-golden.ts`·`own-golden-lib.ts`(로컬 골든 평가). 계획기 `src/core/ownership/plan.ts`는 `hyslr`을 5개 연도 모두 받는다. 새 스키마·의존성 없음, [ADR-125](DECISIONS.md) ~ [ADR-128](DECISIONS.md).)

모듈 경계는 ESLint `no-restricted-imports`로 강제할 계획이다. 상세 규칙은 [아키텍처](ARCHITECTURE.md) 참고.

## 환경 변수

이름과 용도만 기록한다(값 금지). 전체 목록은 `.env.example`(계획)에 둔다.

- Docker Compose 배포(이슈 #120, compose 보간용): `DART_ENV_FILE`(앱 서비스가 읽는 env 파일 경로, 기본 `.env`), `DART_WEB_PORT`(웹 호스트 포트, 기본 3000), `DART_OLLAMA_BASE_URL`(워커의 Ollama 주소, 기본 `http://host.docker.internal:11434`), `DART_IMAGE_TAG`(이미지 태그, 기본 `local`). compose는 컨테이너 안의 `DATABASE_URL`·`APP_BASE_URL`·`OLLAMA_BASE_URL`을 덮어쓴다.
- 워커 하트비트(이슈 #120, 워커 전용, 선택): `WORKER_HEARTBEAT_FILE`(절대 경로, 정상 tick 뒤 시각 기록, compose가 `/tmp/dart-worker-heartbeat`로 설정, 비면 기록 안 함).
- 공통: `DART_DB_PORT`(compose 호스트 포트, 기본 54339), `DATABASE_URL`, `TEST_DATABASE_URL`, `APP_BASE_URL`, `DART_VIEWER_URL_TEMPLATE`(G11 템플릿), `LOG_LEVEL`
- 웹 전용: `ADMIN_MUTATION_RATE_LIMIT_PER_MIN`(관리자 변경 요청 전역 분당 한도, 정수 1–100000, 기본 60), `LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR`(제공자별 연결 테스트 시간당 한도, 정수 1–100000, 기본 10), `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`(`pnpm hash-password` 출력, 부팅 시 형식 검증), `SESSION_SECRET`(32바이트 이상, 세션 토큰/IP 해시용 HMAC 키), `SESSION_TTL_HOURS`, `TRUSTED_PROXY_HOPS`(정수 ≥0, 기본 0. 0이면 XFF 무시·전역 상한만, ≥1이면 XFF 오른쪽 N번째 항목 기준 IP별 제한. ADR-023)
- 워커 / OpenDART: `OPENDART_API_KEY`(워커 전용, 웹 env 스키마에는 없음), `OPENDART_BASE_URL`(https 또는 loopback http만 허용, ADR-037), `DART_DAILY_SOFT_CAP`, `DART_QUOTA_RESET_HOUR_KST`, `DART_HTTP_TIMEOUT_MS`, `DART_MAX_RETRIES`, `DART_RETRY_BASE_MS`
- 폴링: `POLL_PEAK_DAYS`, `POLL_PEAK_START`, `POLL_PEAK_END`, `POLL_PEAK_INTERVAL_MIN`, `POLL_OFFPEAK_INTERVAL_MIN`, `POLL_LOOKBACK_DAYS`, `BACKFILL_DAYS`, `LIST_PAGE_COUNT`, `MASTER_SYNC_INTERVAL_DAYS`, `MARKET_SYNC_INTERVAL_DAYS`(시장 구분 일괄 갱신 주기, 기본 7일), `MARKET_SYNC_MAX_COMPANY_CALLS`(실행당 `company.json` 호출 상한, 기본 1000)
- 재무 일괄 적재(P3-M1, 워커 전용): `FIN_BULK_ENABLED`(기본 true, 스케줄 등록만 끈다. 핸들러는 항상 등록되어 관리자 버튼은 동작), `FIN_BULK_YEARS`(기본 5, 1–10, 첫 적재 회계연도 수), `FIN_BULK_REFRESH_DAYS`(기본 7, 1–365, 최신 두 회계연도 갱신 주기). 큐 `fin.bulk_load`, 마이그레이션 `0011`, 원장 목적 `fin_bulk`([ADR-091](DECISIONS.md)~[ADR-095](DECISIONS.md)).
- 전체 재무제표 조회(P3-M3, 워커 전용): `FIN_FULL_ENABLED`(기본 true, 스케줄러 스윕의 자동 등록만 끈다. 핸들러는 항상 등록되어 관리자 버튼은 동작). 조회 연도 창과 갱신 주기는 `FIN_BULK_YEARS`·`FIN_BULK_REFRESH_DAYS`를 그대로 쓴다(화면은 항상 5개 연도). 큐 `fin.fetch_full`, 원장 목적 `fin_full`, 마이그레이션 `0012`([ADR-103](DECISIONS.md)~[ADR-107](DECISIONS.md)).
- 지분 데이터 적재(P4-M1, 워커 전용): `OWNERSHIP_ENABLED`(기본 true, 스케줄러 스윕의 자동 등록만 끈다. 핸들러는 항상 등록되어 관리자 라우트는 동작하고, 보류된 수동 요청은 설정과 무관하게 다시 등록한다), `OWNERSHIP_REFRESH_DAYS`(기본 7, 1–365, `majorstock`과 `no_data` 연도 L 항목의 갱신 주기). 큐 `ownership.refresh`, 원장 목적 `ownership`, 마이그레이션 `0013`([ADR-120](DECISIONS.md)~[ADR-123](DECISIONS.md)).
- 문서: `DOCUMENT_NOT_FOUND_RETRY_MIN`, `DOCUMENT_MAX_ZIP_MB`(M5부터 응답 크기와 압축 해제 총 크기에 적용)
- Slack: `SLACK_WEBHOOK_URL`(워커 전용, https만, 비어 있으면 비활성. M4부터 사용: 비활성이면 새 알림의 전송 행은 `skipped`), `SLACK_MAX_RETRIES`(기본 3, 0–10, 총 POST ≤ 1 + 값). Slack 메시지의 상세 링크는 `APP_BASE_URL`로 만들어지므로 기본값 `http://localhost:3000`에서는 로컬에서만 열린다. M4에서 새 환경 변수는 없다
- LLM 공통: `LLM_PROVIDER`(`ollama|anthropic|openai|none`, `mock`은 테스트 전용), `LLM_DAILY_CAP`, `LLM_MAX_INPUT_CHARS`, `LLM_MAX_OUTPUT_TOKENS`, `LLM_TIMEOUT_MS`(M5에서 기본값 120000 → **300000**, [ADR-045](DECISIONS.md)). `LLM_DAILY_CAP`은 요약 호출(`llm_call`, `purpose=filing_summary`)만 센다(기본 50). `QA_DAILY_CAP`(P2-M3, 공통, 정수 0 이상, 기본 50)은 사업보고서 Q&A 호출(`purpose=qa_answer`)만 세며 요약 상한과 독립이다(0이면 모든 질문이 `cap_exceeded`). 웹은 `/status` 표시에, 워커는 상한 판정에 쓴다. P2-M3의 다른 설정(검색 K, 예산, 키워드 수 등)은 코드 상수이고 기존 `LLM_*`, `OLLAMA_*`를 재사용한다
- Anthropic: `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`(기본 `claude-opus-5-5`), `ANTHROPIC_EFFORT`, `ANTHROPIC_SERVER_FALLBACKS`(M5에서 기본값 true → **false**, 베타 조합이 실호출로 검증되기 전까지)
- OpenAI: `OPENAI_API_KEY`, `OPENAI_MODEL`
- Ollama: `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_NUM_CTX`, `OLLAMA_EMBED_MODEL`(P2-M2, 워커 전용, 기본 `bge-m3`, 임베딩 모델. `report.embed_model`과 글자 그대로 비교하며 바꾸면 현재 `ready` 보고서를 다시 임베딩한다. 사용 전 `ollama pull bge-m3`)
- 사업보고서 색인(P2-M2, 워커 전용): `REPORT_INDEX_ENABLED`(색인 핸들러·스윕 스위치, 기본 `true`, `false`면 보고서가 `queued`로 남음, D3 운영 스위치)
- 워커 런타임: `JOB_RETENTION_SUCCEEDED_DAYS`, `JOB_RETENTION_FAILED_DAYS`, `WORKER_TICK_SEC`, `WORKER_SIDE_CONCURRENCY`
- 사업보고서(P2-M1, 워커 전용): `REPORT_DISCOVERY_ENABLED`(자동 탐색 스위치, 기본 `true`, `false`면 새 탐색 enqueue 없음), `REPORT_DISCOVERY_LOOKBACK_DAYS`(탐색 창 일수, 기본 730, 365–3650), `REPORT_MAX_PARAGRAPHS`(보고서 문서 문단 상한, 기본 40000, 1000–200000, 이벤트 공시는 고정 20,000)
- 테스트 전용: `ALLOW_MOCK_LLM`
- M3 구현: `APP_ENCRYPTION_KEY`(웹/워커 공통, 선택 항목. DB에 저장되는 LLM API 키의 AES-256-GCM 암호화 키, base64 32바이트 또는 hex 64자, 생성: `openssl rand -base64 32`; 분실하면 저장된 키를 다시 입력해야 한다; 없으면 앱은 기동하지만 키 저장은 412 `encryption_not_configured`). 위 LLM/Anthropic/OpenAI/Ollama env는 UI(DB) 설정이 없을 때의 폴백이며 DB 값이 우선한다. 워커는 제공자 키/모델 env가 없어도 부팅한다. `OLLAMA_BASE_URL`은 env로만 설정한다(UI/API 변경 불가).

## 외부 연동 서비스

| 서비스                                          | 경계                                                                               |
| ----------------------------------------------- | ---------------------------------------------------------------------------------- |
| OpenDART (`https://opendart.fss.or.kr/api/...`) | 워커만 호출. 모든 호출은 `api_call_ledger`에 기록, 가드(halt + soft cap) 통과 필수 |
| LLM (Ollama 로컬 / Anthropic / OpenAI)          | 워커만 호출(`src/core/llm/generate*.ts`, M5 요약 생성). 제공자 중립 인터페이스, 인용문 검증은 자체 코드(`src/core/summaries/validate.ts`). 요청에 도구 없음, 문서는 신뢰할 수 없는 데이터 구분자 사이에만 |
| Slack Incoming Webhook                          | 워커만 호출(`src/core/notifications`). 선택(환경 변수), 알림마다 개별 메시지, 요약문은 전송하지 않음, 최대 1회 전송, 결과 불명은 재전송 안 함, M4 이전 알림은 전송 안 함 |
| DART 뷰어 링크                                  | 외부 링크만 제공(호출 없음). URL `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=<rcept_no>` 확인됨(G11) |

## OpenDART 확인된 사실

출처: 승인된 요구사항 입력(사용자 브리프). 실제 호출로 검증된 것은 아직 없다.

- 호출: `GET https://opendart.fss.or.kr/api/...`, 인증키는 `crtfc_key` 쿼리 파라미터.
- 상태 코드: `000`, `010`, `011`, `012`, `013`, `014`, `020`(일일 한도 약 20,000건 이상), `021`, `100`, `101`, `800`, `900`, `901`.
- `list.json`: `corp_code` 생략 가능(생략 시 조회 기간 3개월 이내), `page_count` 최대 100.
- `document.xml`은 ZIP을 반환한다.
- `fnlttSinglAcntAll`은 2015년부터 제공.
- DS005 = 주요사항보고서 36개 API. 최대주주·감사의견은 DS002에만 있다.

## 미검증 항목 (G1–G16)

2026-12-02 스파이크 S1–S3로 G1, G2, G4, G5, G14가 해결되었고([결과](research/2026-12-02-opendart-spikes.md)) G7은 결정되었다. G3, G6은 미검증이고 G16은 부분 해결(2026-12-09 S5)이다(G10, G11은 2026-12-02 수동 확인으로 해결/부분 해결)(표의 방법/폴백 열은 원래 계획이며, 해결 항목은 ADR-013 ~ ADR-018 참고). 각 항목은 M0 스파이크에서 검증하고 폴백을 둔다. 설계는 가정된 답에 의존하지 않는다.

2026-12-15 Phase 3 P3-M0 스파이크([결과](research/2026-12-15-p3-m0-spike.md))는 G3(할당량 초기화 시각)를 측정하지 않았고 미검증으로 유지한다. G7(DS005)은 변함없다. 새로 확인된 OpenDART 재무 API 사실(`fnlttMultiAcnt` 계약, `013`, HTML-200, 상장 정의)은 [ADR-087](DECISIONS.md)~[ADR-090](DECISIONS.md)에 있다.

| ID  | 내용                                                                 | 검증 방법 / 폴백                                                                                            |
| --- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| G1  | corpCode 파일 형식(ZIP 엔트리명, 인코딩, 요소명)                     | 스파이크 S1                                                                                                 |
| G2  | document ZIP 내용물, 마크업과 인코딩                                 | 스파이크 S3. 추출기는 버전 관리(`EXTRACTOR_VERSION`)·관대한 파서. 실패 시 "원문 없음"                       |
| G3  | 일일 한도 초기화 시각과 집계 기준                                    | 수동 확인(OpenDART FAQ/약관). `DART_QUOTA_RESET_HOUR_KST` 설정 + 5분 여유                                   |
| G4  | `rm` 값, `report_nm` 접두어 목록(예: `[기재정정]`)                   | 스파이크 S2                                                                                                 |
| G5  | 제3자 5% 보고서가 발행사 `corp_code`로 조회되는지                    | 스파이크 S2. 폴백: `pblntf_ty=D` corp_code 없는 추가 폴링                                                   |
| G6  | 공시 색인 지연(문서 014 가능성)                                      | `document.fetch` 지연 재시도, `rcept_dt` 대비 `first_seen_at` 로깅                                          |
| G7  | DS005 구조화 데이터 사용 여부                                        | 결정: Phase 1은 `report_nm` 분류만 사용, DS005는 Phase 3/4로 연기                                           |
| G10 | 이용약관(원문 저장·표시, LLM 처리 허용 여부)                         | 부분 해결(2026-12-02): 금지 조항/출처 표기 의무 없음, FAQ "상업적 사용" 본문은 사용자 확인 필요. 폴백: 원문 뷰어를 관리자 전용으로 토글 |
| G11 | DART 뷰어 URL 형식                                                   | 해결(2026-12-02): `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=<rcept_no>` 유효하면 공시 페이지, 무효하면 "거부". `DART_VIEWER_URL_TEMPLATE`로 템플릿화 |
| G14 | 페이징 중 정렬 안정성                                                | 스파이크 S2. 겹치는 조회 기간 + 멱등 upsert + `total_count` 변동 시 1페이지 재조회                          |
| G16 | 대형 공시의 LLM 컨텍스트/비용                                        | 부분 해결(2026-12-09, 실행됨: Ollama `qwen3:8b`, 공시 3건, [결과](research/2026-12-09-s5-llm-spike.md)). 한 요약 66–99초, 인용 정확 19/22, `think:false` 필요. Anthropic/OpenAI 형태는 미검증. `LLM_MAX_INPUT_CHARS` 절단, 일일 상한 유지 |
| G8  | 최대주주 변동이 `list.json`에 거래소공시(`pblntf_ty` I)로 나타나는지 | 해결(정보용, P4-M0): [연구 §3.12](research/2026-12-16-p4-m0-spike.md)                                       |
| G9  | DS004/DS002 파라미터와 응답 형태                                     | 해결(2026-12-16 P4-M0): 네 엔드포인트 이름·파라미터 확인, `majorstock`은 약 2년 창([ADR-116](DECISIONS.md), [결과](research/2026-12-16-p4-m0-spike.md)) |
| G12 | 인증키 IP 제한 가능 여부(012)와 배포 IP에 대한 영향                  | 미해결                                                                                                      |
| G13 | DART 공시/게시의 통상 시간대(폴링 튜닝용)                            | 미해결                                                                                                      |
| G15 | 향후 호스트의 스케줄러 주기/타임아웃 제한                            | 미해결                                                                                                      |

## 용어집

| 용어              | 설명                                                                   |
| ----------------- | ---------------------------------------------------------------------- |
| OpenDART          | 금융감독원 전자공시 오픈API                                            |
| `corp_code`       | OpenDART 고유 회사 코드(8자리)                                         |
| `stock_code`      | 종목코드(영숫자 6자), 비상장사는 없음                                       |
| `rcept_no`        | 접수번호(14자리), 공시 고유 키                                         |
| `report_nm`       | 공시 보고서명                                                          |
| `llm` 레인        | M5에서 추가된 워커 작업 레인(동시성 1). `summary.generate`만 실행해 요약이 한 번에 하나씩 돌고 `notify.slack`을 막지 않는다 |
| 인용(citation)    | 요약 글머리표가 가리키는 원문 구절. 정규화 후 저장된 문단의 부분 문자열이어야 하며 `file_name`, `para_id`, `char_start/char_end`로 뷰어에서 하이라이트한다 |
| `table_row`       | 추출기가 표의 한 행을 `셀 \| 셀 \| 셀` 형태의 한 문단으로 만든 종류(LLM이 보는 형식과 동일) |
| IR                | Investor Relations                                                     |
| 관심 회사         | 워크스페이스에서 모니터링하는 동등한 회사(활성 최대 11곳, 한도는 추가 시에만 검사). 이전의 우리 회사(`our`)/경쟁사(`peer`) 개념을 대체(2026-12-03, ADR-033) |
| 이전 관심 회사    | 제외되어 멤버십이 종료된 회사. 공시는 피드의 "이전 관심 회사 포함"(`former=1`)으로 본다 |
| 대량보유 알림 설정 | 회사별 `workspace_member.large_holding_alert`(기본 꺼짐). 켠 회사의 5% 보고만 알림, 다른 카테고리는 모든 관심 회사 알림. 재추가 시 기본값으로 초기화 |
| 아웃박스 (Slack) | 알림 INSERT와 같은 트랜잭션에서 `notification_delivery(pending)` 행과 `notify.slack` 작업을 만드는 방식(M4, ADR-040) |
| `unknown` 전송 | 요청이 나갔는지 알 수 없는 Slack 전송. 절대 다시 보내지 않고 상태 페이지에 표시(M4) |
| 읽음 상태 | 단일 전역 `alert.read_at`. 관리자에게만 보인다(M4, ADR-041) |
| 백필(backfill)    | 회사 추가 시 과거 90일 공시를 알림 없이 적재                           |
| 알림 카테고리     | 알림 대상으로 분류된 공시 종류(예: 유상증자, 감자, 대량보유 등)        |
| 대량보유          | 주식등의대량보유상황보고서(5% 보고). 회사의 대량보유 알림 설정이 켜져 있을 때만 알림 |
| halt              | OpenDART 호출 중단 상태(`rate_limited`, `config_error`, `maintenance`) |
| soft cap          | 일일 호출 소프트 상한(`DART_DAILY_SOFT_CAP`). 백필/문서/`market_sync` 호출만 차단 |
| `fin_full`(원장 목적) | `fnlttSinglAcntAll` 호출의 `api_call_ledger.purpose`. 소프트 상한 대상, 별도 집계. P3-M3 |
| 스냅숏(전체 재무제표) | `fin_full_statement`의 한 행: 회사·연도·보고서·기준당 응답 1건과 행 배열 jsonb. P3-M3, [ADR-103](DECISIONS.md) |
| 앵커(정렬) | `/compare/statements`에서 회사·그룹별로 표준 `account_id`가 처음 나온 행. 같은 id의 두 회사 앵커만 한 행에 정렬된다. P3-M3, [ADR-106](DECISIONS.md) |
| `basis`(비교 기준) | `/compare`의 URL 파라미터 `auto`(회사·연도 열마다 연결 우선, 없으면 별도)·`cfs`·`ofs`(엄격). P3-M2, [ADR-098](DECISIONS.md) |
| `metric`(차트 지표) | `/compare`의 URL 파라미터. 추세 차트가 그리는 지표(금액 12 + 비율 6, 기본 `revenue`). P3-M4, [ADR-109](DECISIONS.md) |
| 골든 평가(P3-24) | 저장한 재무 수치를 실제 사업보고서 문서와 표 단위 반올림 안에서 대조하는 로컬 평가. `pnpm eval:fin`. P3-M4, [ADR-110](DECISIONS.md) |
| 대량보유 상황보고 | 5% 이상 보유자의 보유·변동 보고. OpenDART DS004 `majorstock`. Phase 4 출처. 지분율은 "주식등" 기준일 수 있다([기능 기록](features/2026-12-16-phase4-ownership.md)) |
| 최대주주 현황     | 정기보고서의 최대주주와 특수관계인 보유 주식·지분율. OpenDART DS002 `hyslrSttus`. 변동은 `hyslrChgSttus`. Phase 4 출처 |
| 특수관계인        | 최대주주와 특별한 관계에 있는 주주(친족·계열사 등). `hyslrSttus` 행에 나오며 합계 행 형태는 P4-M0에서 확인 |
| 주식의 총수       | 발행 주식 총수(주식 종류별 포함). OpenDART DS002 `stockTotqySttus`. 지분율의 분모. Phase 4 출처 |
| 차이 열           | `/compare`의 "차이 (A − B)" 열. 가장 최근 연도의 두 회사 열 뒤에만 있다. P3-M2 |
| `requireFinancials` | `searchCompanies`의 옵션. `reprt_code='11011'` 재무 행이 있는 회사만 검색한다(공개 비교 검색, [ADR-100](DECISIONS.md)) |
| `corp_cls`        | 시장 구분 Y(유가) K(코스닥) N(코넥스) E(기타). 일괄 갱신 배치로 채움   |
| `market_sync`     | 시장 구분 일괄 갱신 작업(`master.market_sync`)과 원장 purpose (ADR-025) |
| ResultDialog      | 작업 결과를 알리는 모달 컴포넌트(`<dialog>`, ADR-029)                  |
| 인용(citation)    | LLM 요약 불릿이 가리키는 원문 문단과 인용문                            |
| `qa_question` / `qa_answer` | Q&A 질문 1건당 1행 / 답변 문장 1개당 1행(P2-M3). 인용은 `owner_type='qa_answer'`, `owner_id = qa_answer.id` |
| `number_warning`  | D7: 답변 문장의 숫자가 그 문장의 검증된 인용에 모두 있지 않을 때 true. 문장은 버리지 않고 경고만 표시 |
| RRF               | Reciprocal Rank Fusion. 벡터와 키워드 검색 순위를 `1/(60+순위)` 합으로 결합(P2-M3, k=60) |
| 아웃박스          | 같은 트랜잭션에서 작업(job)을 enqueue하는 패턴                         |
