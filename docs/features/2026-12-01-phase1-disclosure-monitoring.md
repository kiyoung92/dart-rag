# Phase 1 공시 모니터링 및 알림

최종 수정: 2026-12-10

## 개요

상태: 완료 (Phase 1 M0–M6 모두 완료, M6 구현·검증·리뷰 완료 2026-12-10, 이슈 #47. 이하는 마일스톤별 이력: M0, M1, M2 완료. M3 구현·검증 완료, `8cd77c5`. 관심 회사 전환 구현·검증 완료 2026-12-03, `e80468a`. 하드닝 배치 `38bdae0`. M4 구현·검증·리뷰 완료 2026-12-05, `2b83b9b`. M5 구현·검증·리뷰 완료 2026-12-10, GitHub PR #41(develop squash `b694f6d`), #42(main 병합 `993444e`), 이슈 #43)

OpenDART 공시를 관심 회사 최대 11곳에 대해(2026-12-03 이전: 우리 회사 1곳 + 경쟁사 최대 10곳, 대체됨, [ADR-033](../DECISIONS.md)) 주기적으로 폴링해 분류하고, 알림 카테고리 공시는 앱 내 알림과 (선택) Slack으로 알리며, 출처 인용이 검증된 LLM 요약을 비동기로 제공한다. 사용자는 상장사 회사 집합을 추적하려는 누구나다(이전: 한국 상장사 IR 팀 페르소나, 대체됨, ADR-033). 사용자 승인일: 2026-12-01.

주의: 이 문서의 M0~M3 기록은 당시 모델(`our`/`peer`)로 작성된 이력이며 보존한다. 현재 모델은 아래 "관심 회사 전환" 절과 [ADR-033](../DECISIONS.md)이 우선한다.

관련 문서: [아키텍처](../ARCHITECTURE.md), [데이터 모델](../DATA_MODEL.md), [API 명세](../API.md), [테스트 전략](../TESTING.md), [의사결정 기록](../DECISIONS.md)

## 요구사항

### 범위

- 회사 검색(이름/종목코드) 및 워크스페이스 구성(우리 회사 1 + 경쟁사 ≤10)
- 회사 추가 시 90일 백필(알림 없음)
- 평일 07:00–20:00 KST 10분 간격, 그 외 60분 간격 폴링
- 보고서명 규칙 분류, 정정 공시 배지와 추정 원본 링크
- 알림 카테고리 공시 → 앱 내 알림 + 선택적 Slack Incoming Webhook
- 공시 원문 수집/추출, LLM 요약(인용 검증) 및 원문 뷰어 하이라이트
- 상태 페이지, 배너, 호출 원장, 소프트 상한
- UI는 한국어, README는 영어
- 인증: 단일 워크스페이스 공개 열람 + 환경 변수 자격 증명 단일 관리자
- 데모 시드(수정 가능): 우리 회사 엘앤에프, 경쟁사 에코프로비엠, 포스코퓨처엠, 코스모신소재, 에코프로, LG화학

### 비범위

- 스타트업 데이터(국민연금 고용, 투자 라운드, 특허)
- 사업보고서 Q&A(Phase 2), 재무 비교(Phase 3), 지분 추적(Phase 4)
- DS005 구조화 데이터 사용(Phase 3/4로 연기)
- 다중 사용자/다중 워크스페이스

### 사용자 시나리오

| ID  | 시나리오                                                               |
| --- | ---------------------------------------------------------------------- |
| S1  | 회사명 또는 종목코드로 회사 검색                                       |
| S2  | 경쟁사 추가 → 90일 백필, 알림 없음 (대체됨 2026-12-03: 관심 회사 추가)  |
| S3  | 11번째 경쟁사, 중복, 우리 회사를 경쟁사로 추가하는 시도 거절 (대체됨 2026-12-03: 12번째 관심 회사, 중복 거절) |
| S4  | 제거된 경쟁사는 폴링/표시되지 않으며 재추가 시 재알림 없음 (2026-12-03: 제외된 관심 회사) |
| S5  | 알림 카테고리의 새 공시 → 폴링 간격 + 5분 이내 알림 1건, 요약은 비동기 |
| S6  | 우리 회사에 대한 5% 보고 → 보고자(filer) 포함 알림 (대체됨 2026-12-03: 대량보유 알림이 켜진 관심 회사의 5% 보고) |
| S7  | `rcept_no` 기준 중복 제거                                              |
| S8  | 정정 공시 배지 및 원본 링크                                            |
| S9  | 빈 상태: "최근 N일간 공시 없음" (013은 성공)                           |
| S10 | 020 수신 시 초기화까지 모든 호출 중단, 배너 표시                       |
| S11 | 800 점검 시 재시도 후 복구                                             |
| S12 | 키 오류 010/011/012/901 → 중단, 관리자 설정 오류, 키는 절대 노출 안 함 |
| S13 | 네트워크/5xx/900 → 회사별 ≤3회 재시도, 회사 간 격리                    |
| S14 | 문서 014/추출 실패 → "원문 없음"                                       |
| S15 | 잘못된 인용 → "요약 검증 실패 — 원문 확인"                             |
| S16 | LLM 일일 상한 도달 → "요약 한도 초과"                                  |
| S17 | 방문자는 읽기 전용이며 외부 호출을 유발하지 않음                       |
| S18 | 모바일 375px                                                           |
| S19 | 우리 회사 교체 (대체됨 2026-12-03: 관심 회사별 대량보유 알림 켜기/끄기) |
| S20 | 마크업 문자열은 텍스트로 렌더링                                        |

### 인수 기준 (AC1–AC33)

| ID   | 인수 기준                                                                                                                                                                                                                                        | 시나리오   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| AC1  | 회사명 부분 문자열 또는 정확한 6자 영숫자 `stock_code`(`/^[0-9A-Z]{6}$/`, 예: `0001A0`)로 검색하면 corp_name, stock_code, 시장(`corp_cls`), `corp_code`를 반환한다. 상장사가 먼저 정렬되고, 전체 마스터 기준 서버 p95 < 500ms                                                          | S1         |
| AC2  | 마스터 동기화를 연속 2회 실행해도 행 수와 내용이 동일(멱등). 픽스처에서 corp_name이 바뀌면 기존 행을 갱신하며 중복 행을 만들지 않음                                                                                                              | S1         |
| AC3  | 서버에서 구성 규칙 강제: 우리 회사 정확히 1, 경쟁사 0–10, 중복 금지, 우리 회사 ≠ 경쟁사. 위반마다 구체적인 오류 메시지를 UI에 표시하고 저장된 구성은 변경되지 않음 **대체됨 (2026-12-03, 아래 "관심 회사 전환" 절의 AC3')** | S3         |
| AC4  | 회사 추가 시 설정된 기간(기본 90일)을 백필한다. 백필 레코드는 `is_backfill=true`, "과거" 라벨 표시, 알림 0건                                                                                                                                     | S2         |
| AC5  | 경쟁사 제거 후 호출 로그에 해당 `corp_code`의 `list.json` 호출이 없음. 해당 레코드는 기본 피드에서 제외되고 "이전 경쟁사 포함" 필터로 볼 수 있음. 재추가 시 이미 저장된 `rcept_no`에 대한 알림 0건 **대체됨 (2026-12-03, AC5')** | S4         |
| AC6  | 폴링마다 감시 대상 `corp_code`별로 `list.json`을 `bgn_de` = 오늘(KST) − 조회 기간(기본 7일), `end_de` = 오늘(KST), `page_count=100`으로 호출하고 `total_page`까지 모든 페이지를 가져옴. 3페이지 모의 응답의 모든 항목이 적재됨                   | S5, S11    |
| AC7  | 같은 `list.json` 픽스처를 N회 재생해도 `rcept_no`당 공시 행은 정확히 1개, 알림은 최대 1건(DB 유니크 제약)                                                                                                                                        | S7         |
| AC8  | 모의 시계 기준, 폴링 응답에 처음 나타난 알림 카테고리 항목은 알림을 정확히 1건 생성하며 `first_seen_at` − 항목 출현 시각 ≤ 폴링 간격 + 5분                                                                                                       | S5         |
| AC9  | 알림 화면에 corp_name, 역할(자사/경쟁사), 카테고리 라벨, `report_nm`, `rcept_dt`(KST), 해당 시 정정 배지, 해당 `rcept_no`의 DART 원문을 여는 링크를 표시 **대체됨 (2026-12-03, AC9')** | S5, S6, S8 |
| AC10 | 정정 접두어 변형을 포함한 실제 `report_nm` ≥ 40개 표가 기대 카테고리와 100% 일치. 매칭되지 않는 이름은 "기타"이며 "기타"는 알림을 만들지 않음                                                                                                    | S5, S8     |
| AC11 | `corp_code`가 우리 회사인 대량보유 보고서 → 카테고리 "5% 대량보유", 알림 생성, `flr_nm` 표시. 경쟁사의 같은 보고서 유형은 피드에만 표시되고 알림 없음 **대체됨 (2026-12-03, AC11')** | S6         |
| AC12 | 인식된 대괄호 접두어가 있는 `report_nm`은 `is_amendment=true`와 "정정" 배지를 표시. 같은 `corp_code`와 같은 기본 보고서명의 이전 레코드가 있으면 그 레코드로 연결("정정 대상"/"추정 원본" 링크). 없으면 링크 필드는 비어 있고 알림은 그대로 생성 | S8         |
| AC13 | 013 응답은 해당 회사를 정상 상태로 표시하고 `last_success_at`을 갱신. 빈 피드에는 "최근 N일간 공시 없음"과 그 시각을 표시                                                                                                                        | S9         |
| AC14 | 020 응답 이후 설정된 초기화 시각까지 호출 로그에 OpenDART 호출(모든 엔드포인트)이 0건. 배너에 한도 메시지와 마지막 성공 시각을 표시. 모의 시계 테스트에서 초기화 후 폴링 재개                                                                    | S10        |
| AC15 | 800 응답 동안 상태에 "DART 점검 중" 표시. 모의 복구 후 장애 구간 내 `rcept_dt` 항목이 각각 정확히 한 번 적재 및 알림됨                                                                                                                           | S11        |
| AC16 | 010/011/012/901이면 폴링이 중단(관리자 초기화/재배포 전까지 호출 0건). 관리자 상태 페이지에 코드와 OpenDART 메시지를 표시. 응답과 로그 어디에도 키가 없음                                                                                        | S12        |
| AC17 | 네트워크 오류/HTTP 5xx/코드 900이면 실패한 회사는 증가하는 지연으로 ≤ 3회 재시도. 같은 폴링의 다른 회사는 정상 완료. 회사별 상태에 오류 표시                                                                                                     | S13        |
| AC18 | 모든 OpenDART 외부 호출을 원장(엔드포인트, 상태, KST 날짜)에 기록. 상태 페이지에 오늘 호출 수 표시. 호출 수가 소프트 상한(기본 10,000/일)에 도달하면 백필과 문서 수집 작업은 일시 중지하고 정기 폴링은 계속                                      | S10        |
| AC19 | 요약 생성은 비동기: LLM 완료 전에 "요약 생성 중"과 함께 알림이 보이며, 알림 생성은 LLM을 기다리지 않음(영원히 반환하지 않는 LLM 모의로 검증)                                                                                                     | S5         |
| AC20 | 표시되는 요약의 불릿마다 인용 ≥ 1개. 모든 인용문은 공백 정규화 후 해당 `rcept_no`의 저장된 원문 텍스트의 정확한 부분 문자열. 조작된 인용 픽스처는 거부되어 "요약 검증 실패 — 원문 확인"으로 표시                                                 | S15        |
| AC21 | 인용을 클릭하면 앱 내 원문 뷰가 열려 인용 구절로 스크롤하고 강조 표시하며 DART 원문 링크를 제공                                                                                                                                                  | S5         |
| AC22 | `rcept_no`당 성공한 LLM 호출 최대 1회(반복 폴링 전반의 LLM 모의 호출 수로 검증). 일일 LLM 상한(설정 가능)에 도달하면 상태는 "요약 한도 초과"(승인된 결정: 다음 날 자동 재큐 없음)                                                                | S16        |
| AC23 | 모든 요약에 "AI 생성 요약 — 원문을 확인하세요" 라벨 표시                                                                                                                                                                                         | S5         |
| AC24 | `document.xml` 014 또는 추출 실패 → 요약 상태 "원문 없음". 접수 후 24시간 미만 공시의 014는 10분/30분/2시간/6시간/24시간 백오프로 재시도한 뒤 최종 "원문 없음"(24시간 이상은 즉시 최종, ADR-015). 알림은 유지되고 DART 링크는 동작                                                                                                                                                      | S14        |
| AC25 | 피드는 `rcept_dt` 내림차순, 그다음 `rcept_no` 내림차순 정렬. 회사, 역할, 카테고리, 정정 여부, 기간, 알림만 보기로 필터링 가능. 페이지당 50건. 필터는 URL에 유지 **수정됨 (2026-12-03, AC25')** | S9         |
| AC26 | 헤더에 읽지 않은 알림 수 표시. 알림을 읽음 처리하면 개수가 줄고 새로고침 후에도 유지                                                                                                                                                             | S5         |
| AC27 | 관리자 세션이 없으면 모든 변경 엔드포인트가 401/403. 인증되지 않은 어떤 엔드포인트도 OpenDART 또는 LLM 호출을 일으킬 수 없음(통합 테스트에서 외부 호출 모의가 0회 호출됨을 검증)                                                                 | S17        |
| AC28 | 375px와 1280px 뷰포트에서 피드, 알림 상세, 원문 뷰에 페이지 가로 스크롤이 없음(브라우저 QA)                                                                                                                                                      | S18        |
| AC29 | 모든 상호작용 요소는 키보드로 접근/조작 가능. 카테고리/상태 배지는 색상만이 아닌 텍스트를 포함. 피드, 알림 상세, 설정 페이지의 axe 검사에서 serious/critical 위반 0건                                                                            | S18        |
| AC30 | 실제 키 값으로 빌드된 클라이언트 에셋과 브라우저로 전송된 모든 HTTP 응답을 검색해 일치 0건. 서버 요청 로그에는 `crtfc_key=***`로 표시                                                                                                            | S12        |
| AC31 | `<script>alert(1)</script>`를 포함한 `report_nm` 또는 요약 픽스처가 문자 그대로의 텍스트로 렌더링되고 스크립트가 실행되지 않음(브라우저 QA)                                                                                                      | S20        |
| AC32 | 우리 회사 교체는 다음 폴링부터 적용. 이전 알림은 원래 역할 라벨을 유지. 이후 대량보유 분류는 새 `corp_code`를 사용 **대체됨 (2026-12-03, AC32')** | S19        |
| AC33 | 외부 알림 채널(Slack)이 설정된 경우 각 알림은 최대 한 번 전송되고 상태와 함께 기록됨. 채널 실패 시 ≤ 3회 재시도하며 앱 내 알림에는 영향 없음                                                                                                     | S5         |

AC별 검증 방법(테스트 파일 매핑)은 [테스트 전략](../TESTING.md) 참고.

### 승인된 결정 (6건, 모두 권장안 채택)

| 결정               | 내용                                                                                                                            | 근거    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------- |
| 작업 큐            | 자체 Postgres `jobs` 테이블 (pg-boss 미사용)                                                                                    | ADR-006 |
| Python 경계        | TS 워커가 모든 OpenDART 호출 전담, Python은 정규화만                                                                            | ADR-007 |
| 신규 운영 의존성   | `next`, `react`, `react-dom`, `drizzle-orm`, `pg`, `zod`, `fflate`, `htmlparser2`, `@anthropic-ai/sdk`, `openai`, `server-only` | ADR-008 |
| LLM 요약           | 단일 시도, 실패 시 `failed`, `cap_exceeded` 자동 재큐 안 함                                                                     | ADR-009 |
| 종속회사 변형 공시 | 같은 카테고리로 알림 + "종속회사" 배지                                                                                          | ADR-010 |
| 우리 회사 교체     | 대상이 현재 경쟁사이면 409 `is_current_peer` (대체됨, 2026-12-03, [ADR-033](../DECISIONS.md))                                    | ADR-010 |

추가: 모든 Phase 1 테이블을 M1에서 생성(ADR-010).

## 구현 계획

요약: 단일 패키지, 웹/워커 2프로세스, 외부 호출은 워커 전담. 상세 설계는 [아키텍처](../ARCHITECTURE.md), [데이터 모델](../DATA_MODEL.md), [API 명세](../API.md)에 있다.

플래그:

- `보안 리뷰`: 필요 (관리자 인증/세션, 비밀 키, 외부 입력(공시 텍스트/ZIP/LLM 출력), CSP, 신규 의존성)
- `DB 리뷰`: 필요 (신규 스키마, 비즈니스 규칙용 부분 유니크 제약, SKIP LOCKED 큐, advisory lock, 대량 upsert, trigram 인덱스)
- `QA`: 필요 (신규 한국어 UI 전체, 반응형/접근성 요구)

### 소유권

| 영역                                                                                                                                                                                                                                                          | 소유자             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `package.json`, 설정 파일, `docker-compose.yml`, `.env.example`, `README.md`, `scripts/**`, `drizzle/**`, `src/db/**`, `src/core/**`, `src/worker/**`, `src/server/**`, `src/lib/**`, `src/app/api/**`, `src/proxy.ts`, `next.config.ts`, `eslint.config.mjs` | backend-developer  |
| `postcss.config.mjs`, `src/app/globals.css`, `src/app/**`(api 제외), `src/components/**`                                                                                                                                                                      | frontend-developer |
| `vitest.config.ts`, `playwright.config.ts`, `tests/**`                                                                                                                                                                                                        | test-engineer      |

### 마일스톤

대체됨 (2026-12-02, [ADR-026](../DECISIONS.md)): 아래 표의 M3~M5 번호는 재배정되었다. 현재 번호: M2 수집+피드+시장 배치, M3 LLM 설정 UI(신규), M4 알림+Slack(구 M3), M5 문서+요약(구 M4), M6 상태/하드닝/접근성(구 M5). 아래 표는 원 계획을 보존한다.

| 마일스톤 | 백엔드                                                                                                                         | 프론트엔드                                           | 테스트 (AC)                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- | -------------------------------------------- |
| M0       | 스캐폴드, 의존성, compose, env 스키마, 로거/마스킹, Drizzle 설정, `jobs` 큐/러너 골격, 워커 진입점(SIGTERM), 스파이크 스크립트 | —                                                    | 테스트 인프라, 큐 테스트                     |
| M1       | 전체 Phase 1 스키마, `opendart` 코어, 마스터 동기화/검색, 워크스페이스, 인증, `contracts.ts`(먼저 전달), 관련 API              | 레이아웃, 로그인, 설정 페이지(읽기 전용 방문자 뷰)   | AC1, AC2, AC3, AC27(API), AC30(마스킹), AC32 |
| M2       | 분류/정정, 스케줄/폴링/백필/영속화, 스케줄러 tick, `queries/feed`, `feed-query.ts`                                             | 피드 페이지, URL 필터, 페이지네이션, 배지            | AC4–AC8, AC10–AC18, AC25                     |
| M3       | 알림 자격/서비스, Slack, 읽음 라우트, `queries/alerts`, 읽지 않음 개수                                                         | 알림함, 읽음 버튼(관리자), 배지 폴링 60초, 공시 상세 | AC7, AC9, AC11, AC12, AC26, AC33 + QA        |
| M4       | 문서 수집/압축 해제/디코딩/추출, 제공자 어댑터, 프롬프트/스키마/검증기/서비스, `queries/filing`, `queries/source`              | SummaryPanel, CitationLink, SourceViewer(하이라이트) | AC19–AC24, AC31 + QA                         |
| M5       | 상태 쿼리/배너, run-now/clear-halt 라우트, README 마무리                                                                       | 상태 페이지, 배너, 375px/키보드 감사                 | 전체 E2E, AC27–AC31 + QA, 코드/보안/DB 리뷰  |

각 마일스톤은 하나의 워크플로 사이클(구현 → 테스트 → UI 변경 시 QA → 리뷰 → 커밋)로 수행한다.

### M0 스파이크 (G1–G16 검증)

실행 결과(S1–S3, 2026-12-02): [OpenDART 스파이크 결과](../research/2026-12-02-opendart-spikes.md). S5는 미실행.

- S1 (G1): corpCode ZIP 엔트리명/인코딩/요소명/행 수, 데모 시드 이름 해석(예: `LG화학` 정확 일치), `show_trgm('엘앤에프')` 결과
- S2 (G4, G5, G6, G14): 6개 데모 회사 365일 list.json의 `report_nm`/접두어/`rm` 목록, 제3자 5% 보고서의 발행사 `corp_code` 조회 여부(corp_code 없는 `pblntf_ty=D`와 비교), 1페이지 2회 조회 정렬 안정성, `pblntf_ty=B` 3개월 창 12개월 수집으로 알림 카테고리 이름 ≥40개 확보
- S3 (G2): 약 10개 rcept_no의 document.xml(주요사항, 5% 보고, 정정, 사업보고서) ZIP 엔트리/인코딩/태그 목록/크기/신규 공시 동작(014?)/오류 응답 형식
- S5 (G16): 샘플별 문자/토큰 수, Claude 요청 형태(`effort` + `format` + fallbacks 베타 + 스트리밍) 및 `stop_reason` 확인
- 수동: G3(쿼터 초기화), G10(이용약관), G11(뷰어 URL)
- 게이트: 스파이크 결과를 `docs/`에 기록하고 분류 규칙, 추출기 태그 세트, 쿼터 초기화 시각, G5 폴백을 조정한 뒤 M2/M4 진행. 사용자가 `OPENDART_API_KEY`를 `.env`에 넣어야 S1–S3 실행 가능.

### 위험 및 완화

| 위험                                   | 완화                                                                                                                                          |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| G2 문서 마크업/인코딩 미상             | S3 선행, 버전 관리되는 관대한 추출기, 실패 시 "원문 없음" (알림은 영향 없음)                                                                  |
| G5 제3자 5% 보고서 미노출              | 해결됨(2026-12-02, ADR-018): 발행사 `corp_code`로 조회됨, 폴백 불필요. 대체됨: corp_code 없는 `pblntf_ty=D` 추가 폴링                                                                                                  |
| G3 초기화 시각 불명                    | `DART_QUOTA_RESET_HOUR_KST` 설정 + 5분 여유, 재발 시 재중단. 예상 호출량 약 11개 회사 × 평일 약 89 슬롯 ≈ 1,000건/일, 소프트 상한 10,000 이내 |
| G6 색인 지연                           | 문서 014 지연 재시도, `rcept_dt` vs `first_seen_at` 로깅                                                                                      |
| G14 정렬 불안정                        | 겹치는 조회 기간, 멱등 upsert, `total_count` 변동 시 재조회                                                                                   |
| G16 대형 공시                          | `LLM_MAX_INPUT_CHARS` 절단과 `truncated` 플래그, 일일 상한, 알림 카테고리만 요약, Ollama `num_ctx` 명시                                       |
| pg_trgm 한글                           | S1에서 `show_trgm` 확인, DB는 `C.UTF-8` 초기화, 폴백 `ILIKE` 순차 스캔                                                                        |
| Anthropic 베타/구조화 출력 조합 미검증 | S5 확인, `format`/fallbacks는 env로 토글, zod 검증은 항상 수행, `model_used` 기록                                                             |
| Slack 비멱등                           | 최대 1회 상태 기계, 모호한 실패는 `unknown`으로 두고 재전송하지 않음(의도된 트레이드오프)                                                     |
| 백필 의존 폴링                         | 백필 완료 전 폴링 제외, 상태 페이지에 "백필 대기" 표시                                                                                        |
| 공휴일                                 | 평일로 간주(호출만 증가, 정확성 영향 없음)                                                                                                    |
| G10 이용약관                           | 사용자 확인. UI에 "출처: 금융감독원 전자공시시스템(DART)" 표기, 폴백으로 원문 뷰어 관리자 전용 토글                                           |
| ZIP bytea 저장                         | Phase 1 규모에서는 허용. Phase 2에서 blob 저장소 추상화 필요 가능, `zip_sha256` 유지                                                          |
| 픽스처 출처(AC10)                      | ≥40개 실제 `report_nm`의 라벨은 분류기 출력이 아니라 사람이 확인해야 함                                                                       |

## 구현 내역

### M0 (완료, 2026-12-02)

- 스캐폴드: `package.json`(승인된 운영/개발 의존성), 설정 파일, `docker-compose.yml`(Postgres `127.0.0.1:54339`, `DART_DB_PORT`), env 스키마, 마스킹 로거, `src/core/shared/scrypt-format.ts`, Drizzle 설정.
- 마이그레이션: `drizzle/0000_extensions.sql`(pg_trgm), `drizzle/0001_jobs_queue.sql`(`jobs` 테이블, 부분 claim 인덱스 `jobs_claim_idx`, dedupe 부분 유니크 `jobs_dedupe_key_active_uq`, lease 인덱스). 전체 Phase 1 스키마는 M1의 `0002`.
- 작업 큐/러너/워커 골격: per-claim 펜싱(`attempts`), reaper 유예 30초, 보존 삭제(성공 14일, 실패/dead 60일, tick당 1000건). 상세는 [아키텍처](../ARCHITECTURE.md).
- 스파이크 스크립트: `scripts/spikes/*`(`spike:corpcode`, `spike:list`, `spike:document`, `spike:llm`). 아직 실행되지 않았다(`OPENDART_API_KEY` 필요).
- 테스트 인프라와 테스트: [테스트 전략](../TESTING.md) 참고.
- 보안: 관리자 해시 형식 `scrypt:N:r:p:salt:hash`, esbuild override(GHSA-67mh-4wv8-2f99), 로거 `isSensitiveKey`.
- API/데이터 변경: 공개 API 없음. 데이터는 `jobs` 테이블만 추가.
- `docs/`는 `.prettierignore`에 등록(과거 prettier가 문서를 재포맷함).

### M1 (완료, 2026-12-02, `d39520a`)

- 스키마: `drizzle/0002_phase1_schema.sql`(20개 테이블, 체크/부분 유니크/trigram 인덱스). 리뷰 수정 때문에 미커밋 상태에서 제자리 재생성했고 0000/0001은 변경 없음. 계획 대비 편차는 [ADR-019](../DECISIONS.md), [ADR-020](../DECISIONS.md).
- `src/server/contracts.ts`: Phase 1 전체 DTO와 `ApiErrorCode`(`conflict` 포함), `DartHaltDTO.dartMessage`.
- OpenDART 클라이언트 코어(`src/core/opendart/*`): guard, ledger, halt(020: 다음 KST 리셋 시각 + 5분, 800: 10분, [ADR-022](../DECISIONS.md)), retry, 마스킹. 웹에서는 import 금지(ESLint 규칙).
- 회사 마스터(`src/core/master/*`): corpCode 파싱, `master.sync` 작업 핸들러, 검색(trigram + 종목코드 정확 일치).
- 워크스페이스(`src/core/workspace/*`): advisory lock 하의 규칙, 이력, 우리 회사 교체, 데모 시드. `backfill.company` 작업은 enqueue만 하고 **핸들러를 등록하지 않았다**(작업은 M2까지 `queued`).
- 인증(`src/server/auth/*`, `src/server/http.ts`): scrypt(동시 2건 상한, 503 `server_busy`), HMAC 세션 해시([ADR-021](../DECISIONS.md)), `X-Requested-With: fetch` + Origin/Sec-Fetch-Site CSRF([ADR-024](../DECISIONS.md)), 로그인 throttle(`TRUSTED_PROXY_HOPS`, [ADR-023](../DECISIONS.md)), `pnpm auth:clear-throttle [--all]`.
- 부팅 시 웹 env 검증(`src/instrumentation.ts`, `process.exit(1)`), `src/proxy.ts`(nonce CSP, https일 때 HSTS), `pnpm start`는 `127.0.0.1` 바인딩.
- 워커 tick: 만료 세션과 24시간 지난 로그인 시도 삭제(기존 jobs 보존 삭제와 함께).
- API 9개: 인증 3 + 회사 검색 + 우리 회사 PUT + 경쟁사 POST/DELETE + 데모 시드 + 마스터 동기화. [API 명세](../API.md) 참고.
- UI: `/login`, `/settings`(검색 콤보박스, 워크스페이스 편집, 이력, 데모 시드, 마스터 동기화), 플레이스홀더 `/`(알림함), `/feed`, `/status`. Tailwind v4.
- ESLint: `src/app/api`, `src/server`, `src/proxy.ts`가 `@/core/opendart`, `@/worker`를 import하지 못하게 금지.
- env: `TRUSTED_PROXY_HOPS` 추가, `DOCUMENT_NOT_FOUND_RETRY_MIN` 기본값 `10,30,120,360,1440`(ADR-015).
- 테스트: [테스트 전략](../TESTING.md)의 M1 표 참고.

M1 이월(M2 이후로 넘긴) 항목은 [프로젝트 현황](../PROJECT_STATUS.md)의 `M2 이월 항목`에 있다.

### M2 (완료·검증, 2026-12-02, bb10205)

사용자 결정(2026-12-02): (1) 모든 상장사의 시장(`corp_cls`)을 일괄 갱신으로 채움([ADR-025](../DECISIONS.md)), (2) 마일스톤 재번호와 M3 LLM 설정 UI([ADR-026](../DECISIONS.md), [ADR-027](../DECISIONS.md)), Phase 3 방식([ADR-028](../DECISIONS.md)), (3) 작업 결과는 모달 ResultDialog([ADR-029](../DECISIONS.md)), (4) 피드 `role=peer&former=1`은 이전 경쟁사 포함([ADR-030](../DECISIONS.md)). 자기주식 알림은 결정 공시만([ADR-031](../DECISIONS.md)). 마이그레이션 없음(0000–0002 유지).

- 분류 `src/core/classify/*`: `CLASSIFIER_VERSION` 1, CB/BW/EB 권 번호 선택적(`전환사채권발행결정` 등), `treasury_stock`은 결정 공시만, 대괄호 접두 제거 후 패딩 분리 정규화, 정정 원본 연결.
- 수집 `src/core/ingestion/*`(`poll`, `backfill`, `persist`, `schedule`, `fetch-list`, `ingest-company`, `run-state`, `errors`): 폴링, 90일 백필(알림 없음, `paused_cap` 재개), 항목별 트랜잭션 영속화, 알림 행만 생성(Slack/요약 이음새 `onAlertCreated` 미사용), `corp.corp_cls` 업서트, 빈 `stock_code` NULL.
- 스케줄러 `src/worker/scheduler.ts`, `handlers.ts`: `clearExpiredDartHalt` 연결, `master.sync` 자동, 시장 구분 enqueue, 멈춘 백필 재개 백오프(15분/1시간/6시간/24시간).
- 시장 배치 `src/core/master/{market-sync,market-state,corp-cls}.ts`, `src/lib/market-sync-errors.ts`, 라우트 `src/app/api/admin/master/market-sync/route.ts`. 신규 env `MARKET_SYNC_INTERVAL_DAYS`(7), `MARKET_SYNC_MAX_COMPANY_CALLS`(1000). 원장 purpose `market_sync`. `getStatus`에 `marketLastSyncAt`, `marketUnknownListedCount`, `marketSync`, 회사별 `lastErrorClass` 추가.
- 피드: `src/server/queries/feed.ts`(LEFT JOIN, 반개구간 멤버십, 50건 오프셋), `src/lib/feed-query.ts`, `src/lib/categories.ts`, `/feed` 페이지(URL 필터, 정규 URL 리다이렉트), 컴포넌트 `FeedFilters`, `FeedList`, `FeedCompanyCoverage`, `Pagination`, `MarketSyncInfo`, `ui/ResultDialog`. 설정 화면에 "시장 구분 갱신" 버튼, 상태 페이지에 시장 구분 섹션, 출처 문구 "출처: 금융감독원 DART".
- 테스트: [테스트 전략](../TESTING.md)의 M2 표 참고.

### M3 (완료·검증, 2026-12-02, `8cd77c5`)

LLM 설정 UI([ADR-027](../DECISIONS.md), 최종 설계와 후속 결정은 [ADR-032](../DECISIONS.md)). 계획 플래그: `Security review: required`, `DB review: required`, `QA: required`(사용자 상시 규칙에 따라 보안 리뷰는 매 사이클 실행).

인수 기준(M3 계획 승인본, 요약):

| ID | 내용 |
| -- | ---- |
| LS1 | 관리자가 활성 제공자(사용 안 함/Ollama/Claude/OpenAI)를 적용하고 새로고침 후에도 유지. 상태 페이지는 유효 제공자와 출처를 표시. DB 행이 없으면 env `LLM_PROVIDER`(M2와 동일) |
| LS2 | Ollama 선택 상자는 저장된 capabilities에 `completion`이 있는 모델만 표시(임베딩 전용 제외). 목록에 없는 모델 저장은 409 `model_not_available` |
| LS3 | "모델 목록 새로고침"은 `llm.models_refresh`를 enqueue(202, 진행 중이면 409), 웹은 외부 호출 0, 워커가 `/api/tags`(+`/api/show` 폴백, 리다이렉트 거부)로 갱신, 실패 시 이전 목록 유지 + 고정 오류 코드, UI는 폴링 후 ResultDialog |
| LS4 | API 키 저장/삭제. DB에는 AES-256-GCM 암호문과 last4만 저장, 응답/페이지에는 설정 여부/`…last4`/갱신 시각만. 20~512자 인쇄 가능 ASCII |
| LS5 | 웹은 복호화하지 않고 키를 작업 페이로드로 보내지 않는다(ESLint + 정적 테스트) |
| LS6 | `APP_ENCRYPTION_KEY` 없으면 부팅은 되고 키 저장은 412, UI는 입력 비활성 + 안내. 형식 오류면 값 없이 변수명만 밝히는 부팅 오류. 키 ID 불일치는 "다시 등록 필요", 테스트는 `key_decrypt_failed` |
| LS7 | "연결 테스트"는 `llm.connection_test`를 제공자별로 enqueue(202/409), 워커가 최소 호출 1회(Ollama 60초/클라우드 30초), 결과 저장, `llm_call` 미기록(`LLM_DAILY_CAP` 불변) |
| LS8 | 저장되는 오류는 고정 코드 + 한국어 라벨. 로그와 `jobs.last_error`에 평문 키 없음(벤더 401 본문이 키를 되울려도) |
| LS9 | 우선순위 DB > env. 키 없이 `LLM_PROVIDER=anthropic`이어도 워커 부팅. 누락은 `missing_key`/`missing_model`(네트워크 호출 없음). `mock`은 UI/API 선택 불가(400) |
| LS10 | 모든 `/api/admin/llm/*`는 관리자 세션(401), 동일 출처(403), 변경은 `X-Requested-With: fetch`(403). 방문자는 제공자/모델만 읽기 전용 |
| LS11 | 모델/키 변경은 저장된 테스트 결과를 지우고, 그 뒤 끝나는 늦은 테스트는 결과를 덮지 못한다(revision 가드) |
| LS12 | 접근성: 라벨, 키보드, ResultDialog 포커스 복원, 색에만 의존하지 않음, 375/1280px 가로 스크롤 없음 |
| LS13 | (선택, 비차단) S5 스파이크 실행 및 `docs/research` 기록 — **미실행** |

구현 내역:

- 공유 상수/계약: `src/lib/llm-settings.ts`(제공자 목록, 라벨, 모델/키 정규식, `LLM_ERROR_CODES`와 한국어 라벨), `src/server/contracts.ts`(LLM DTO, `ApiErrorCode` `model_not_available`/`encryption_not_configured`, `StatusDTO.llmProviderSource`).
- 스키마: `src/db/schema/llm.ts`, `src/db/schema/ops.ts`(`SYSTEM_STATE_KEYS.llmOllamaModels`), 마이그레이션 `drizzle/0003_llm_settings.sql`(+ 스냅샷/저널). 상세는 [데이터 모델](../DATA_MODEL.md).
- 설정/암호화: `src/core/config/env.ts`(`APP_ENCRYPTION_KEY` 선택 항목, 워커 부팅 `superRefine`에서 제공자 키/모델 검사 제거, `mock` 게이트 유지), `src/core/shared/logger.ts`(`encryption[_-]?key` 마스킹), `src/core/llm-settings/{secret-box,repository}.ts`.
- 워커 전용: `src/core/llm/{decrypt,resolve,errors,ollama,connection-test,jobs,runtime,types}.ts`, 큐 `llm.models_refresh`(side, `maxAttempts` 1, 리스 10분), `llm.connection_test`(side, `maxAttempts` 1, 리스 2분)를 `src/core/jobs/queues.ts`에 추가, `src/worker/handlers.ts`(`HandlerDeps.llm` 선택, 있을 때만 핸들러 등록), `src/worker/main.ts`(`markWorkerProcess()`, `llm.env_incomplete` 경고).
- API/읽기 모델: `src/app/api/admin/llm/{settings,providers/[provider],providers/[provider]/api-key,providers/[provider]/test,models/refresh}/route.ts`, `src/server/queries/llm-settings.ts`, `src/server/queries/status.ts`. 상세는 [API 명세](../API.md).
- UI: `src/components/llm/{LlmSettingsEditor,LlmProviderCard,LlmSettingsView,use-llm-job-poll}.ts(x)`, `src/app/settings/page.tsx`, `src/app/status/page.tsx`.
- 경계 강제: `eslint.config.mjs`(복호화 경계), 정적 테스트(위 TESTING 참고). 문서/설정: `.env.example`, `README.md`(웹도 같은 대칭 키를 가지며 복호화 제외는 규약이고 암호화는 DB 덤프/백업 보호용임을 명시).
- 테스트: [테스트 전략](../TESTING.md)의 M3 표 참고.

## 검증 이력

### M0 1회차 및 수정 후 재검증 (2026-12-02)

- 테스트: 단위 133/133, 통합 111/111(연속 3회), E2E는 스펙 없이 exit 0.
- 정적 검사: `typecheck`, `lint`, `format:check`, `pnpm audit` 통과. `db:migrate`, `db:migrate:test`, `build:worker`, `hash-password` 통과.
- `next build`는 `src/app`이 없어 실패(M1 프론트엔드에서 해결 예정).
- QA: 해당 없음(UI 없음).
- 리뷰(수정 1회전 후): code-reviewer `No blocking findings`, security-reviewer `No security blockers`, db-reviewer `No DB blockers`.
- 스파이크 S1–S5: 미실행.

### M1 검증 (2026-12-02)

1회차 (구현 후 전체 검증):
- 정적 검사: `typecheck`, `lint`, `format:check` 통과. `next build` 통과.
- 테스트: 단위 306/306, 통합 524/524(여러 번 반복 실행 안정), E2E 38/38(데스크톱 1280 + 모바일 375).
- 브라우저 QA: `PASS`(전체 QA). 이후 리뷰 수정 반영 뒤 표적 재QA도 `PASS`. QA 한계: Chrome을 500px 아래로 줄일 수 없어 375px은 에뮬레이션, CSP 때문에 axe 주입 불가하여 수동 접근성 감사 수행(axe E2E는 M5 예정), 확장 프로그램 오버레이로 콤보박스 옵션 마우스 클릭은 검증하지 못함(M2 E2E 이월).
- 리뷰 1회전: code-reviewer `No blocking findings`, security-reviewer `No security blockers`, db-reviewer `No DB blockers`. 지적된 LOW/MEDIUM 18건을 한 번의 수정 회차에서 모두 반영(TRUSTED_PROXY_HOPS throttle, break-glass 스크립트, CSRF 헤더, 정리 작업, HSTS, 검색 쿼리 coalesce 제거, llm_call/ledger/filing CHECK 정리, `clearExpiredDartHalt` 단일 DELETE, 배너 `EXISTS`, 마스터 동기화 `abandoned`, backfill 스텁 제거, `dartMessage`, `conflict` 코드, 부팅 시 env 검증).

2회차 (재리뷰, 수정 후):
- code-reviewer, security-reviewer, db-reviewer 모두 다시 통과(`No blocking findings` / `No security blockers` / `No DB blockers`).
- 남은 LOW 항목 수정: 주석 정리, `pnpm start -H 127.0.0.1`, README 비밀번호 안내, 테스트 격리.
- 실패 사이클/debugger 호출: 없음.

### M2 검증 (2026-12-02)

1회차 (구현 후 전체 검증):
- 정적 검사: `typecheck`, `lint`, `format:check`, `next build` 통과.
- 테스트: 단위 489, 통합 737(2회 실행), E2E 142(2회 실행, 데스크톱 1280 + 모바일 375) 모두 통과.
- 테스트 중 결함 1건 발견·수정: `전환사채발행결정`이 `기타`로 분류되던 문제(CB/BW/EB 권 번호 선택적 처리로 수정).
- 브라우저 QA: `PASS`(Chrome, 375px은 에뮬레이션, axe는 CSP로 불가하여 수동 접근성 감사). 지적: 시장 구분 갱신 결과가 화면 아래에 표시되고 포커스를 잃음 → ResultDialog로 해결.
- 리뷰 1회전: code-reviewer `No blocking findings`, security-reviewer `No security blockers`, db-reviewer `No DB blockers`. 수정 라운드 항목: 정규화 순서(접두 먼저, 알림 누락 방지), 자기주식 결정 공시만, 백필 재개 백오프, 시장 배치(Phase A 생략, `partial` 종료, 커서, 오류 코드 집합), `poll.ts` 슬롯 검사에 `startedAt >= slotStart`, 피드 폼 `key` 재마운트, 오류 코드 한국어 라벨, ResultDialog 도입.

2회차 (수정 후 재검증):
- 위 테스트/정적 검사 재통과, QA `PASS` 재실행, code/security/db 리뷰 모두 다시 통과(`No blocking findings` / `No security blockers` / `No DB blockers`).
- 실패 사이클/debugger 호출: 없음(테스트 중 결함 1건은 같은 사이클에서 수정).

### M3 검증 (2026-12-02)

3회전 검증(QA `PASS` 3회, code `No blocking findings` 3회, db `No DB blockers` 3회, security `No security blockers` 4회). 매 사이클 보안 리뷰를 실행한다는 사용자 상시 규칙에 따라 security-reviewer를 한 번 더 실행했다.

1회차 (구현 후 전체 검증):
- 테스트 통과, 브라우저 QA `PASS`(실제 워커 + 로컬 Ollama 포함), 리뷰 3종 모두 차단 없음. 리뷰어가 LOW 항목을 지적해 수정 라운드 1을 진행했다.
- 수정 라운드 1(백엔드): 중단(abort)된 작업이 결과/상태를 쓰지 않도록 하고 `writeTestResult`에 job id 단조 가드 추가, `buildLlmSettingsDTO`가 활성 작업을 먼저 읽고 그 뒤 설정/목록을 읽도록 순서 변경, ESLint `/./`·`/../` 경로 우회 금지, README/`.env.example` 문구(웹도 대칭 키 보유, 복호화 제외는 규약), `lastTestModel` 길이/정규식 검증, `llm.models_refresh` 리스 10분. 프런트엔드: "제공자 적용" 후 포커스를 체크된 라디오로 이동.

2회차 (수정 라운드 1 후 재검증):
- QA `PASS`, 리뷰 모두 차단 없음, LOW 항목 추가 지적 → 수정 라운드 2.
- 수정 라운드 2: 런타임 가드 `markWorkerProcess()`/`isWorkerProcess()`(`src/core/llm/runtime.ts`)와 `openApiKey`의 고정 오류 `decrypt_not_allowed_outside_worker`, ESLint 확장(`//`, 단독 `.` 세그먼트, `src/lib` 포함, `core/llm` 동적 import 금지), 중단 경로의 고정 오류 문구(`jobs.last_error`에 벤더 메시지 없음), `writeOllamaModelsState` job id 단조 가드. 테스트: 정적 테스트의 백틱 `import()`/우회 경로 케이스, 런타임 가드, 중단 오류 문구, 단조 가드, 불안정 E2E(`llm-settings.spec.ts`)를 하이드레이션 대기 헬퍼(`waitForHydrated`/`fillHydrated`)로 수정.

3회차 (수정 라운드 2 후 최종):
- 단위 744, 통합 1011, E2E 222 통과. QA `PASS`(실제 워커 + 로컬 Ollama, SIGTERM 중단 포함). code `No blocking findings`, db `No DB blockers`, security `No security blockers` 4회 모두(마지막은 웹·lib 의 `src/worker` 동적 import 차단 확인).
- 실패 사이클/debugger 호출: 없음(차단 판정 없이 LOW 수정 2라운드).

## 관심 회사 전환 (2026-12-03)

상태: 완료 (구현·검증 완료, `e80468a`). 관련 결정: [ADR-033](../DECISIONS.md)(ADR-002 페르소나/모델, ADR-010 결정 2번, ADR-019 우리 회사 부분 유니크 항목, ADR-030 역할 필터를 대체). 사용자 승인: 계획과 4개 결정(2026-12-03).

### 요구사항

배경: 제품은 공개 저장소이며 누구나 자기 키로 로컬에서 실행한다. "우리 회사/경쟁사" 개념을 없애고 동등한 단일 관심 회사 목록으로 바꾼다.

사용자 결정:

| # | 결정 |
| - | ---- |
| 1 | 신규 회사의 대량보유 알림 기본값은 꺼짐. 마이그레이션은 `role='our'` → 켜짐(종료된 이력 포함), `peer` → 꺼짐 |
| 2 | 제외 후 재추가하면 기본값으로 초기화(설정은 멤버십 행에 저장, 별도 테이블 없음) |
| 3 | `workspace_member.role`(+ CHECK, our 유니크 인덱스)와 `alert.role_at_detection`(+ `alert_role_chk`)을 `0004`에서 매핑 후 삭제 |
| 4 | 데모 시드 6개 회사 모두 기본값(꺼짐), "our" 없음 |

수정된 시나리오와 인수 기준(기존 AC/S 번호의 대체. 기존 행은 위에서 "대체됨"으로 표시하고 보존):

| ID | 인수 기준 |
| -- | --------- |
| AC3' | 서버가 강제: 활성 관심 회사 0–11곳(**추가 시에만** 검사, 기존 행은 자동 제거/축소하지 않음), 중복 금지, 회사가 존재해야 함. 위반마다 구체적 한국어 메시지(`already_watched`, `watchlist_limit_reached`, `corp_not_found`)를 UI에 표시하고 저장된 목록은 변경되지 않는다 |
| AC5' | 관심 회사를 제외한 뒤 해당 `corp_code`의 `list.json` 호출이 없다. 해당 공시는 기본 피드에서 제외되고 "이전 관심 회사 포함"으로 볼 수 있다. 재추가 시 이미 저장된 `rcept_no`에 대한 알림 0건 |
| AC9' | 알림 화면에 corp_name, (더 이상 관심 회사가 아니면) "이전 관심 회사" 배지, 카테고리 라벨, `report_nm`, `rcept_dt`(KST), 정정 배지, DART 링크를 표시한다(역할 표시 삭제) |
| AC11' | 대량보유 알림이 켜진 관심 회사의 5% 보고서 → 카테고리 "5% 대량보유", 알림 생성, `flr_nm` 표시. 꺼진 회사의 같은 보고서는 피드에만 표시되고 알림 없음. 다른 알림 카테고리는 모든 관심 회사에 대해 알린다 |
| AC25' | 피드 필터: 회사, 카테고리, 정정 여부, 기간, 알림만, 이전 관심 회사 포함(역할 필터 삭제). 정렬/페이지네이션/URL 유지는 동일. `?role=`은 무시되고 정규 URL로 리다이렉트된다 |
| AC32' | 대량보유 알림 설정 변경은 변경 이후 처리되는 공시부터 적용되고 기존 알림은 바뀌지 않는다 |
| S19' | 관심 회사별 대량보유 알림 켜기/끄기 |

변경 이력 항목(관측 가능한 인수 기준 WL1–WL17 요약):

- WL1 마이그레이션: 모든 `workspace_member`/`alert` 행 보존, 켜짐은 종료된 이력 포함 정확히 `role='our'` 행, 삭제 대상 객체 부재, `workspace_member_active_corp_uq` 유지, 0000–0003 파일 불변, `db:generate` 변경 없음.
- WL2–WL8 관리자 라우트: 추가(201, 백필 enqueue), 한도 11(12번째 409, 15개 동시 추가 → 정확히 11, 자동 축소 없음), 중복/미존재/잘못된 입력, 제외(이력 보존, 활성이 아니면 404 `not_watched`), 설정 PATCH(멱등, strict 본문), 새 3개 라우트의 401/403, 이전 3개 라우트 404, 외부 호출 0.
- WL9 알림: 켜진 회사만 대량보유 알림, 다른 카테고리는 전 회사, 변경은 이후 공시에만.
- WL10 피드, WL11 용어("우리 회사/경쟁사/자사" 제거), WL12 설정 UI, WL13 검색 `isWatched`, WL14 상태 배너, WL15 데모 시드, WL16 폴링 대상 순서, WL17 회귀.

### 구현 계획

플래그: `Security review: required`(변경 라우트 3개, PATCH, 사용자 상시 규칙), `DB review: required`(0004 컬럼 삭제/매핑, 하드머지된 스냅샷), `QA: required`. 사용자 승인 후 구현(순서: 백엔드 → 프런트엔드 → 테스트 → QA → 리뷰 → 문서). 마이그레이션 스냅샷은 drizzle-kit 대화형 rename 프롬프트를 피하려고 2단계로 생성해 합쳤다(삭제만 → 추가만 생성 후 병합). 소유권은 이 문서의 "소유권" 표와 같다.

### 구현 내역

- 마이그레이션 `drizzle/0004_watchlist.sql` + `drizzle/meta/0004_snapshot.json` + 저널 항목 1개. 순서: `large_holding_alert` 추가 → `our` 매핑 UPDATE → 인덱스/CHECK/컬럼 삭제. 상세와 수동 롤백 SQL은 [데이터 모델](../DATA_MODEL.md).
- 스키마: `src/db/schema/{workspace,alerts}.ts`(`MEMBER_ROLES`/`MemberRole`/`role`/`roleAtDetection` 삭제, `largeHoldingAlert` 추가).
- 코어: `src/core/workspace/{service,demo-seed}.ts`(`MAX_WATCHED_COMPANIES=11`, `DEFAULT_LARGE_HOLDING_ALERT=false`, `addCompany`/`removeCompany`/`setLargeHoldingAlert`, 로그 `workspace.company_added`/`company_removed`/`large_holding_alert_set`), `src/core/classify/classify.ts`(`isAlertEligible`이 `member.largeHoldingAlert` 사용), `src/core/ingestion/{persist,poll,backfill}.ts`(`activeMemberAt`, 알림/훅에서 role 삭제, 폴링 대상 `effective_from, id` 순), `src/core/master/search.ts`(`isWatched`).
- 읽기 모델/계약: `src/server/contracts.ts`, `src/server/http.ts`(`largeHoldingAlertBodySchema`), `src/server/queries/{workspace,status,feed}.ts`, `src/lib/{feed-query,categories}.ts`(`role` 파라미터 삭제).
- 라우트: 추가 `src/app/api/admin/workspace/companies/route.ts`(POST), `companies/[corpCode]/route.ts`(DELETE, PATCH). 삭제 `our-company/route.ts`, `peers/route.ts`, `peers/[corpCode]/route.ts`. 상세는 [API 명세](../API.md).
- UI: `WorkspaceEditor`, `WorkspaceSections`, `MemberCard`, `MembershipHistory`, `CompanySearch`, `FeedFilters`, `FeedList`, `FeedCompanyCoverage`, `StatusTable`, `ComingSoon`, `api-client.ts`(PATCH 허용), `src/app/{page,layout,settings/page,feed/page}.tsx`. 삭제 `RoleBadge.tsx`, 신규 `FormerBadge.tsx`. 상태 배너 문구 "관심 회사가 아직 없습니다. 설정 화면에서 관심 회사를 추가하세요."
- 문서/README: README "Upgrading to the watchlist model"(웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작), "Bring your own keys".
- 테스트: [테스트 전략](../TESTING.md)의 "관심 회사 전환" 표. 새 `tests/integration/db/migration-0004.test.ts`.
- 편차(계획 대비): 설정 토글은 계획의 "대량보유 알림 켜기/끄기" 버튼 라벨 대신 상시 동일한 접근 이름 `"{corpName} 대량보유 알림"` + `aria-pressed` + 시각적으로 보이는 `aria-hidden` "켜짐/꺼짐" 태그를 쓴다(눌림 상태가 라벨 변화에 의존하지 않도록).
- 같은 날 앞서 수행한 공개 저장소 준비: 예시 테스트 값 정리, README "Bring your own keys", 커밋 이력 재작성(noreply 작성자 이메일, `Claude-Session` 트레일러 제거, 모든 커밋의 가짜 키 교체). 문서의 커밋 해시는 재작성 결과로 갱신되었다.

### 검증 이력

#### 1회차 (구현 후 전체 검증)

- 정적 검사: `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과. `pnpm db:generate`는 변경 없음.
- 테스트: 단위 747, 통합 1053, E2E 252 통과.
- 브라우저 QA: `PASS`. D1 포커스 수정과 토글 눌림 스타일 수정 후 재QA도 `PASS`. 한계: Chrome 창 최소 500px라 실제 375px 브라우저 너비는 확인하지 못했고 375px은 E2E(모바일 프로젝트)가 검증한다.
- 코드 리뷰: `No blocking findings` 2회. 지적과 수정: MEDIUM — POST 본문 strict 검증 테스트 공백(보강), LOW — 토글 시각 상태(눌림 스타일 수정).
- 보안 리뷰: `No security blockers` 2회.
- DB 리뷰: `No DB blockers`. LOW 지적(수동 롤백 SQL 문서화)은 이번 문서 갱신에서 [데이터 모델](../DATA_MODEL.md)에 반영했다.
- 실패 사이클/debugger 호출: 없음.

### 커밋

`e80468a` (해시는 커밋 후 기입).

### 후속 작업

- 이월(수용): 관리자 변경 라우트에 요청 제한 없음, 추가/제외 반복 시 백필 반복 enqueue 가능, 대량보유 알림 설정 변경의 감사 이력 없음, 수동 롤백 SQL 미검증(1차 롤백은 `pg_dump` 복원).
- M4 알림 설계에서는 역할 라벨 없이 진행한다(AC9').

## 하드닝 배치 (2026-12-03, M4 이전)

상태: 완료 (구현·검증·리뷰 완료, `38bdae0`). 관련 결정: [ADR-034](../DECISIONS.md) ~ [ADR-039](../DECISIONS.md). 사용자 승인: 12개 항목과 결정 D1–D6(2026-12-03). 범위: 승인된 12개 항목 + 전체 보안 점검 F1–F3 + 소규모 잔여 항목. M4는 범위 밖.

### 요구사항

| ID | 내용 |
| -- | ---- |
| H1–H2 | 제외 후 재추가 시 catch-up 백필 창과 전체 창 대체 조건([ADR-036](../DECISIONS.md)) |
| H3 | 대량보유 알림 설정 변경 감사 행(같은 트랜잭션, 실제 변경 시에만) |
| H4 | 마이그레이션 `0005`는 순수 추가(테이블 2개 + 인덱스), `db:generate` 변경 없음 |
| H5 | 관리자 변경 요청 전역 제한(기본 60/분), 401/403/GET은 미포함, `Retry-After` |
| H6 | 연결 테스트 제공자별 제한(기본 10/시간), 429이면 작업 미생성 |
| H7 | `APP_ENCRYPTION_KEY` 없는 서버의 E2E(두 번째 서버 + Playwright 프로젝트) |
| H8 | E2E 포커스 안정화 헬퍼 기본 적용 |
| H9 | 피드 필터 `autocomplete="off"` |
| H10 | 0004 수동 롤백 SQL 검증과 0005 롤백 SQL(저널 `when` 기준 삭제) |
| H11 | `pnpm dev` loopback 바인딩 |
| H12 | `.gitignore` 덤프/키 패턴, README 덤프 경로 `$HOME` |
| H13 | `docs/API.md` 로그인 예시에서 비밀번호를 명령행에 넣지 않음 |
| H14 | `OPENDART_BASE_URL` https 또는 loopback |
| H15–H16 | OpenDART 응답 본문 상한, 회사 코드 ZIP 항목/크기 상한 |
| H17 | 선택형 pre-commit 훅 |
| H18 | 회귀 없음(기존 테스트 약화 금지) |
| H19 | 제한기 정확성: 원자 upsert, purge 경계, 스케줄러 격리, fail closed |

사용자 결정(2026-12-03): D1 새 `admin_audit_log` 테이블(`llm.active_provider_changed` 이전은 보류) / D2 DB 기반 제한기(인메모리 아님) / D3 기본값 60/분·10/시간, env 설정 가능, additive 429 / D4 catch-up 창 / D5 선택형 추적 훅(의존성 없음) / D6 두 번째 `next start` 서버 + Playwright 프로젝트.

### 구현 계획

플래그: `Security review: required`, `DB review: required`, `QA: required`. 계획 개정 2(DB 기반 제한기)로 승인됐다. 블록 순서 A(안전한 기본값/상한) → B(0005 스키마) → C(감사) → D(catch-up) → E(제한기) → 훅 → 테스트 → QA → 리뷰 → 문서.

### 구현 내역

- 마이그레이션 `drizzle/0005_audit_rate_limit.sql` + `drizzle/meta/0005_snapshot.json` + 저널 항목(`when` = `1796237186700`). drizzle-kit이 `--name audit_rate_limit`으로 생성했고 손으로 고치지 않았다. 상세는 [데이터 모델](../DATA_MODEL.md).
- 스키마/코어: `src/db/schema/ops.ts`(`adminAuditLog`, `rateLimitBucket`), `src/core/audit/admin-audit.ts`, `src/core/rate-limit/bucket.ts`, `src/core/workspace/service.ts`(감사 insert), `src/core/ingestion/backfill.ts`(`resolveBackfillWindow`, `catchUpOverlapDays`), `src/core/shared/kst.ts`(`kstDaysBetween`), `src/core/opendart/{read-body,client}.ts`, `src/core/master/parse-corp-code.ts`, `src/core/config/env.ts`(https 또는 loopback, 새 env 2개).
- 웹/API: `src/server/rate-limit.ts`, `src/server/contracts.ts`(`rate_limited`), `src/server/auth/require-admin.ts`, `src/app/api/admin/llm/providers/[provider]/test/route.ts`. 상세는 [API 명세](../API.md).
- 워커: `src/worker/{handlers,main,scheduler}.ts`(`catchUpOverlapDays`, 만료 버킷 purge).
- 프런트엔드: `src/components/FeedFilters.tsx`(`autoComplete="off"`).
- 설정/도구: `package.json`(`dev` loopback), `next.config.ts`(`agentRules: false`), `.gitignore`, `.env.example`, `.githooks/pre-commit`, `playwright.config.ts`(두 번째 서버 3101), `README.md`(업그레이드 `0005`, "Request limits", "Pre-commit secret scan (opt-in)", 보안 메모).
- 테스트: [테스트 전략](../TESTING.md)의 "하드닝 배치" 표.
- 메인 세션 리뷰 후 수정: README 훅 문단이 "연결 문자열 비밀번호는 내장 패턴이 탐지하지 않는다"고 정정, `docs/API.md` 로그인 예시를 `$HOME/login.json`으로, `next.config.ts` `agentRules: false`, `env.ts`의 `URL.canParse` 가드.
- 편차(계획 대비, 경미): `consumeRateLimit`이 `windowEnd`를 추가로 반환하고 `limit`/`windowMs`를 `RangeError`로 검증, `assertRateLimit`은 `Pick<ServerDeps,'db'|'clock'|'logger'>`를 받는다. `hooks:install` 스크립트는 추가하지 않았다.

### 검증 이력

#### 1회차 (구현 후)

- `typecheck`가 실패했다(테스트 파일만): `backfill.test.ts`의 `BACKFILL` 상수에 `catchUpOverlapDays`가 없었다. `next build`도 같은 이유로 실패했다. test-engineer가 상수를 보강했다.
- test-engineer 첫 재검증에서 3가지가 실패했다: `env.test.ts`의 base URL 케이스 3개, `migration-rollback.test.ts`(문서의 롤백 마커/값 부재로 3건 실패, 6건 스킵). 수정 후 통과했다(아래 최종 회차).

#### 최종 회차 (수정 후 재검증)

- 정적 검사: `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과. `pnpm db:generate` 변경 없음.
- 테스트: 단위 827, 통합 1141(스킵 0), E2E 262. E2E 첫 실행은 `1 failed, 261 passed`(`llm-settings.spec.ts:171` LS1, 단언 메시지 미캡처)였고 이후 전체 3회(262/262)와 단독 25회 반복이 통과해 **재현되지 않았다**. 판정: 불안정(원인 불명, 관찰 중). test-engineer 판정 `Sufficient automated evidence`.
- 브라우저 QA: `PASS`(첫 시도는 `BLOCKED`, 재실행 통과). S1a–S7 모두 통과. 관찰 O1(낮음, 정보성): `APP_BASE_URL=http://localhost:3000`에서 `127.0.0.1:3000` 페이지의 변경 요청이 403(기존 Origin 검사).
- 코드 리뷰: `No blocking findings`. LOW F1(README가 내장 훅 패턴의 연결 문자열 탐지를 과장) → README 문장 정정으로 해소.
- 보안 리뷰: `No security blockers`. LOW 2건: (1) F1과 같은 README 과장 → 정정, (2) `docs/API.md` 로그인 예시의 상대 경로 `login.json` → `$HOME/login.json`으로 변경. 잔여 위험: 훅의 `set -f` 부재, `example` 줄 통과, `gitleaks protect` 폐기 예정 가능성.
- DB 리뷰: `No DB blockers`. LOW 2건: `DATA_MODEL.md`의 0002 안내 문장이 0005 블록 뒤로 잘못 이동 → 0004 블록 뒤로 복원, 마이그레이션 이력 표/엔티티 문서 누락 → 이번 문서 갱신에서 추가.
- 실패 사이클/debugger 호출: debugger 없음.

### 커밋

`38bdae0`.

### 후속 작업

- 이월(수용): 고정 창이라 경계에서 최대 2배 버스트 가능, 전역 버킷이라 유효한 관리자 세션이 최대 60초간 소진 가능(비상 해제 `DELETE FROM rate_limit_bucket;`), 웹과 워커가 다른 호스트면 시계 차이로 만료 삭제가 이를 수 있음.
- 미검증: 훅의 gitleaks 분기(미설치), 내장 패턴은 연결 문자열 비밀번호를 탐지하지 않음, `set -f` 부재.
- 불안정 관찰: LS1 E2E(`llm-settings.spec.ts:171`) 1회 비재현 실패.
- QA 관찰 O1: `127.0.0.1` 접속과 `APP_BASE_URL=localhost` 불일치 시 403(기존 동작). loopback IP 접속을 지원할지는 미결.
- 권고 추가 테스트(선택): purge와 consume 동시성 테스트, `backfill_completed_at > last_success_at`일 때 전체 창을 고정하는 테스트, 429 다이얼로그 E2E.
- 개발 DB(`dart_api`)에는 0005가 아직 적용되지 않았다. 새 코드 실행 전 `pg_dump`($HOME) 후 `pnpm db:migrate`가 필요하다(운영자 작업).
- 이월 해소: 관리자 변경 요청 제한 없음, 설정 변경 감사 이력 없음, 연결 테스트 요청 제한 없음, 수동 롤백 SQL 미검증, 피드 폼 `autoComplete`, `APP_ENCRYPTION_KEY` 없음 UI의 자동 E2E 부재(H7). 공유 `expectResultDialog`/`expectFocusSettled` 포커스 안정화는 기본 적용했으나 `llm-settings.spec.ts`는 아직 로컬 `expectDialog`를 쓴다(잔여).

## M4 알림함, Slack, 공시 상세, 읽음 처리 (2026-12-05)

상태: 완료 (구현·검증·리뷰 완료, `2b83b9b`). 관련 결정: [ADR-040](../DECISIONS.md)(Slack 전송), [ADR-041](../DECISIONS.md)(읽음 상태). 사용자 결정 D1–D8(2026-12-04). 마이그레이션과 새 의존성은 없다.

### 요구사항

사용자 결정(2026-12-04):

| ID | 결정 |
| -- | ---- |
| D1 | Slack 메시지: 회사명, 카테고리 라벨, 보고서명, 접수일, 정정 표시, DART 링크, `APP_BASE_URL` 기반 앱 공시 상세 링크 |
| D2 | 인박스에 들어가는 **모든** 알림을 묶음/요약 없이 한 건씩 전송(다운타임 뒤 폭주 포함), Slack 한도는 페이싱/백오프로 준수 |
| D3 | 읽음 상태는 단일 전역이며 관리자에게만 보인다. 관리자가 공시 상세를 열거나 "읽음"/"모두 읽음" 버튼을 누르면 읽음 처리. 방문자는 읽음 상태를 보지 못한다 |
| D4 | 헤더 읽지 않음 배지는 60초 자동 갱신(개수 엔드포인트 필요). 읽음이 관리자 전용이므로 엔드포인트와 배지도 관리자 전용 |
| D5 | `/filings/[rceptNo]`는 저장된 모든 공시에서 동작(알림 대상이 아니어도): 회사, 카테고리, 제목, 접수일, 제출인, 정정 원공시 링크, DART 링크, 알림 상태(관리자는 읽음 상태 포함) |
| D6 | 요약 섹션은 M5까지 숨김 |
| D7 | 알림함 기본: 전체 알림 최신순 50건씩, 이전 관심 회사 알림 포함, 관리자 전용 "안 읽음만" 필터 |
| D8 | Slack 결과를 알 수 없으면(무응답 등) 절대 다시 보내지 않고 상태 페이지에 표시. M4 배포 전에 만들어진 알림은 Slack으로 보내지 않는다 |

인수 기준(M4-1 ~ M4-20, 모두 충족):

| ID | 내용 |
| -- | ---- |
| M4-1 | `poll.run`이 만든 새 알림은 같은 트랜잭션에서 `notification_delivery(slack, pending)` 1행과 `notify.slack` 작업 1개(dedupe `notify.slack:{id}`, `max_attempts = SLACK_MAX_RETRIES + 2`)를 만든다. 훅 오류는 공시+알림을 롤백. 웹훅이 없으면 `skipped`/`webhook_unset` 행만, 작업 없음. 백필은 둘 다 만들지 않는다 |
| M4-2 | 행이 없는 알림(M4 이전)은 행, 작업, POST가 생기지 않고 핸들러는 no-op |
| M4-3 | 2xx → `sent`, `sent_at`, `attempts=1`, POST 정확히 1회. 재실행/재enqueue해도 두 번째 POST 없음 |
| M4-4 | 5xx/429/요청 전 연결 오류는 백오프로 재시도(429는 `Retry-After`, 상한 10분), 총 POST ≤ `1 + SLACK_MAX_RETRIES`, 소진 시 `failed`/`retries_exhausted`. 400/403/404/410은 1회 후 `failed`. `SLACK_MAX_RETRIES=0`이면 POST 1회 |
| M4-5 | 요청 후 타임아웃, `ECONNRESET`, 전송 중 중단, 알 수 없는 오류는 `unknown`이며 추가 POST 0. `sending` 재진입은 `unknown`/`lease_expired`. 스윕은 15분 넘은 멈춘 행을 정리하고 활성 작업이 있는 행은 두며 DART halt 중에도 실행 |
| M4-6 | 메시지에 회사명, 카테고리 라벨, 보고서명, 접수일, 정정 표시, DART 링크, 앱 상세 링크. `& < >` 이스케이프, 역할/요약 없음, `unfurl_*` false, `<script>` 이름은 이스케이프된 문자열 |
| M4-7 | 웹훅 URL이 로그, `jobs.last_error`, `notification_delivery.last_error`, `system_state`에 없다. `last_error`는 고정 코드 정규식. 웹 코드는 `core/notifications`를 임포트하거나 `SLACK_WEBHOOK_URL`을 참조하지 않는다(ESLint + 정적 테스트) |
| M4-8 | 한 워커의 연속 POST는 가짜 시계 기준 1100ms 이상 간격(동시 side 슬롯 포함) |
| M4-9 | Slack 실패가 `alert` 행을 바꾸거나 지우지 않는다. 알림은 전송 상태와 무관하게 알림함에 나온다 |
| M4-10 | 알림함은 `created_at DESC, id DESC` 50건씩, 이전 관심 회사 배지 포함, 회사/카테고리/제목/접수일(KST)/정정 배지/대량보유 제출인/DART 링크/상세 링크, 빈 상태(AC9', AC11') |
| M4-11 | 방문자에게 읽음 상태(텍스트, 버튼, 필터, 배지, HTML의 `readAt`)가 없고 `/?unread=1`은 `/`로 리다이렉트 |
| M4-12 | 관리자: "안 읽음" 표시, "안 읽음만" 필터(`?unread=1`), 항목별 "읽음", "모두 읽음"(`id ≤ latestAlertId`, 건수 ResultDialog), 새로고침 후 유지 |
| M4-13 | 공시 상세는 알림 있음/없음 모두 동작하고 정정 원공시 링크, 알림 상태, (관리자) 읽음 상태를 보이며 요약 섹션이 없다. 형식 오류/없는 번호는 404 |
| M4-14 | 관리자가 읽지 않은 알림의 상세를 열면 읽음 POST 정확히 1회. 이미 읽음이면 0회. 방문자는 0회이고 DB 불변 |
| M4-15 | 헤더 배지(관리자 전용)는 개수를 텍스트 + `aria-label`로 보이고 60초 안에 갱신되며 읽음 동작 직후 갱신. 0이거나 방문자면 숨김 |
| M4-16 | 관리자 API 3개: GET 개수(200/401, GET은 `admin.mutation` 불포함), POST 읽음(204 멱등/404/400), POST 모두 읽음(200 `{updated}`), 401 → 403 → 429 순서 |
| M4-17 | 상태 페이지가 Slack 사용/미사용/"워커 보고 없음", 상태별 건수, 최근 결과 불명/실패 항목(라벨, 상세 링크)을 보여준다 |
| M4-18 | 375/1280px에서 가로 스크롤 없음, 키보드 조작, 텍스트 배지, XSS 픽스처 리터럴(AC28, AC29, AC31) |
| M4-19 | 피드의 각 항목이 상세 페이지로 링크 |
| M4-20 | 회귀 없음, `db:generate` 변경 없음 |

기존 AC 상태(2026-12-05): AC8(알림 생성 + 이제 Slack 아웃박스), AC9'/AC11'(알림함), AC28/AC29/AC31(알림함, 상세, 상태 페이지 범위), AC33은 충족이다. **AC26은 수정됨**: 읽지 않은 알림 수와 읽음 처리는 관리자에게만 보이며 개수는 이전 관심 회사 알림을 포함한 전체다([ADR-041](../DECISIONS.md)). **AC33 해석**: "≤ 3회 재시도"는 총 POST ≤ `1 + SLACK_MAX_RETRIES`(기본 4)로 구현했고 429도 예산에 포함한다. `failed`는 종결 상태이며 재시도 가능한 실패는 `pending`으로 돌아간다([ADR-040](../DECISIONS.md)).

### 구현 계획

플래그: `Security review: required`(사용자 상시 규칙, 새 외부 연동과 관리자 라우트), `DB review: required`(새 쿼리, `FOR UPDATE` 상태 기계, 아웃박스 쓰기), `QA: required`. 소유권: backend-developer(계약, 워커, 쿼리, 라우트), frontend-developer(페이지/컴포넌트), test-engineer(테스트), documentation-manager(문서). 순서: 계약 → 워커 → 웹 쿼리/라우트 → 프런트엔드 → 테스트 → QA → 리뷰 → 문서. 사용자 승인이 필요한 사항(마이그레이션, 새 의존성, 파괴적 API 변경)은 없었다. 플래너 기본값(그대로 채택): 읽지 않음 개수는 전체, 429는 예산 포함, 영구 4xx는 재시도 안 함, Slack 비활성은 상태 페이지에만 표시, 개별 "읽음"은 성공 다이얼로그 없음.

### 구현 내역

- 계약/공유: `src/server/contracts.ts`(`AlertsQuery`에서 `former` 삭제, `AlertsPage`의 `unreadCount`/`latestAlertId`, `MarkAllRead*`, `DeliveryStatus`와 한국어 라벨, `SLACK_ERROR_LABELS`/`slackErrorLabel`, `SlackStatusDTO`, `StatusDTO.slack`), `src/lib/dart-viewer.ts`(워커와 웹이 공유하는 순수 `dartViewerUrl`, `feed.ts`가 재수출), `src/db/schema/ops.ts`(`SYSTEM_STATE_KEYS.slackNotify`, `parseSlackNotifyStateValue`).
- 워커: `src/core/notifications/{types,pacer,slack-format,slack-sender,slack-delivery,outbox,state}.ts`(신규), `src/core/ingestion/persist.ts`(`CreatedAlert.createdAt`), `src/worker/handlers.ts`(`notify.slack` 항상 등록, 훅을 `poll.run`에만 연결), `src/worker/main.ts`(Slack 의존성 구성, 부팅 시 `slack_notify` 보고, `worker.started {slackEnabled}`), `src/worker/scheduler.ts`(tick의 정리 스윕), `eslint.config.mjs`(웹 코드의 `core/notifications` 금지, `src/proxy.ts` 전용 `./` 규칙).
- 웹 쿼리/라우트: `src/server/queries/{alerts,filing}.ts`(신규), `src/server/alerts.ts`(읽음 변경, UI 임포트 불가), `src/server/queries/{feed,status}.ts`(공유 행 매퍼, `readSlackStatus`), `src/server/http.ts`(`alertIdParamSchema`, `markAllReadBodySchema`, `parseOptionalJsonBody`), `src/app/api/admin/alerts/{unread-count,[id]/read,read-all}/route.ts`. 상세는 [API 명세](../API.md).
- 프런트엔드: `src/lib/alerts-query.ts`, `src/app/page.tsx`(알림함, `ComingSoon` 삭제), `src/app/filings/[rceptNo]/page.tsx`, `src/components/{AlertList,FilingDetail,MarkReadButton,MarkAllReadButton,MarkReadOnView,UnreadBadge,SlackDeliveryStatus,read-state-events}`, `layout.tsx`/`AppHeader`/`NavLinks`(관리자 배지), `src/app/status/page.tsx`, `FeedList`(상세 링크).
- 테스트: [테스트 전략](../TESTING.md)의 "M4" 표.
- 계획 대비 편차(경미): (1) 재시도 소진 시 `last_error`를 `retries_exhausted`로 덮어씀(마지막 코드는 경고 로그에만), (2) 이미 끝난 알림을 재처리하는 no-op 실행은 페이서 슬롯을 쓰지 않도록 비잠금 조회를 먼저 수행, (3) 잠금 후 중단 신호가 이미 켜진 경우 행을 `pending`(`attempts-1`)으로 되돌리고 일반 오류로 작업을 재시도(요청이 나가지 않았으므로 최대 1회 유지), (4) `deps.slack`이 없으면 비활성 기본값으로 `notify.slack`을 등록, (5) 읽음 변경 함수는 `queries/`가 아니라 `src/server/alerts.ts`, (6) 알 수 없는 오류는 `network:UNKNOWN`으로 기록.
- 수정 사이클에서 추가: `src/proxy.ts` 전용 ESLint 블록(`./core/*`, `./worker*` 금지), `slack-sender.ts`의 본문 취소를 기다리지 않음(2xx 및 비 2xx), `MarkReadButton`의 `focusTargetIds` 후보 목록과 `AlertList`의 `removeReadItems`/`fallbackFocusId`.
- 마이그레이션: 없음.

### 검증 이력

#### 1회차 (구현 후)

- 백엔드 단독 점검에서 기대된 실패 4건(라우트 파일 수 14 → 17, 핸들러 레지스트리 모양 3건: side 레인에 `notify.slack` 포함)은 test-engineer가 기대값을 갱신했다(단언 약화 없음).
- test-engineer(첫 보고): 단위 974, 통합 1336, E2E 378 통과, `Sufficient automated evidence`. 발견: F1(낮음) `src/proxy.ts`에서 `./core/...`, `./worker` 상대 임포트가 린트에 걸리지 않음, F2(정보) `parseRetryAfterMs('-5')`가 0(무해), F3(낮음) 2xx에서 `await res.body?.cancel()`이 끝나지 않을 수 있음(테스트용 `Response.clone()` tee에서 확인).
- 브라우저 QA 1회전: `FAIL`(LOW 결함 D1 1건). "안 읽음만" 보기에서 개별 "읽음"을 누르면 사라질 항목에 포커스를 두려다 `document.activeElement`가 `BODY`가 됨. 나머지 시나리오(방문자/관리자 알림함, 상세, 정정 원공시 링크, 404, 자동 읽음, prefetch는 읽음 처리 안 함, 401 오류 경로, 배지 60초 폴링, 상태 페이지 Slack 섹션, XSS, 오버플로)는 통과.

#### 2회차 (수정 후 재검증)

- 수정: F1 → ESLint `src/proxy.ts` 블록, F3 → 본문 취소 fire-and-forget(`readCappedBody`의 `finally`도 동일), D1 → 포커스 후보 목록(다음 항목 → 이전 항목 → `#alerts-list-heading`). F2는 수용.
- test-engineer(최종): 단위 989(+15: 린트 12, 송신기 3), 통합 1336, E2E 380(+2: D1 회귀, 데스크톱/모바일) 통과, `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과, `db:generate` 변경 없음. 판정 `Sufficient automated evidence`.
- 브라우저 QA 재확인: 첫 시도는 `BLOCKED`(관리자 로그인 자격증명을 읽는 것이 샌드박스에서 거부됨, 우회하지 않고 보고), 재실행 `PASS`(R1–R11: D1 4가지 경우 모두 통과, 전체 보기/모두 읽음/자동 읽음 회귀 없음, 방문자 비노출, 상태 페이지, 오버플로 없음, 콘솔 오류 0). 권고 `Ready for acceptance`.
- code-reviewer: `No blocking findings`(M4-1 ~ M4-20 모두 충족). 보안 에스컬레이션 질문 2건(공개 상태 페이지의 Slack 정보 노출 의도, 사용자 지정 웹훅 URL 마스킹)은 security-reviewer가 평가했다.
- security-reviewer: `No security blockers`(발견 없음). 잔여 위험: 공개 `/status`가 Slack 사용 여부, 상태별 건수, 최근 실패 최대 10건의 고정 코드 라벨을 방문자에게 보임(비밀/URL 없음, D8과 일치, 수용), 일반 텍스트 `@here`는 이스케이프하지 않음(`link_names` 미설정이라 멘션되지 않음), 서식 문자와 bidi 제어문자는 이스케이프하지 않음(외관상), 다중 워커에서 페이서는 프로세스별, 사용자 지정 웹훅 호스트는 등록된 비밀 값 마스킹에 의존.
- db-reviewer: `No DB blockers`. LOW 2건(아래 후속 작업). 아웃박스 원자성, 최대 1회 직렬화, 락 범위, 스윕과 활성 작업 배제, 읽음 갱신 멱등성을 확인했다. 실제 DB 스키마와 문서가 일치하고 마이그레이션은 없다.
- 수정 사이클 1회(한도 5회 중), debugger 호출 없음, 같은 실패의 연속 재발 없음.

### 커밋

`2b83b9b` (해시는 커밋 후 기록).

### 후속 작업

- DB 리뷰 LOW 1: `getAlerts`가 목록, `count(*)`, `max(id)`(`latestAlertId`), 읽지 않음 개수를 같은 스냅샷 없이 따로 실행한다. 밀리초 창에서 새 알림이 끼면 "모두 읽음"이 보지 않은 알림을 읽음 처리할 수 있다(알림은 사라지지 않고 읽음 표시만 됨). 수정안: 같은 문장에서 `max(id)`를 가져오거나 `REPEATABLE READ READ ONLY` 트랜잭션. 선택.
- DB 리뷰 LOW 2: `notification_delivery`에 PK와 `(alert_id, channel)` 유니크뿐이다. 행이 많이 늘면 M6에서 `(updated_at) WHERE status IN ('pending','sending')` 부분 인덱스(+ 상태 목록용 인덱스)를 검토한다. 현재 규모에서는 무시할 수준.
- 재시도 소진 시 `last_error`가 `retries_exhausted`로 덮어써져 429 폭주, 5xx, DNS 실패를 상태 페이지에서 구분할 수 없다(마지막 코드는 경고 로그에만).
- 공개 상태 페이지의 방문자 노출 `lastError` 고정 코드와 Slack 사용 여부. 원하지 않으면 `recentIssues`를 관리자에게만 보이게 한다.
- 자동화되지 않은 부분: 배지의 `visibilitychange` 중지/복귀 갱신, `MarkReadOnView`의 Strict Mode 이중 effect, 다중 워커 페이싱, 실제 워커 부팅(`main.ts`) + 로컬 가짜 HTTPS Slack 엔드포인트 통합(가짜 fetch만 사용해 검증, 실제 Slack 호출은 수행하지 않음).
- LS1 E2E 불안정은 계속 관찰 중이다(M4 전체 E2E 2회에서는 재현되지 않음).
- 운영 참고: `APP_BASE_URL` 기본값이 `http://localhost:3000`이라 Slack 상세 링크는 로컬에서만 열린다. 롤백은 코드 되돌리기뿐이다(마이그레이션 없음).
- 다음: M5(문서 수집/추출, LLM 요약, 인용 원문 뷰어). 요약은 `composeAlertHooks`로 아웃박스 훅에 추가한다.

## M5 문서 수집/추출, LLM 요약, 인용 원문 뷰어 (2026-12-09)

상태: 완료 (구현·검증·리뷰 완료, GitHub PR #41(develop squash `b694f6d`), #42(main 병합 `993444e`), 이슈 #43). 관련 결정: [ADR-042](../DECISIONS.md)(문서 수집), [ADR-043](../DECISIONS.md)(추출기 v1), [ADR-044](../DECISIONS.md)(요약 생성), [ADR-045](../DECISIONS.md)(제공자 요청 형태와 기본값), [ADR-046](../DECISIONS.md)(요약 표시와 원문 뷰어). 사용자 결정 P1–P9(2026-12-09). 마이그레이션과 새 의존성은 없다(`pnpm db:generate` 변경 없음).

### 요구사항

사용자 결정(2026-12-09, 모두 권장안 채택, P8은 권장안 가정):

| ID | 결정 |
| -- | ---- |
| P1 | S5 스파이크: 설정에서 활성인 모델 1개, 실제 공시 ≤3건, 문자/토큰 수, 구조화 출력 유효성, 인용 통과율, 지연 시간을 기록 |
| P2 | 새 알림(폴링으로 생성)마다 요약을 자동 생성, 한 번에 하나(`summary.generate` 동시성 1, `notify.slack`을 굶기지 않음), `LLM_DAILY_CAP`(기본 50)이 상한 |
| P3 | M5 이전 알림과 제공자가 `none`일 때 만들어진 알림(상태 `disabled`)은 요약하지 않는다. 요약 행이 없으면 상세 페이지에 요약 섹션이 없다 |
| P4 | 수동 재생성/재시도 없음. ADR-009의 `rcept_no`당 `llm_call` 1건 유지 |
| P5 | 잘못된 인용은 버리고 인용이 없어진 글머리표도 버린다. 글머리표가 1개 이상 남으면 `ready` + "일부 항목은 인용 검증에 실패해 제외되었습니다", 아니면 `validation_failed` |
| P6 | 요약 본문은 상세 페이지, 알림함 항목에는 요약 상태 문구만. Slack은 변경 없음(요약 없음) |
| P7 | 뷰어는 인용된 파일(그 파일의 모든 문단)을 보여주고 스크롤+하이라이트, 여러 파일이면 파일 전환 |
| P8 | `truncated=true`이면 "원문이 길어 앞부분만 요약에 사용했습니다" 표시(권장안 가정) |
| P9 | 요약과 원문 뷰어 모두 공개(ADR-012), "출처: 금융감독원 DART" 표시 |

인수 기준(M5-1 ~ M5-31)과 기존 AC 매핑. 전체 문구는 product-analyst 보고서(M5-1 ~ M5-31)가 원본이며 여기서는 요약한다.

| ID | 내용 | 기존 AC |
| -- | ---- | ------- |
| M5-1 ~ M5-4 | 알림 생성 트랜잭션에서 `filing_summary`(queued) + `filing_document`(pending) + `document.fetch` 작업 1건, 제공자 `none`이면 `disabled`이고 작업 없음, LLM이 끝나지 않아도 `poll.run`과 알림은 영향 없음, 같은 `list.json` 반복에도 중복 없음 | AC19 |
| M5-5 ~ M5-10 | 문서 수집·추출(ZIP 검증, 디코딩, 추출기 v1), 014 재시도 일정(+0, +10m, +40m, +2h40m, +8h40m, +32h40m 총 6회), 손상/한도 초과 ZIP은 `extract_failed`, 소프트 상한/halt 중 호출 0건 후 자동 재개 | AC24, AC18, AC14 |
| M5-11 ~ M5-14 | 일일 상한 `cap_exceeded`, 호출 전 `pending` `llm_call`, 실패/타임아웃은 재시도 없음, 키/모델 누락은 `failed`이고 호출 0건 | AC22 |
| M5-15 ~ M5-19 | 검증된 요약(글머리표 1–5, 인용 1–3, 인용 문구 5–300자 원문 부분 문자열), P5 규칙, 스키마 위반은 `validation_failed`, 입력 길이 절단, 도구 없는 요청과 프롬프트 주입 방어 | AC20 |
| M5-20 | 워커가 죽어도 요약이 한 스윕 안에 `failed`, 재시도 요청 없음, "생성 중" 최대 기간 | AC19 |
| M5-21 ~ M5-23 | 상세 페이지 요약 섹션, 알림함 상태 문구, 새로고침 시 최종 상태 | AC23 |
| M5-24, M5-25 | 인용 → 뷰어(스크롤, `<mark>`, 포커스), 미수집 상태 문구와 DART 링크, 잘못된 번호는 404 | AC21 |
| M5-26 ~ M5-28 | 리터럴 텍스트(XSS), 375/1280px 가로 스크롤 없음과 키보드/배지 텍스트, 웹 코드의 DART/LLM 호출 0건 | AC31, AC28/AC29, AC27 |
| M5-29 | 관리자 "요약 생성" 버튼 | 구현 안 함(P4 결정, 해당 없음) |
| M5-30 | API 키가 로그, `jobs.last_error`, `error_class`, `llm_call`, HTTP 응답에 나오지 않음 | AC30 |
| M5-31 | 기존 단위/통합/E2E 통과, `db:generate` 변경 없음 | — |

AC22 문구 수정: 원래 AC22는 "성공한 LLM 호출 최대 1회"였으나 ADR-009와 ADR-020은 상태와 무관하게 `rcept_no`당 `llm_call` 행 1건(부분 유니크 인덱스)을 강제한다. M5-12는 이 더 엄격한 형태를 쓴다. AC19–AC24의 원래 의도는 모두 유지된다(폐기된 것 없음). AC20의 "조작된 인용 → 검증 실패"는 P5에 따라 "인용 단위로 거부"로 구체화되었다. M4 D6/M4-13의 "요약 섹션 없음"은 M5-21이 대체한다.

### 구현 계획

플래그: `Security review: required`(사용자 상시 규칙, ZIP 처리/프롬프트 주입/키 처리), `DB review: required`(트랜잭션 잠금, 상한 예약, 스윕), `QA: required`(사용자에게 보이는 프런트엔드 변경). 소유권: backend-developer(코어, 워커, 쿼리, 계약, ESLint), frontend-developer(`src/components/**`, `src/app/**`), test-engineer(`tests/**`), documentation-manager(문서). 순서: 계약/쿼리(B6) → 프런트엔드 → 테스트 → QA → 리뷰 → 문서. 사용자 승인이 필요한 사항(마이그레이션, 새 의존성, 파괴적 API 변경)은 없었다. 설계 상세는 ADR-042 ~ ADR-046과 [아키텍처](../ARCHITECTURE.md)의 "문서 및 요약" 절을 본다.

- 같은 작업 안에서 `RetryJobError`로 014 재시도, 작업별 `maxAttempts = schedule.length + 1 + 3`(기본 9).
- "접수 후 24시간" 기준은 `rcept_dt`가 날짜뿐이므로 `rcept_dt` 다음 날 00:00 KST + 24시간 이전이면 "젊음"(`isYoung`).
- `summary.generate`는 새 `llm` 레인(동시성 1).
- 요약 생성 직전 `pg_advisory_xact_lock`으로 일일 상한 예약, `llm_call(pending)` 먼저 삽입.

### 구현 내역

- 코어(워커 전용): `src/core/documents/{normalize,decode,unzip,extract,fetch,sweep}.ts`, `src/core/summaries/{codes,hook,prompt,validate,generate,sweep}.ts`, `src/core/llm/{generate,generate-anthropic,generate-openai,generate-ollama,generate-mock}.ts`와 `src/core/llm/types.ts`(`StructuredGenerate*`), `src/core/opendart/{client,types}.ts`(`documentMaxBytes`, `DartResponseTooLargeError`), `src/core/jobs/queues.ts`(`llm` 레인, `document.fetch` 우선순위 5), `src/core/config/env.ts`와 `.env.example`(기본값 변경).
- 워커: `src/worker/handlers.ts`(`document.fetch`/`summary.generate` 핸들러, 훅 조합), `src/worker/main.ts`(문서/요약 설정, `llm` 레인), `src/worker/scheduler.ts`(요약 스윕, 문서 재큐), `eslint.config.mjs`(웹 코드의 `core/documents|core/summaries` 임포트 금지).
- 웹 읽기 모델/계약: `src/server/contracts.ts`(`SummaryDTO` 확장, `SourceDTO`, 새 상수), `src/server/queries/{filing,alerts,source}.ts`.
- 프런트엔드: `src/components/{SummarySection,SourceViewer,SourceHighlightFocus}.tsx`(신규), `FilingDetail.tsx`, `AlertList.tsx`, `src/app/filings/[rceptNo]/source/page.tsx`(신규).
- API: 새 HTTP 라우트 없음. 새 페이지 `GET /filings/{rceptNo}/source?cite=&file=`(공개). DTO 변경은 [API 명세](../API.md).
- 데이터: 마이그레이션 없음(스키마는 `0002`에 이미 있음). `filing_summary.output_raw`는 `{v, text, validation}` 봉투로 저장.
- 테스트: [테스트 전략](../TESTING.md)의 "M5" 표.
- 계획 대비 편차(경미): (1) `DartInvalidResponseError.errorClass` 타입을 `string`으로 넓힘(값 불변), (2) `llm_call.model`은 요청한 모델, 실제 모델은 `filing_summary.model_used`에만 기록, (3) `validation_failed`에 "요약을 검증하지 못했습니다." 문구를 추가(계획은 라벨 + DART 안내).
- 수정 사이클에서 추가: `SourceViewer.tsx`에 시각적으로 숨긴(`sr-only`) `<h2 id="source-paragraphs-title">원문 파일 {파일명}</h2>`을 두고 문단 `<section>`을 `aria-labelledby`로 연결(axe `heading-order` 해결, 제목 문단은 `<h3>` 유지).

### 검증 이력

#### 1회차 (구현 후)

- test-engineer: 단위 1160, 통합 1507 통과. E2E 446 중 444 통과, 2 실패(같은 테스트의 데스크톱/모바일): `tests/e2e/summary.spec.ts` "M5-27: 접근성 검사(axe) — 하이라이트가 있는 뷰어", axe `heading-order`(뷰어의 `<h1>` 다음 문서 제목 문단이 `<h3>`). 두 번 재현되어 결정적이며 분류는 `introduced change`(프로덕션 결함). 단언은 약화하지 않았다. `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과, `db:generate` 변경 없음.

#### 2회차 (수정 후 재검증)

- 수정: frontend-developer가 `SourceViewer.tsx`에 `sr-only` `<h2>`를 추가해 제목 순서를 h1 → h2 → h3로 맞췄다. 기존 E2E가 `level: 3`/`H3`를 단언하므로 문서 제목 문단을 `<h2>`로 바꾸는 대안은 택하지 않았다. `summary.spec.ts` 66개 통과.
- test-engineer(최종): 단위 1160, 통합 1507, E2E 446 통과(실패 0), `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과, `pnpm db:generate` "No schema changes". 판정 `Sufficient automated evidence`.
- 브라우저 QA: `PASS`, 결함 없음, 권고 `Ready for acceptance`. 시나리오 A1–A14(상세 요약 섹션, 상태별 라벨, 요약 행 없음, 알림함 배지, 인용 → 뷰어 스크롤/단일 `<mark>`/포커스, 파일 전환, 미수집 상태, 404와 잘못된 쿼리 무시, XSS 리터럴, 375/1280 오버플로 없음, 키보드 경로, 콘솔/CSP 오류 0, 방문자와 관리자 동일, CSP 헤더)와 실제 실행 B1–B2.
  - 실제 실행(P1 후속): 접수번호 `20260313000741`(유상증자결정), 로컬 Ollama `qwen3:8b`, 테스트 DB. OpenDART 호출 1회(`document.xml`), 문서 1파일/4,230자/91문단, 요약 생성 114.7초, 입력 토큰 4,123/출력 821, 최종 `ready`, 글머리표 5개/인용 13개, 인용 1건 제외(`droppedCitations=1`)로 "일부 항목" 안내 표시, `truncated=false`, `llm_call` 1행(succeeded), 두 작업 모두 1회차에 성공. 13개 인용 모두 1280/375px에서 `<mark>` 1개, 문구 일치, 포커스, 오버플로 0. 관찰: 글머리표 2가 "약 35,000억 원"인데 인용 원문 값은 35,000,016,135원(약 350억 원)이다. 인용 검증기는 인용이 원문에 그대로 있는지만 보므로 숫자 바꿔쓰기 오류는 잡지 못한다. AI 라벨이 이를 알린다.
  - 한계: Chrome 확장의 창 크기 조정이 `innerWidth`를 바꾸지 못하고 CSP `frame-ancestors 'none'`으로 iframe 에뮬레이션도 불가해 375px 검사는 Playwright 번들 Chromium(뷰포트 375×800)으로 수행했다(1280px은 Chrome과 Playwright 모두). 정리 중 `pkill -f next-server`가 다른 로컬 Next.js 서버를 종료했을 수 있다(관찰되지 않음). 저장소 파일은 수정하지 않았다.
- code-reviewer: `No blocking findings`. LOW 2건(후속 작업).
- security-reviewer: `No security blockers`. LOW 2건(후속 작업).
- db-reviewer: `No DB blockers`. LOW 4건(후속 작업).
- 수정 사이클 1회(한도 5회 중), debugger 호출 없음, 같은 실패의 연속 재발 없음.

### 커밋

GitHub PR #41(develop squash `b694f6d`), #42(main 병합 `993444e`), 이슈 #43(`kiyoung92/dart-rag`: feature → develop squash, develop → main 병합 커밋).

### 후속 작업

M6과 [프로젝트 현황](../PROJECT_STATUS.md)의 "M5에서 이월"에 상세를 기록했다. 요약:

- code F1: `generateMetadata`와 페이지 본문이 `getSource`를 두 번 호출(전체 문단 읽기 중복). 제목 전용 조회로 분리.
- code F2: `deps.summary`+`deps.documents`만 있고 `deps.llm`이 없으면 훅은 연결되지만 `summary.generate`는 등록되지 않음(`main.ts`는 항상 `llm`을 넘겨 운영 영향 없음).
- security F1: 추출기의 문단 수 상한이 파싱 후에 적용되어 큰 입력에서 메모리 부담(OOM) 가능. security F2: 공개 뷰어의 응답 크기 무제한, 요청 제한 없음.
- DB 1: 스윕의 상태 전이 쌍(요약/`llm_call`)이 원자적이지 않음. DB 2: `persistExtraction`에 잠금/재확인 없음. DB 3: 문단 읽기 무제한. DB 4: 상태 스윕에 인덱스 없음, `zip_bytes` 영구 보관.
- LLM의 숫자 바꿔쓰기 오류는 검증되지 않음. Anthropic/OpenAI 실제 요청 형태는 미검증. 비사고형 모델에서 `think:false`는 미검증.
- M5-29(관리자 "요약 생성" 버튼)는 P4에 따라 구현하지 않음.
- 대체됨 (2026-12-10, 아래 "M6" 절): ~~다음: M6(상태 페이지, 배너, 하드닝, 접근성 axe E2E 전체).~~ M6에서 완료했다.

## M6 상태 페이지, 배너, 관리 작업, 하드닝, 전 화면 감사, README (2026-12-10)

상태: 완료 (구현·검증·리뷰 완료, 이슈 #47. **Phase 1(M0–M6) 완료**). 전달은 GitHub flow(feature → develop 스쿼시, develop → main 병합 커밋)이며 PR 번호는 GitHub에서 확인한다. 관련 결정: [ADR-047](../DECISIONS.md)(상태 페이지 공개 범위), [ADR-048](../DECISIONS.md)(`poll_stale`), [ADR-049](../DECISIONS.md)(관리 작업), [ADR-050](../DECISIONS.md)(뷰어 창), [ADR-051](../DECISIONS.md)(하드닝 묶음), [ADR-052](../DECISIONS.md)(인덱스 마이그레이션 `0006`).

### 요구사항

사용자 결정(2026-12-10, 모두 권장안 채택. Q7은 이후 Q7-B로 보완 승인):

| 결정 | 내용 |
| ---- | ---- |
| Q1 | 상태 페이지의 집계와 건강 배지는 공개. 항목별 진단(Slack `recentIssues`, OpenDART `dartMessage`, 회사별 오류 코드)은 관리자 전용이며 서버에서 걸러낸다 |
| Q2 | 기존 배너 5개 유지 + `poll_stale` 추가(임계 = 현재 폴링 간격의 2배 + 10분). 중단/소프트 상한/`poll_stale`은 모두에게, 설정 안내 배너(`master_missing`, `workspace_unconfigured`)는 관리자에게만 |
| Q3 | `/status`의 관리자 전용 "관리 작업" 구역에 "지금 폴링"(run-now)과 "중단 해제"(clear-halt, `config_error`만). 감사 로그 기록, 다른 관리자 변경과 같은 요청 제한 |
| Q4 | 뷰어 응답에 상한(문단 수/문자 수, 약 2 MB 예산)을 두고 인용 문단 주변 창으로 자른다. 안내 "일부만 표시 — DART 원문 보기". 하이라이트는 항상 유지(ADR-046 P7-C) |
| Q5 | 공개 페이지 요청 제한은 범위 밖. README "공개 노출 전" 체크리스트에 문서화 |
| Q6 | `zip_bytes`는 영구 보관. `/status`에 저장된 ZIP 총 용량 표시 |
| Q7 | 코드만으로 해결되는 LOW 항목을 모두 수정(M5 code F1/F2, security F1(F2는 Q4로), DB 1/2/3, M4 `getAlerts` 스냅샷). 인덱스 마이그레이션은 시드한 대용량 데이터의 `EXPLAIN`이 필요성을 보일 때만 사용자에게 묻는다. **보완(Q7-B)**: `EXPLAIN`이 기준 초과를 보여 두 인덱스를 마이그레이션 `0006`으로 추가하기로 승인 |
| Q8 | README는 텍스트만: 상태, 전체 API 표, 운영 런북, 공개 전 체크리스트, Mermaid 구조도 |

가정(결정으로 확인된 것 외): 관리 작업은 `/status`의 관리자 전용 구역, clear-halt는 멱등(중단이 없으면 204), 두 라우트 모두 `admin_audit_log`에 기록. 테스트는 로컬 환경에서만, LLM은 로컬 Ollama만 사용한다(사용자: GPU 부담 고려).

인수 기준 M6-1 ~ M6-26(product-analyst, 2026-12-10)의 묶음:

- 상태 페이지: M6-1(관리자에게 `dartStatus`/`dartMessage` 리터럴 표시, 키 노출 없음), M6-5(문서·요약 상태별 건수, 0 포함), M6-6(오류 코드의 한국어 라벨, 모르는 코드는 원문), M6-9(방문자 HTML과 RSC에 항목별 진단 없음), M6-25(저장된 ZIP 총량, `NULL` 제외).
- 배너: M6-7(`poll_stale`), M6-8(공개 범위, 기존 AC14/15/18 문구 불변).
- 관리 작업: M6-2(clear-halt), M6-3(run-now), M6-4(UI).
- 전 화면 감사: M6-10(axe), M6-11(가로 스크롤 없음), M6-12(키보드), M6-13(변경 라우트 401/403, 웹은 외부 호출 없음), M6-14(키 노출 스캔), M6-15(XSS 리터럴).
- 뷰어와 하드닝: M6-16(뷰어 창), M6-17(추출기 스트리밍 상한), M6-18(`createHandlers` 즉시 실패), M6-19(스윕 원자성), M6-20(`persistExtraction` 잠금), M6-23(`getAlerts` 스냅샷), M6-24(`loadSource` 접두 읽기).
- 문서와 검증: M6-21(README ⇄ 라우트), M6-22(전체 검사), M6-26(`EXPLAIN` 기록).

### 구현 계획

플래그: `Security review: required`(관리 변경 라우트 2개, 방문자 범위 축소, 뷰어 상한, 추출기 입력 한도, 키 노출 스위트, 사용자 상시 규칙), `DB review: required`(새 트랜잭션과 잠금, 새 조회, `EXPLAIN` 관문), `QA: required`. 소유권: backend-developer(코어/쿼리/라우트/계약/마이그레이션), frontend-developer(`src/components/**`, `src/app/**` 페이지), test-engineer(`tests/**`), documentation-manager(문서, README 포함). 계획 전체는 solution-planner 보고서(D1–D8)를 따랐다.

- **D1 상태 읽기 모델**: `getStatus`/`getBanners`가 `{ includeAdminDetails }`를 받고 기본값은 방문자 형태(안전한 기본값). 방문자에게 `dartMessage`, 회사별 `lastErrorClass`/`lastDartStatus`/`lastErrorLabel`, `slack.recentIssues`를 쿼리 계층에서 비운다(`recentIssues`는 쿼리도 실행하지 않음). `StatusDTO.adminDetails`, `StatusDTO.pipeline`(문서/요약 상태별 건수, `zipStoredBytes`, `zipStoredCount`), `CompanyStatusDTO.lastErrorLabel`(`pollErrorLabel`).
- **D2 배너**: `BANNER_AUDIENCE`, `poll_stale` 정의(중단 없음 + 백필 완료 대상 있음 + 기준 시각 = 대상의 마지막 성공, 없으면 가장 이른 백필 완료 시각, 임계 = `2 × max(현재 간격, 기준 시점 간격) + 10분`). 배너 쿼리를 5개에서 4개로 줄이는 집계 하나로 합침.
- **D3 관리 작업**: `src/server/system.ts`(`enqueueManualPoll`, `clearConfigErrorHalt`, 각각 한 트랜잭션 + 감사 행), 라우트 2개. 수동 폴링은 예정 슬롯을 소비하지 않는다(T1).
- **D4 뷰어 창**: `SOURCE_VIEWER_MAX_PARAGRAPHS = 1500`, `SOURCE_VIEWER_MAX_CHARS = 250_000`, 순수 함수 `computeParagraphWindow`, `SourceDTO.paragraphWindow`, `getSourceTitle`.
- **D5 하드닝**: 추출기 스트리밍 문단 예산(버전 올리지 않음), 스윕 1·3단계를 잠금 순서가 고정된 트랜잭션으로, `persistExtraction`의 `FOR UPDATE` + 상태 재확인, `loadSource` 접두 읽기, `createHandlers` 즉시 실패, `getAlerts`의 `REPEATABLE READ READ ONLY` 스냅샷.
- **D6 전 화면 테스트**: `a11y`, `responsive`, `auth-mutations`, `key-leak`, `xss` 5개 스펙과 공유 헬퍼 `tests/e2e/support/audit.ts`. 기존 화면별 스펙의 국소 axe/오버플로 검사는 유지한다(T2).
- **D7 `EXPLAIN` 관문**: 임시 DB에 대용량 시드 후 측정. 주기 작업 문장 50 ms 초과 또는 요청당 문장 100 ms 초과면 중단하고 사용자에게 묻는다. 2건이 초과해 사용자가 Q7-B로 승인했다.
- **D8 README 마무리**.

계획 대비 편차: (1) `pollStaleThresholdMs`/`pollScheduleConfigFromCommonEnv`를 `src/core/ingestion/schedule.ts`가 아니라 새 `src/core/shared/poll-schedule.ts`에 두고 `schedule.ts`가 재수출한다(`tests/unit/server/no-outbound-static.test.ts`가 `src/server`의 `core/ingestion` 임포트를 금지하므로, 가드는 약화하지 않았다), (2) `clearConfigErrorHalt`는 문자열 대신 `{kind}` 객체를 반환(라우트가 `dartStatus`를 로그에 남기기 위해), `persistExtraction`(비공개)은 불리언 대신 결과 객체를 반환, (3) `computeParagraphWindow`는 한쪽이 상한에 닿으면 그쪽만 닫고 다른 쪽으로 계속 확장, (4) 스윕 UPDATE는 후보 선택 이후의 변화를 막기 위해 조건을 다시 확인한다.

### 구현 내역

- 계약/쿼리: `src/server/contracts.ts`(`StatusDTO` 확장, `pollErrorLabel`, `BANNER_AUDIENCE`, 문서/요약 파이프라인 라벨, `SourceDTO.paragraphWindow`, `SOURCE_TRUNCATED_NOTICE` 등), `src/server/queries/{status,source,alerts}.ts`, 신규 `src/server/queries/source-window.ts`, 신규 `src/core/shared/poll-schedule.ts`.
- 관리 작업: 신규 `src/server/system.ts`, `src/app/api/admin/poll/run-now/route.ts`, `src/app/api/admin/system/clear-halt/route.ts`, `src/db/schema/ops.ts`의 `ADMIN_AUDIT_ACTIONS`에 `poll.run_now`, `dart_halt.clear` 추가(TS 전용, DDL 없음).
- 하드닝(워커/코어): `src/core/documents/{extract,fetch}.ts`, `src/core/summaries/{sweep,generate}.ts`, `src/worker/handlers.ts`.
- 마이그레이션: `drizzle/0006_m6_indexes.sql`(+ `meta/0006_snapshot.json`, `_journal.json` `when = 1796833298023`), `src/db/schema/{ops,alerts}.ts`. 아래 "마이그레이션 `0006`" 참고.
- 프런트엔드: `src/app/status/page.tsx`, `src/app/layout.tsx`, `src/app/filings/[rceptNo]/source/page.tsx`, `src/components/{AdminStatusActions,PipelineStatus,StatusTable,SlackDeliveryStatus,SourceViewer,WorkspaceEditor}.tsx`, `src/lib/format-bytes.ts`. 1회차 수정에서 `WorkspaceEditor.tsx`의 `/settings` 토글에서 `aria-label`을 없애고 시각적으로 숨긴 회사명(`sr-only`) + 보이는 "대량보유 알림" 텍스트로 접근 가능한 이름을 구성했다(이름은 그대로 "엘앤에프 대량보유 알림").
- README: 상태 줄, 전체 관리자 API 표(19개 라우트), 운영 런북, "공개 노출 전" 체크리스트, 마이그레이션 `0006` 업그레이드 절차, Mermaid 구조도.
- 테스트: [테스트 전략](../TESTING.md)의 "M6" 표.
- API/데이터: [API 명세](../API.md)(run-now, clear-halt 구현됨, 상태 DTO 방문자 범위), [데이터 모델](../DATA_MODEL.md)(`0006`).

#### 마이그레이션 `0006_m6_indexes`

- 인덱스 전용(컬럼/제약/데이터 변경 없음). 새 부분 인덱스 `jobs_dedupe_key_terminal_idx (dedupe_key, id DESC NULLS FIRST) WHERE status in ('succeeded','failed','dead') and dedupe_key is not null`, `alert_created_idx`를 `alert_created_id_idx (created_at DESC NULLS FIRST, id DESC NULLS FIRST)`로 교체.
- 근거(`EXPLAIN`, 임시 DB, 따뜻한 캐시, jobs 100만 행/alert 10만 행): 백필 재개의 종료 상태 `jobs` 조회 약 75 ms → 0.01–0.03 ms, `getAlerts` 1페이지 약 250 ms → 약 21–25 ms. 깊은 OFFSET(49,950)은 약 150 ms로 그대로(키셋 페이지네이션은 계약 변경이라 범위 밖).
- 발견: drizzle의 `.desc()`는 `DESC NULLS LAST`를 내지만 `ORDER BY x DESC`는 `NULLS FIRST`가 기본이라 계획이 인덱스를 쓰지 못했다(첫 시도에서 `getAlerts`가 250 ms 그대로). 그래서 `.desc().nullsFirst()`를 쓴다. 옛 `alert_created_idx`(`NULLS LAST`)는 `ORDER BY created_at DESC`를 한 번도 제공하지 못했다.
- `CONCURRENTLY`는 쓰지 않았다(drizzle `migrate()`가 모든 대기 마이그레이션을 한 트랜잭션으로 실행). 일반 `CREATE INDEX`는 `SHARE` 잠금을 잡지만 jobs 100만 행에서 총 약 1.8초였고, **업그레이드 순서는 웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작**이다. 새 코드와 옛 스키마, 옛 코드와 새 스키마가 모두 호환된다(인덱스만 바뀜).
- 롤백: [데이터 모델](../DATA_MODEL.md)의 "0006 수동 롤백 SQL"(손실 없음, 통합 테스트로 검증, 실행 순서 0006 → 0005 → 0004).

### 검증 이력

#### 1회차 (구현 후)

- test-engineer: 실패 3건. F1 `/settings`(관리자)의 axe `label-content-name-mismatch`(토글 `aria-label`이 보이는 텍스트를 포함하지 않음, 베이스라인 결함: 이전에는 `/settings`에 axe를 돌린 E2E가 없었다, `introduced change`가 아님), F2 `tests/unit/docs/readme-routes.test.ts`(README 라우트 표가 아직 갱신되지 않음, 문서 의존), F3 `migration-rollback.test.ts`(`DATA_MODEL.md`에 `test:rollback-0006` 블록이 아직 없음, 문서 의존). 나머지는 통과했고 단언은 약화하지 않았다.
- 수정: F2/F3은 README와 데이터 모델 문서 갱신(documentation-manager), F1은 frontend-developer가 `WorkspaceEditor.tsx` 토글의 접근 가능한 이름을 콘텐츠로 구성하도록 변경(위 구현 내역).

#### 2회차 (수정 후 전체 재검증, test-engineer 최종)

- 단위 1233(52개 파일), 통합 1656(70개 파일), E2E 632(실패 0, 데스크톱 + 모바일 + `no-encryption-key`) 통과. `typecheck`, `lint`, `format:check`, `build`, `build:worker` 통과, `pnpm db:generate` "No schema changes"(`0006` 외 변경 없음). 판정 `Sufficient automated evidence`.
- E2E 첫 전체 실행에서 1건 간헐 실패: `tests/e2e/a11y.spec.ts:31`의 `[공시 상세 / admin]`(데스크톱), axe `document-title`. 같은 스펙 단독 재실행(8/8)과 두 번째 전체 실행(632)에서는 통과했다. 원인 추정(확신도 중간, 재현 불가로 증명 못 함): 관리자가 읽지 않은 알림의 상세를 열면 `MarkReadOnView`가 읽음 처리 후 `router.refresh()`를 호출하고(`src/components/MarkReadOnView.tsx:29`), axe가 그 갱신 중에 실행되면 `<title>`이 잠시 없다. 프로덕션 결함은 확인되지 않았다. 테스트는 변경하지 않았다. 이월 항목으로 기록한다.
- 브라우저 QA(qa-engineer): `PASS`, 결함 없음, 권고 `Ready for acceptance`. Q1–Q16: 방문자 HTML/RSC에서 진단 문자열 부재와 안내문, 관리자 진단, 파이프라인 건수와 ZIP 총량(3 MB / 3개 파일), run-now 423/202/409, clear-halt 204/409/no-op 204와 감사 행(`dartMessage` 없음), 401 → 403 순서, 429 대화상자, 배너 공개 범위(중단/소프트 상한/`poll_stale`은 모두에게, 설정 배너는 관리자에게만), 뷰어 창(3000문단 파일: 1500문단 표시, 안내 + DART 링크, `<mark>` 1개 + 포커스, 응답 706,999 바이트), 소규모 문서는 안내 없음, 설정 토글 접근 가능한 이름, 375/1280 오버플로 없음(375는 srcdoc 에뮬레이션), 키보드와 대화상자 포커스 복귀, 콘솔/CSP 오류 0. 한계: "처리 중 비활성"은 요청이 너무 빨라 브라우저에서 직접 확인하지 못했고, Chrome 확장에서는 CSP로 axe가 불가해 E2E `a11y.spec`이 맡는다. 참고: 거부/무변경 호출(423, 409, 변경 없는 204)은 감사 행을 쓰지 않는다(계약의 "쓰기 없음", ADR-034).
- code-reviewer: `No blocking findings`. LOW 3건: F1 `docs/DATA_MODEL.md`의 0004 롤백 선행 조건 문구가 0006을 언급하면서 0005 블록만 가리킴(**메인 세션이 수정 완료**), F2 `src/core/documents/fetch.ts`의 `persistExtraction` JSDoc이 옛 설명으로 남음(후속), F3 간헐 a11y 실패(위, 후속).
- security-reviewer: `No security blockers`, 발견 없음. 잔여 위험(아래 "후속 작업").
- db-reviewer: `No DB blockers`. LOW 2건: 0004 롤백 선행 조건 문구(code F1과 같은 항목, 수정 완료), `loadSource` 접두 쿼리가 DB에서는 여전히 문서 전체 텍스트를 정렬한다(후속, 선택).
- 수정 사이클 1회(한도 5회 중), debugger 호출 없음, 같은 실패의 연속 재발 없음.

### 커밋

이슈 #47. GitHub flow(`kiyoung92/dart-rag`: feature → develop 스쿼시, develop → main 병합 커밋). PR 번호와 커밋 해시는 GitHub에서 확인한다.

### 후속 작업

- Phase 2(사업보고서 Q&A, pgvector) 계획.
- 사용자 수동 확인: G3, 상업적 사용 FAQ(G10 잔여), `ANTHROPIC_SERVER_FALLBACKS`를 켜기 전 클라우드 LLM(Anthropic/OpenAI) 실호출 확인.
- 이월 LOW: 간헐적 a11y E2E(공시 상세/관리자, 읽음 처리 갱신 대기), `persistExtraction` JSDoc, `loadSource`의 DB 내 전체 텍스트 정렬, `getAlerts`의 중복 `EXISTS` 서브쿼리(약 20 ms), 합성 센티널 문자열이 공개 비밀 스캐너에 오탐될 수 있음. 상세는 [프로젝트 현황](../PROJECT_STATUS.md)의 "M6에서 이월".

## M6 이월 정리 (2026-12-10, 이슈 #50)

상태: 완료. 마이그레이션 없음, API/스키마/마크업 변경 없음, 새 의존성 없음. 롤백은 코드 되돌리기뿐이다. 브라우저 QA는 사용자에게 보이는 변경이 없어 불필요로 판정했다(`/settings`는 같은 값에서 같은 props를 그린다).

### 요구사항

M6 리뷰의 이월 LOW 6건 정리: 간헐적 a11y E2E, E2E 센티널 형식, `loadSource` DB 내 전체 텍스트 정렬, `getAlerts`의 중복 `EXISTS`, `/settings`의 불필요한 파이프라인 집계, 교착 스모크 테스트.

### 구현 계획

| 항목 | 담당 | 내용 |
| ---- | ---- | ---- |
| 1 a11y | test-engineer | `gotoCell`로 읽음 처리와 갱신이 끝난 뒤 axe 실행(규칙/임계값/`retries` 유지) |
| 2 센티널 | test-engineer | 실제 키 형식과 겹치지 않는 값으로 교체, 단위 가드 추가 |
| 3 `loadSource` | backend-developer | 좁은 행에서 누적 합 계산, `text`는 선택된 행만 PK 상관 서브쿼리로 읽기 |
| 4 `getAlerts` | backend-developer | `ALERT_ITEM_COLUMNS`(`true AS has_alert`), 피드/상세는 `FEED_ITEM_COLUMNS` 유지 |
| 5 `/settings` | backend-developer | `getMasterMarketStatus()`, `getStatus`도 `readMasterMarket` 재사용 |
| 6 교착 스모크 | test-engineer | 실제 `runDocumentFetch` × `sweepSummaries` 3단계 |

보안 리뷰 필요, DB 리뷰 필요, QA 불필요.

### 구현 내역

- `src/core/summaries/generate.ts`: `loadSource` 문단 쿼리를 좁은 창 서브쿼리 + `text` PK 조회로 변경(결과 열, 정렬, `maxChars` 보정, 반환 모양, 단일 문장 스냅샷 유지). JSDoc에 "이득은 정렬 폭이며 I/O가 아니다"를 명시.
- `src/server/queries/feed.ts`, `src/server/queries/alerts.ts`: 비공개 `FEED_ITEM_BASE_COLUMNS`, 동일 표현식의 `FEED_ITEM_COLUMNS`, 새 `ALERT_ITEM_COLUMNS`. `AlertDTO`는 `hasAlert`를 원래 매핑하지 않아 동일.
- `src/server/queries/status.ts`, `src/app/settings/page.tsx`: `MasterMarketStatus`, 비공개 `readMasterMarket`, 공개 `getMasterMarketStatus`. 관리자 전용 필드 없음.
- 테스트: [테스트 전략](../TESTING.md)의 "M6 이월 정리" 절 참고.
- API/데이터 변경 없음. `pnpm db:generate`는 "No schema changes, nothing to migrate".

`EXPLAIN` 근거(임시 DB `dart_api_explain_co`, `localhost:54339`, 이후 `DROP DATABASE ... WITH (FORCE)`, `dart_api`/`dart_api_test`는 건드리지 않음, 리터럴로 측정):

| 항목 | 이전 | 이후 |
| ---- | ---- | ---- |
| `getAlerts` 1페이지(알림 10만 행) | 21.4 ms, `hashed SubPlan → Seq Scan alert a0` | 0.32 ms, SubPlan 없음(unreadOnly 21.3 → 0.34 ms) |
| `loadSource` 넓은 문단(10k × 1216자, 기본 `work_mem`, `maxChars` 30000) | 정렬 external merge 디스크 12 MB, 47.7 ms | quicksort 931 kB, 14.4 ms |
| `loadSource` 좁은 문단(20k × 64자, `maxChars` 30000) | 19.5 ms | 17.7 ms(JIT 끔) / 25.5 ms(JIT 켬) |
| `loadSource` 좁은 문단, `maxChars` 5,000,000(거의 전부 선택) | 21.0 ms | 76–83 ms(PK 조회 증가, 비현실적 설정) |
| `/settings` 데이터 조회(20회 따뜻한 중앙값) | `getStatus` 17.19 ms | `getMasterMarketStatus` 1.19 ms |

첫 측정은 `PREPARE`가 `character(14)` 열을 `text`로 바꿔 PK 인덱스를 못 쓰는 무효 결과여서 폐기하고 리터럴로 다시 쟀다.

### 검증 이력

#### 1회차

- test-engineer: `Sufficient automated evidence`. 단위 1241(53개 파일), 통합 1669(72개 파일), E2E 632 두 번 통과, `a11y.spec` 데스크톱 ×20(80), 모바일 ×10(40) 통과, `typecheck`/`lint`/`format:check`/`build`/`build:worker` 통과, `db:generate` 변경 없음, 교착 스모크 ×4 통과. 새 가드를 옛 프로덕션 코드로 돌려 확인(계획 가드 2개는 옛 코드에서 실패, 동등성/DTO 고정은 통과). 실패 없음(작성 중 자체 테스트 결함 몇 건은 수정).
- code-reviewer: `No blocking findings`. LOW 1: `gotoCell`의 `refreshDone`은 응답 헤더 도착 시 풀리므로 `networkidle` 대기가 약할 수 있음. **메인 세션이 수정**: `(await refreshDone).finished()`로 갱신 응답 본문까지 기다리게 했고 `a11y.spec` ×3 재실행 24/24 통과.
- security-reviewer: `No security blockers`(발견 없음). 데이터 노출 변화 없음, SQL 바인딩 유지, 새 센티널은 비밀 형식 아님(Slack 값은 `.invalid`라 실수로 외부 전송될 위험도 줄었음), 의존성 변경 없음. 잔여: 누설 스캔은 대소문자 구분 부분 문자열 일치(기존과 동일).
- db-reviewer: `No DB blockers`. LOW 1(수용, 정보성): `LLM_MAX_INPUT_CHARS`가 매우 크고 문단이 짧을 때 `loadSource`가 더 느려질 수 있음(최악 약 60 ms 추가, 워커 전용, 작업당 1회). 선택 후속: 상한 설정.
- 수정 사이클 0회(리뷰 LOW는 메인 세션이 직접 수정), debugger 없음.

### 환경 작업 (2026-12-10)

개발 DB `dart_api` 백업(`dart_api`와 `dart_api_test`의 `pg_dump`, git 무시 대상 `spikes-output/`)을 `~/Downloads/dart-api-backup-20261210/`에 저장했고, 프로젝트의 `spikes-output/`을 제거했으며, `dart_api`에 `0006`을 적용했다(마이그레이션 행 7개, 새 인덱스 2개 존재).

### 커밋

이슈 #50. GitHub flow(feature → develop 스쿼시, `Refs #50`). PR 번호와 커밋 해시는 GitHub에서 확인한다.

### 후속 작업

- 선택: `LLM_MAX_INPUT_CHARS` 상한, `src/core/documents/fetch.ts`의 `persistExtraction` JSDoc 정리(code F2, 이슈 #50 범위 밖), 외부 비밀 스캐너 허용 목록(공개 전).
- a11y 간헐 실패의 근본 원인은 증명되지 않았다. 재발 시 제품 결함으로 취급한다.
- Phase 2(이슈 #51, P2-M0 스파이크 #52).

## 커밋

M0: `9d828f0` (문서 `ab2acd6`).

M1: `d39520a`.

M2: bb10205.

M3: `8cd77c5`.

관심 회사 전환(2026-12-03): `e80468a`.

하드닝 배치(2026-12-03): `38bdae0`.

M4(2026-12-05): `2b83b9b`.

M5(2026-12-09): GitHub PR #41(develop squash `b694f6d`), #42(main 병합 `993444e`), 이슈 #43.

M6(2026-12-10): 이슈 #47(PR 번호와 해시는 GitHub에서 확인).

## 후속 작업

M2 이월(상세는 [프로젝트 현황](../PROJECT_STATUS.md)): 시장 배치 커서가 halt/5회 연속 실패 중단 시에도 전진, `market_sync` 상태를 Phase A 직후와 양보 체크포인트에 저장, 피드 폼 `autoComplete="off"`, 미해소 상장사 부분 인덱스, `jobs (dedupe_key,id)` 종료 상태 부분 인덱스(M5 무렵), 피드 건수 LATERAL `EXPLAIN`, 공개 페이지 요청 제한(노출 전), axe E2E(M6).

M3 이월(수용된 LOW, 상세는 [프로젝트 현황](../PROJECT_STATUS.md)): 감사 로그 `from` 경쟁(단일 관리자), 연결 테스트 요청 제한은 dedupe뿐, AES와 `keyId` HMAC이 같은 키(이후 HKDF), side 레인 claim `maxLease` 10분 창, 문자열 연결 동적 import는 린트가 못 잡음(`core/llm`은 런타임 가드가 보완), 웹에 의도적으로 넣은 복호화 코드는 공유 키라 항상 동작(공개 배포 전 X25519 + 프로세스별 env/DB 역할 재검토, ADR-032), E2E 공유 `expectResultDialog` 포커스 안정화 경쟁 헬퍼, S5 스파이크(LS13) 미실행, `APP_ENCRYPTION_KEY` 없음 UI는 QA로만 검증.

대체됨 (2026-12-05, 위 "M4" 절): ~~다음: M4 알림 자격/알림함/Slack.~~ 현재 다음은 M5. S5 실행(로컬 Ollama `qwen3:8b`, `llama3.1:8b`, `exaone3.5:7.8b`, `qwen2.5:7b`, 임베딩 `bge-m3` 사용 가능).

M1 이월이던 항목 중 M2에서 해결된 것: 백필 핸들러, `corp_cls` 업서트, 빈 `stock_code` NULL, 피드 LEFT JOIN, `clearExpiredDartHalt` 연결, 반개구간 쿼리, 콤보박스 마우스 클릭 E2E, 러너 `loop_error`/워커 SIGTERM 테스트.

(기록, M1 시점 이월 목록):

- `backfill.company` 핸들러 구현(M1에서 enqueue된 작업이 처리됨. `running`/`paused_cap` 상태를 회귀시키지 않을 것)
- `list.json` 항목으로 `corp.corp_cls` 업서트(비회원 회사의 시장 구분은 계속 unknown; 제품 결정 사용자 확인 대기)
- 빈 `stock_code`를 NULL로 정규화, 피드 쿼리는 LEFT JOIN 또는 `filing.corp_name`
- `clearExpiredDartHalt`를 스케줄러에 연결, "t 시점 활성" 쿼리는 반개구간
- 콤보박스 옵션 마우스 클릭 E2E
- M4: 요약 재생성 시 `citation` 명시 삭제, `llm_call`은 `pending` 먼저 삽입(ADR-020)
- 공개 노출 전: 로그인 엔드포인트에 IP 허용 목록 또는 MFA(ADR-023)

M0 시점 후속 작업:

- 사용자: `OPENDART_API_KEY` 제공(스파이크 S1–S3), 선택적으로 LLM 키 또는 Ollama 선택(S5)
- 사용자: 이용약관(G10) 확인, G3, G11 수동 확인
- 스파이크 결과 기록 후 분류 규칙/추출기 태그/쿼터 초기화 시각 조정
- 종속회사 변형 실제 문자열 확인(S2 이후, ADR-010)

## 미해결 질문

- G8, G9, G12, G13, G15는 미해결이다(정의는 `PROJECT_CONTEXT.md` 참고).

AC 전체 문구는 product-analyst의 승인된 인수 기준(2026-12-01 반영)이다.
