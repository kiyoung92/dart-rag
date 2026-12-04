# 프로젝트 현황

최종 수정: 2026-12-05

## 현재 목표

- **2026-12-05: M4(알림함, Slack 전송, 공시 상세, 읽음 처리) 구현·검증·리뷰 완료, `2b83b9b`([ADR-040](DECISIONS.md), [ADR-041](DECISIONS.md)).** 알림함 `/`(최신순 50건, 이전 관심 회사 포함, 관리자 전용 읽음 상태/"안 읽음만"/"모두 읽음"/헤더 배지 60초 폴링), `/filings/[rceptNo]`(저장된 모든 공시), 관리자 API 3개, Slack 개별 전송(트랜잭션 아웃박스, 최대 1회 상태 기계, 페이싱, 정리 스윕), 상태 페이지 Slack 섹션. **마이그레이션 없음, 새 의존성 없음**(롤백은 코드 되돌리기뿐). 다음은 M5. 상세는 [기능 기록](features/2026-12-01-phase1-disclosure-monitoring.md)의 "M4" 절.
- **2026-12-03: M4 이전 하드닝 배치 구현·검증·리뷰 완료, `38bdae0`([ADR-034](DECISIONS.md) ~ [ADR-039](DECISIONS.md)).** 마이그레이션 `0005_audit_rate_limit`(`admin_audit_log`, `rate_limit_bucket`), DB 기반 요청 제한(429 `rate_limited`), 재추가 catch-up 백필 창, OpenDART https/응답·ZIP 상한, `pnpm dev` loopback 바인딩, 선택형 pre-commit 훅. 업그레이드는 새 코드 시작 **전에** `pnpm db:migrate`. 상세는 [기능 기록](features/2026-12-01-phase1-disclosure-monitoring.md)의 "하드닝 배치" 절.
- **2026-12-03: 관심 회사 단일 목록 전환 구현·검증 완료(`e80468a`, [ADR-033](DECISIONS.md)).** "우리 회사/경쟁사" 모델 제거, 마이그레이션 `0004_watchlist`. 업그레이드는 반드시 웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작 순서.
- **M0, M1, M2 완료. M3(LLM 설정 UI) 구현·검증 완료(`8cd77c5`).** M4는 위 항목 참고. 스파이크 결과: [스파이크 결과](research/2026-12-02-opendart-spikes.md).
- 활성 기능 기록: [Phase 1 공시 모니터링 및 알림](features/2026-12-01-phase1-disclosure-monitoring.md)
- 마일스톤 번호는 2026-12-02에 재배정되었다([ADR-026](DECISIONS.md)).

마일스톤 목록 (Phase 1):

| 마일스톤 | 내용                                                                                                                                            | 상태                         |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| M0       | 스캐폴드(의존성, compose, env/로거, Drizzle, `jobs` 큐/러너/워커 골격, 스파이크 스크립트, 테스트 인프라)                                         | 완료 (`9d828f0`)             |
| M1       | 전체 Phase 1 DB 스키마(`0002`), OpenDART 클라이언트 코어, 회사 마스터, 워크스페이스, 인증, `contracts.ts`, 설정 UI                              | 완료 (`d39520a`)             |
| M2       | 분류, 폴링, 백필, 영속화(알림 행만), 피드, 전체 상장사 시장(`corp_cls`) 일괄 갱신, 결과 모달(ResultDialog)                                      | 완료·검증됨, bb10205       |
| M3       | LLM 설정 UI(Ollama 텍스트 모델 선택, Claude/OpenAI 선택, API 키 UI 등록·암호화 저장, 워커 연결 테스트)                                          | 완료·검증됨 (`8cd77c5`)      |
| M4       | 알림 자격/알림함, Slack, 공시 상세, 읽음 처리 (구 M3)                                                                                           | 완료·검증됨, `2b83b9b`       |
| M5       | 문서 수집/추출, LLM 요약, 인용 원문 뷰어 (구 M4)                                                                                                | 계획 (다음)                  |
| M6       | 상태 페이지, 배너, 하드닝, 접근성(axe E2E), 전체 E2E (구 M5)                                                                                    | 계획                         |

후속 단계 로드맵:

| Phase   | 내용                                                                                                      | 상태 |
| ------- | --------------------------------------------------------------------------------------------------------- | ---- |
| Phase 2 | 사업보고서 Q&A (인용 포함, pgvector 활성화)                                                               | 계획 |
| Phase 3 | 회사 간 재무 비교: 전체 상장사 주요계정 `fnlttMultiAcnt` 일괄 적재 + 전체 재무제표 필요 시 조회, 2사 클릭 비교 UI ([ADR-028](DECISIONS.md)) | 계획 |
| Phase 4 | 지분/주주 변동 추적                                                                                       | 계획 |

## 최근 완료

- 2026-12-05: M4 구현·검증·리뷰 완료(`2b83b9b`). 사용자 결정 D1–D8(2026-12-04) 반영. 검증: 단위 989, 통합 1336, E2E 380 통과, `typecheck`/`lint`/`format:check`/`build`/`build:worker` 통과, `db:generate` 변경 없음. 브라우저 QA `PASS`(1회전 LOW 결함 D1 수정 후 재QA), code `No blocking findings`, security `No security blockers`, db `No DB blockers`. ADR-040, ADR-041 추가. AC26 수정(읽음 상태와 배지는 관리자 전용, 개수는 전체), AC33 해석(총 POST ≤ `1 + SLACK_MAX_RETRIES`, `failed` 종결).
- 2026-12-03: 하드닝 배치 구현·검증·리뷰 완료(`38bdae0`). 감사 로그 `admin_audit_log`, DB 기반 요청 제한(관리자 변경 60/분, 연결 테스트 10/시간 제공자별, 429 `rate_limited`, fail closed), 재추가 catch-up 백필, `OPENDART_BASE_URL` https/loopback과 응답·ZIP 상한, `pnpm dev` loopback 바인딩, 선택형 pre-commit 훅, 0004/0005 수동 롤백 SQL 테스트 검증, `APP_ENCRYPTION_KEY` 없는 서버 E2E(포트 3101). 이전 이월 항목 다수 해소(아래 "하드닝 배치에서 이월").
- 2026-12-01: Phase 1 요구사항 및 기술 계획 사용자 승인(ADR-010 포함 모두 승인 확인). 문서 세트 초기 작성.
- 2026-12-02: M0 완료 및 검증. 리뷰 결과(수정 1회전 후): code-reviewer `No blocking findings`, security-reviewer `No security blockers`, db-reviewer `No DB blockers`. 커밋 해시: `9d828f0`.
- 2026-12-02: 스파이크 S1–S3 실행 및 기록(G1, G2, G4, G5, G14 해결). ADR-013 ~ ADR-018 추가, AC1/AC24 문구 갱신.
- 2026-12-02: M1 완료 및 검증(`d39520a`). 20개 테이블 스키마, OpenDART 코어, 마스터 동기화/검색, 워크스페이스, 관리자 인증, 설정/로그인 UI. ADR-019 ~ ADR-024 추가.
- 2026-12-02: M2 구현 및 검증 완료(bb10205). 분류기(`CLASSIFIER_VERSION 1`), 폴링/백필/영속화/스케줄러, `/feed` 페이지, 시장 구분 일괄 갱신 배치, ResultDialog. 마이그레이션 없음(0000–0002 유지). ADR-025 ~ ADR-031 추가. 수동 확인 G10, G11 해결(아래 및 [스파이크 결과](research/2026-12-02-opendart-spikes.md)).

- 2026-12-02: M3 구현 및 검증 완료(`8cd77c5`). LLM 설정 UI(제공자 선택, Ollama 텍스트 모델 목록 갱신, Claude/OpenAI API 키 암호화 저장, 워커 연결 테스트), 마이그레이션 `0003_llm_settings`, 신규 env `APP_ENCRYPTION_KEY`. ADR-027 구현 완료 처리, ADR-032 추가. 상세는 [M3 기능 기록](features/2026-12-01-phase1-disclosure-monitoring.md).

- 2026-12-03: 공개 저장소 준비. 예시 테스트 값 정리, README "Bring your own keys", 커밋 이력 재작성(noreply 작성자 이메일, `Claude-Session` 트레일러 제거, 모든 커밋의 가짜 키 교체). 이에 따라 문서의 커밋 해시를 갱신했다.
- 2026-12-03: 관심 회사 전환 구현 및 검증 완료(`e80468a`). 단일 동등 목록(활성 최대 11곳, 추가 시에만 검사), 회사별 대량보유 알림 설정(`workspace_member.large_holding_alert`, 기본 꺼짐, 마이그레이션이 `our`→켜짐 / `peer`→꺼짐), 새 라우트 `POST /api/admin/workspace/companies`, `DELETE`/`PATCH /companies/{corpCode}`, 이전 라우트 삭제, 검색 `isWatched`, 피드 `isFormer`와 역할 필터 삭제, 데모 시드 6개 동등. 상세는 [기능 기록](features/2026-12-01-phase1-disclosure-monitoring.md)의 "관심 회사 전환" 절.

## 다음 할 일

0. 개발 DB(`dart_api`)는 `pg_dump`($HOME 경로) 후 `pnpm db:migrate`로 `0005`를 적용한 다음 새 코드를 시작한다. M4 자체는 마이그레이션이 없다.
1. M4 커밋(메인 세션, 해시 기록 후 문서의 "`2b83b9b`" 갱신). 이후 M5 계획 수립: 문서 수집/추출, LLM 요약, 인용 원문 뷰어. 요약은 `composeAlertHooks`로 아웃박스 훅에 추가한다.
2. S5(G16) 실행: 로컬 Ollama에 `qwen3:8b`, `llama3.1:8b`, `exaone3.5:7.8b`, `qwen2.5:7b`(+ 임베딩 `bge-m3`)가 있어 이제 실행 가능. 사용자 수동 확인: G3, 상업적 사용 FAQ(G10 잔여).
3. M5 구현 시 요약 파이프라인은 ADR-020 규약을 따르고, LLM 설정은 M3의 `resolveProviderConfig`(DB > env 우선순위)를 재사용한다.

## 이월 항목

### M4에서 이월 (수용/관찰)

- **DB 리뷰 LOW 1(스냅샷 일관성)**: `getAlerts`의 목록, `count(*)`, `max(id)`(`latestAlertId`), 읽지 않음 개수가 같은 스냅샷이 아니다. 밀리초 창에서 새 알림이 끼면 "모두 읽음"이 보지 않은 알림을 읽음 처리할 수 있다(알림은 사라지지 않음). 수정안: 같은 문장에서 `max(id)` 조회 또는 `REPEATABLE READ READ ONLY` 트랜잭션.
- **DB 리뷰 LOW 2(M6)**: `notification_delivery`에 PK와 `(alert_id, channel)` 유니크뿐이다. 행이 많이 늘면 `(updated_at) WHERE status IN ('pending','sending')` 부분 인덱스(+ 상태 목록용)를 검토한다.
- **`retries_exhausted`가 마지막 오류 코드를 덮어씀**: 재시도 소진 시 `last_error`가 `retries_exhausted`가 되어 429 폭주, 5xx, DNS 실패를 구분할 수 없다(마지막 코드는 경고 로그 `slack.delivery_last_error`에만).
- **공개 상태 페이지의 `lastError` 노출**: 방문자도 Slack 사용 여부, 상태별 건수, 최근 실패 최대 10건의 고정 코드 라벨(예: `http_404:no_service`)을 본다(비밀/URL 없음, 보안 리뷰 수용). 원하지 않으면 `recentIssues`를 관리자 전용으로 바꾼다.
- **배지 `visibilitychange`는 자동 테스트가 없음**: 숨김 탭 중지와 복귀 시 즉시 갱신(컴포넌트 테스트 프레임워크 없음, 1회전 QA는 폴링만 확인). `MarkReadOnView`의 Strict Mode 이중 effect와 다중 워커 페이싱도 자동 테스트가 없다.
- **실제 워커 부팅 + 가짜 Slack 엔드포인트 통합 미검증**: 검증은 실제 `processNextJob` + 핸들러 + DB + 주입된 가짜 fetch였다. `main.ts` 부팅과 실제 Slack 호출은 수행하지 않았다.
- **LS1 E2E 불안정은 계속 관찰 중**(M4 전체 E2E 2회에서는 재현되지 않음).
- 수용: 일반 텍스트 `@here`, 서식 문자(`*`, `_`), bidi 제어문자는 Slack 메시지에서 이스케이프하지 않는다(멘션/링크 주입은 차단). 다중 워커 프로세스에서는 페이서가 프로세스별이다. `APP_BASE_URL` 기본값이라 Slack 상세 링크는 로컬에서만 열린다.
- 해소됨(이 배치): Slack 전송/요약 enqueue 이음새 `onAlertCreated` 미연결(M4에서 Slack 아웃박스 훅을 연결, 요약은 M5).
- README 상단의 "Status" 줄과 "Admin API" 표는 M4 이전 상태 그대로다(M6에서 README 마무리, 관리자 알림 라우트 3개는 [API 명세](API.md) 참고).

### 하드닝 배치에서 이월 (수용/관찰)

- **LS1 E2E 불안정(관찰)**: `tests/e2e/llm-settings.spec.ts:171`이 E2E 첫 전체 실행에서 1회 실패했고(단언 메시지 미캡처) 이후 전체 3회와 단독 25회가 통과해 재현되지 않았다. 재발 시 첫 단언 메시지와 trace를 확보한다([테스트 전략](TESTING.md) "불안정 테스트").
- **QA 관찰 O1(낮음)**: `APP_BASE_URL=http://localhost:3000`에서 `http://127.0.0.1:3000`으로 열면 변경 요청이 403이다(기존 Origin 검사, 문서화된 설정과 일치). loopback IP 접속을 지원할지는 미결.
- **훅의 gitleaks 분기 미검증**: gitleaks 미설치. 내장 패턴은 연결 문자열 비밀번호를 탐지하지 않고, `example`이 들어간 줄은 통과하며, `set -f`가 없다. `gitleaks protect`는 신규 버전에서 폐기될 수 있다(fail closed).
- **고정 창 2배 버스트**: 창 경계에서 한도의 최대 2배가 통과할 수 있다. 전역 버킷이라 유효한 관리자 세션이 최대 60초간 소진시킬 수 있다(비상 해제 `DELETE FROM rate_limit_bucket;`).
- 웹/워커가 서로 다른 호스트로 분리되면 시계 차이로 만료 버킷이 조금 일찍 삭제될 수 있다(현재 같은 호스트).
- `llm.active_provider_changed` 감사 이전은 보류(현재 로그만).
- 선택 테스트 권고: purge와 consume 동시성, `backfill_completed_at > last_success_at` 전체 창 고정, 429 다이얼로그 E2E, `llm-settings.spec.ts`의 로컬 `expectDialog`를 공유 헬퍼로 교체.
- 해소됨(이 배치): 관리자 변경 라우트 요청 제한, 설정 변경 감사 이력, 연결 테스트 요청 제한, 수동 롤백 SQL 미검증, 재추가 시 전체 백필 반복, 피드 폼 `autoComplete="off"`, `APP_ENCRYPTION_KEY` 없음 UI 자동 E2E 부재.

### 관심 회사 전환에서 이월

- (해소됨, 2026-12-03 하드닝 배치) 관리자 변경 라우트 요청 제한 없음 → ADR-035, 재추가 시 전체 백필 반복 → ADR-036(재추가마다 새 작업이 큐잉되는 점 자체는 그대로, 창만 줄어든다), 설정 변경 감사 이력 없음 → ADR-034, 수동 롤백 SQL 미검증 → 통합 테스트로 검증.
- 수용: `alert.role_at_detection` 원본 값은 삭제되어 복구할 수 없다.

### M3에서 이월 (수용된 LOW 항목)

- 감사 로그 `llm.active_provider_changed`의 `from` 값 경쟁(관리자 1명이라 수용).
- (해소됨, 2026-12-03) 연결 테스트 요청 제한 → ADR-035.
- AES-GCM과 `keyId` HMAC이 같은 `APP_ENCRYPTION_KEY`를 쓴다(이후 HKDF로 분리).
- side 레인 claim의 `maxLease` 10분 창(`llm.models_refresh` 리스 10분).
- 문자열 연결로 만든 동적 import 경로는 ESLint가 잡지 못한다(`core/llm`은 런타임 가드가 보완).
- 웹에 의도적으로 복호화 코드를 넣으면 공유 키 때문에 항상 복호화할 수 있다(ADR-032, 공개 배포 전 X25519 + 프로세스별 env/DB 역할 재검토).
- `tests/e2e/support/ui.ts`의 `expectResultDialog` 포커스 안정화 경쟁 헬퍼 공유 부분.
- S5 LLM 스파이크(LS13) 미실행.
- (해소됨, 2026-12-03) `APP_ENCRYPTION_KEY`가 없을 때의 UI 자동 E2E → `no-encryption-key` 프로젝트(포트 3101).

### M2에서 이월 (M3 이후 또는 필요 시)

- 시장 배치 커서는 halt(800/020) 및 5회 연속 실패 중단 시에도 전진한다(해당 회사는 다음 사이클에 재시도).
- `market_sync` 상태는 Phase A 완료 직후와 양보(yield) 체크포인트에서도 저장하도록 개선.
- (해소됨, 2026-12-03) 피드 폼 `autoComplete="off"`.
- 미해소 상장사 조회용 부분 인덱스(`corp`).
- `jobs`가 커지면 `(dedupe_key, id)` 종료 상태 부분 인덱스(M5 무렵).
- 피드 건수 LATERAL 쿼리의 대량 데이터 `EXPLAIN` 확인.
- 공개 페이지(피드 등) 요청 제한 없음 — 외부 노출 전 추가(관리자 변경 요청 제한은 ADR-035로 추가됨).
- axe E2E(`@axe-core/playwright`): M6.
- (해소됨, M4) Slack 전송 이음새 `onAlertCreated`는 M4에서 연결되었다. 요약 enqueue는 M5.

### 이후 마일스톤

- M5: 요약 재생성 시 `citation`을 명시적으로 삭제(FK 없음). `llm_call`은 제공자 호출 전 `pending` 삽입, 응답 도착 시 `succeeded`(검증 실패여도), 전송 오류 시 `failed`(ADR-020). 문서 수집기 ZIP 크기 제한과 `rcept_no` 검증.
- M6: axe E2E, 상태 페이지 상세(AC16 상태 페이지 표시).
- `last_error`는 텍스트로만 렌더링.
- 공개 노출 전: 로그인 엔드포인트에 IP 허용 목록 또는 MFA(ADR-023).
- (해결됨, M2) 백필 핸들러, `corp_cls` 업서트, 빈 `stock_code` NULL 정규화, `clearExpiredDartHalt` 스케줄러 연결, 콤보박스 마우스 클릭 E2E, 러너 `loop_error`/워커 SIGTERM 테스트, 피드 LEFT JOIN과 반개구간 쿼리.

## 블로커

- 없음. (S5 실행은 가능. M5 LLM 요약 전 G16 확인 권장.)

## 알려진 이슈

- G10(이용약관) 확인 결과: 공개 표시/재배포/상업적 이용/저장을 금지하는 조항과 출처 표기 의무는 없다. 다만 FAQ "공시정보를 상업적으로 사용해도 되나요?" 본문을 읽을 수 없었으므로 **상업적 사용 전 사용자가 직접 확인**해야 한다. UI는 "출처: 금융감독원 DART"를 표시한다. 상세는 [스파이크 결과](research/2026-12-02-opendart-spikes.md).
- G3(쿼터 초기화 시각, 기본 00:00 KST 설정 가능), G6(색인 지연 분포) 미검증. 일일 한도는 020 메시지 문구상 "일반적으로 20,000건"이며 앱 소프트 상한은 10,000건.
- 시장 배치에서 해소 불가능한 상장사는 `corp_cls`가 NULL로 남을 수 있다("시장 미확인" 표시). 배치는 커서 소진 시 성공으로 종료한다(ADR-025).
- 피드 `former=1`은 종료된 관심 회사를 포함한다(ADR-030 의미 유지, 역할 필터는 ADR-033으로 삭제).
- 브라우저 QA 한계: Chrome 창 500px 미만 불가(375px은 에뮬레이션, 관심 회사 전환 QA에서도 동일하며 E2E가 375를 검증), CSP로 axe 주입 불가(수동 감사 수행, axe E2E는 M6).
- `TRUSTED_PROXY_HOPS=0`(기본)에서는 전역 15분 100회 실패 상한 소진으로 관리자 잠금이 가능하다. 해제: `pnpm auth:clear-throttle`. 공개 노출 전 IP 허용 목록 또는 MFA 필요(ADR-023).
- 사용자 상시 규칙: 보안 리뷰(security-reviewer)는 매 사이클 실행한다.
- 과거 prettier가 `docs/`를 재포맷한 적이 있어 `docs/`를 `.prettierignore`에 추가했다.

## 최근 검증 결과

| 날짜       | 명령                                                 | 결과                                                                                 |
| ---------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 2026-12-05 | M4: `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 단위 989, 통합 1336(스킵 0), E2E 380(데스크톱/모바일/`no-encryption-key`, 실패 0) 통과 |
| 2026-12-05 | M4: `typecheck`, `lint`, `format:check`, `build`, `build:worker`, `db:generate` | 통과, `db:generate` 변경 없음 |
| 2026-12-05 | M4: 브라우저 QA | 1회전 `FAIL`(LOW D1) → 수정 후 재QA 첫 시도 `BLOCKED`(로그인 자격증명 읽기 거부) → 재실행 `PASS` |
| 2026-12-05 | M4: 리뷰 | code `No blocking findings`, security `No security blockers`(발견 없음), db `No DB blockers`(LOW 2건 이월). 수정 사이클 1회, debugger 없음 |
| 2026-12-03 | 하드닝 배치: `pnpm test`, `pnpm test:integration` | 단위 827, 통합 1141(스킵 0) 통과 |
| 2026-12-03 | 하드닝 배치: `pnpm test:e2e` | 4회 중 3회 262/262 통과, 첫 회 1건 실패(LS1, 재현 불가) |
| 2026-12-03 | 하드닝 배치: `typecheck`, `lint`, `format:check`, `build`, `build:worker`, `db:generate` | 통과, `db:generate` 변경 없음 |
| 2026-12-03 | 하드닝 배치: 브라우저 QA | `PASS`(첫 시도 `BLOCKED` 후 재실행, 관찰 O1) |
| 2026-12-03 | 하드닝 배치: 리뷰 | code `No blocking findings`, security `No security blockers`, db `No DB blockers`(LOW 문서 지적은 이번 갱신에서 반영) |
| 2026-12-03 | 관심 회사 전환: 단위 747, 통합 1053, E2E 252 | 통과 |
| 2026-12-03 | 관심 회사 전환: `typecheck`, `lint`, `format:check`, `build`, `build:worker` | 통과 |
| 2026-12-03 | 관심 회사 전환: `pnpm db:generate` | 변경 없음 |
| 2026-12-03 | 관심 회사 전환: 브라우저 QA | `PASS`(D1 포커스 수정, 토글 눌림 스타일 재QA 포함. 375px 실제 너비 불가, E2E가 검증) |
| 2026-12-03 | 관심 회사 전환: 리뷰 | code `No blocking findings` 2회, security `No security blockers` 2회, db `No DB blockers`(LOW 문서 지적은 이번 문서 갱신에서 반영) |
| 2026-12-02 | M3: 단위 744, 통합 1011, E2E 222 | 통과 (M3 최종 수정 라운드 기준, 메인 세션 보고) |
| 2026-12-02 | M3: 브라우저 QA | `PASS` 3회전(실제 워커 + 로컬 Ollama 연결 테스트, SIGTERM 중단 포함) |
| 2026-12-02 | M3: 리뷰 | code `No blocking findings` 3회, security `No security blockers` 4회(마지막은 `src/worker` 동적 import 차단 확인), db `No DB blockers` 3회 |
| 2026-12-02 | `pnpm typecheck`, `lint`, `format:check`             | 통과 (M2)                                                                            |
| 2026-12-02 | `pnpm test`                                          | 단위 489 통과 (M2)                                                                   |
| 2026-12-02 | `pnpm test:integration`                              | 737 통과, 2회 실행 (M2)                                                              |
| 2026-12-02 | `pnpm test:e2e`                                      | 142 통과, 2회 실행 (데스크톱 1280 + 모바일 375) (M2)                                 |
| 2026-12-02 | `pnpm build` (`next build`)                          | 통과 (M2)                                                                            |
| 2026-12-02 | 브라우저 QA                                          | `PASS` 2회(Chrome, 375px은 에뮬레이션, axe는 CSP로 불가하여 수동 감사) (M2)          |
| 2026-12-02 | 리뷰 2회전                                           | code `No blocking findings`, security `No security blockers`, db `No DB blockers` (두 회전 모두) (M2) |
| 2026-12-02 | M1: 단위 306, 통합 524, E2E 38, QA `PASS` 2회, 리뷰 2회전 통과 | M1 시점 기록                                                                |
| 2026-12-02 | `pnpm audit`, `db:migrate*`, `build:worker` (M0)     | 통과 (M0 시점 기록)                                                                  |
| 2026-12-02 | `pnpm spike:*` (S1–S3)                               | 실행 완료, 총 143회 호출. S5 미실행(이제 실행 가능)                                   |

## 미해결 질문

- G8, G9, G12, G13, G15는 정의만 있고 미해결이다(`PROJECT_CONTEXT.md` 참고).
- G10 FAQ(상업적 사용) 본문 확인은 사용자 몫이다.
