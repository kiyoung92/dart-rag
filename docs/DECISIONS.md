# 의사결정 기록

최종 수정: 2026-12-17

## ADR-001: TypeScript 중심 스택 (Python은 Phase 3 한정 가능)

- 날짜: 2026-12-01
- 상태: 유효
- 배경: OpenDART 기반 웹 앱을 FDE 포트폴리오로 제작. 웹 UI, 워커, 계약(DTO)을 한 언어로 유지할 필요.
- 결정: 웹/워커/도메인 모두 TypeScript(Node 24, Next.js). Python 워커는 Phase 3 계정 정규화에 한해 추후 도입 가능.
- 검토한 대안: Python 중심(FastAPI 등) 스택.
- 선택 이유: 사용자 결정. 단일 언어로 타입 계약을 공유하고 단일 패키지로 운영 부담을 줄임. Python은 정규화 같은 데이터 처리 작업에만 가치가 있다고 판단.
- 영향: 워커도 TypeScript(`src/worker/main.ts`). Phase 3 Python 워커는 문서화된 SQL 큐 프로토콜로 `fin.*` 큐만 소비(ADR-007).

## ADR-002: IR 팀 페르소나

- 날짜: 2026-12-01
- 상태: 대체됨 (2026-12-03, [ADR-033](#adr-033-관심-회사-단일-목록-전환))
- 배경: 대상 사용자를 정해야 기능 우선순위를 정할 수 있음.
- 결정: 한국 상장사 IR 팀(우리 회사 1곳 + 경쟁사 0~10곳)을 페르소나로 한다.
- 검토한 대안: 일반 투자자, 스타트업 분석가.
- 선택 이유: 사용자 결정. 공시 모니터링, 경쟁사 비교, 지분 추적이 IR 업무와 직접 대응.
- 영향: 워크스페이스 모델(`our` 1 + `peer` ≤10), 대량보유 알림은 우리 회사 대상만(경쟁사는 피드에만).
- 대체 메모(2026-12-03): 페르소나와 `our`/`peer` 모델은 ADR-033으로 대체되었다. 이력 보존을 위해 위 본문은 수정하지 않는다.

## ADR-003: 스타트업 데이터 제외

- 날짜: 2026-12-01
- 상태: 유효
- 배경: Innoforest 류 서비스는 국민연금 고용, 투자 라운드, 특허 등 스타트업 데이터를 다룸.
- 결정: 해당 데이터는 범위에서 제외하고 OpenDART 공시 데이터에 집중한다.
- 검토한 대안: 스타트업 데이터 소스 병행 연동.
- 선택 이유: 사용자 결정. 상장사 IR 페르소나(ADR-002)와 OpenDART 단일 소스로 범위를 좁힘.
- 영향: 외부 연동은 OpenDART, LLM, Slack으로 한정.

## ADR-004: LLM 제공자 중립 설계

- 날짜: 2026-12-01
- 상태: 유효
- 배경: 비용/프라이버시/품질에 따라 로컬 모델과 클라우드 모델을 선택하고 싶음.
- 결정: `src/core/summaries/provider.ts`의 공통 인터페이스 아래 Ollama(로컬), Anthropic Claude(기본 모델 `claude-opus-5-5`), OpenAI 어댑터를 `LLM_PROVIDER`로 선택. 인용문 검증은 제공자와 무관하게 자체 코드(`validate.ts`)에서 수행. 요약은 rcept_no당 최대 1회 호출, 일일 상한(`LLM_DAILY_CAP`).
- 검토한 대안: 단일 제공자 고정, 제공자 네이티브 인용 기능 사용.
- 선택 이유: 사용자 결정. 제공자 간 일관된 검증 보장, 모델이 바뀌어도 정확성이 제공자 측 스키마 강제에 의존하지 않음. 프롬프트 인젝션 방어(강제 JSON 스키마, 엄격한 인용 검증, 텍스트로만 렌더링).
- 영향: Anthropic 요청 형태 제약(assistant prefill 금지, `thinking` 비활성/`budget_tokens` 금지, `refusal` 우선 확인)을 단위 테스트로 고정. 요청 형태 조합은 스파이크 S5로 확인 필요. 요약 실패는 자동 재시도하지 않음.

## ADR-005: 로컬 우선, 웹과 워커 분리, 외부 호출은 워커만

- 날짜: 2026-12-01
- 상태: 유효
- 배경: 포트폴리오 데모를 로컬에서 재현 가능해야 하고, 방문자 행동이 OpenDART/LLM 호출을 유발하면 안 됨.
- 결정: Docker Compose Postgres로 로컬 우선 운영. 웹과 워커는 별도 프로세스. 외부 호출(OpenDART, LLM, Slack)은 워커만 수행하며 웹 env 스키마에는 해당 키가 없다. 관리자 동작은 job을 enqueue만 한다. Ollama는 macOS 네이티브 실행 권장(compose 밖).
- 검토한 대안: 웹 프로세스 내 호출, 서버리스 배포.
- 선택 이유: 사용자 결정(로컬 우선, 프로세스 분리). 구조적으로 AC27(방문자 동작이 외부 호출 유발 안 함)과 AC30(키 노출 최소화)을 충족.
- 영향: 요약/알림이 알림 생성을 막지 않음(별도 레인). 배포 구조는 미확정.

## ADR-006: 자체 구현 Postgres `jobs` 테이블 (pg-boss 미사용)

- 날짜: 2026-12-01
- 상태: 유효
- 배경: 작업 큐 필요. 사용자가 계획의 미해결 결정에서 권장안 승인.
- 결정: `FOR UPDATE SKIP LOCKED`, lease, dedupe key, run_after, attempts를 갖는 자체 `jobs` 테이블 사용.
- 검토한 대안: `pg-boss`(성숙한 재시도/크론, 단 내부 스키마가 버전별로 변하고 비Node 소비자에 불편, 의존성 추가).
- 선택 이유: 의존성 0, 문서화된 SQL 프로토콜로 Python 워커가 소비 가능, filing/alert 삽입과 같은 트랜잭션에서 enqueue(아웃박스, AC7/AC19/AC33 보장), 주입 가능한 시계로 결정적 테스트. 비용은 약 150 LOC 유지보수.
- 영향: lease 만료 회수(reaping)를 스케줄러가 담당.

## ADR-007: OpenDART 호출은 TS 워커가 전담, Python은 정규화만

- 날짜: 2026-12-01
- 상태: 유효
- 배경: Phase 3에서 Python 도입 가능성. 계획의 미해결 결정에서 권장안 승인.
- 결정: TS 워커가 키, 원장(ledger), 예산, halt를 단독 소유하고 `fnlttSinglAcntAll` 원본 JSON을 `fin_raw_statement`에 저장 후 `fin.normalize`를 enqueue. Python 워커는 `fin.*` 큐만 claim하여 정규화 결과를 기록.
- 검토한 대안: Python이 OpenDART를 직접 호출(가드/원장/halt 규칙을 재구현해야 함).
- 선택 이유: 키/원장/예산/halt의 단일 소유자.
- 영향: TS 러너는 명시적 큐 목록만 claim.
- 대체됨 (2026-12-16, [ADR-103](DECISIONS.md)): ~~`fin_raw_statement` 저장 후 `fin.normalize`를 enqueue하고 Python 워커가 정규화~~ Python 없음([ADR-090](DECISIONS.md))이 확정되어 TS 워커가 같은 트랜잭션에서 정규화하고 `fin_raw_statement`는 보관용이다. 키·원장·예산·중단의 단일 소유자는 그대로 유효하다.

## ADR-008: 운영 의존성 승인 목록과 Drizzle 선택

- 날짜: 2026-12-01
- 상태: 유효
- 배경: 신규 운영 의존성은 사용자 승인이 필요.
- 결정: `next`, `react`, `react-dom`, `drizzle-orm`, `pg`, `zod`, `fflate`, `htmlparser2`, `@anthropic-ai/sdk`, `openai`, `server-only` 승인. Ollama는 npm 패키지 대신 fetch 사용.
- 검토한 대안: Prisma(무거운 클라이언트/엔진, 부분 인덱스 지원 약함), `ollama` npm 패키지(기능상 이득 없음).
- 선택 이유: 사용자 승인(권장안). 부분/표현식 인덱스와 SQL 마이그레이션이 일급 지원.
- 영향: 새 운영 의존성 추가 시 별도 승인 필요.

## ADR-009: LLM 요약 단일 시도 및 한도 초과 비재큐

- 날짜: 2026-12-01
- 상태: 유효
- 배경: AC22(rcept_no당 LLM 호출 ≤1) 엄격성 결정.
- 결정: 요약은 1회 시도. 전송 실패는 `failed`(자동/방문자 재시도 없음). `cap_exceeded`도 다음 날 자동 재큐하지 않음. DB에서 `llm_call` 부분 유니크 인덱스로 강제.
- 검토한 대안: 응답을 못 받은 경우 최대 2회 재시도(친화적이나 AC22 약화), 다음 날 자동 재큐.
- 선택 이유: 사용자 승인(권장안). 비용 예측 가능성.
- 영향: 실패한 요약은 UI에서 상태로 표시.

## ADR-010: 종속회사 변형 공시 분류, 우리 회사 교체 정책, 스키마 일괄 생성

- 날짜: 2026-12-01
- 상태: 유효 (결정 2번 "우리 회사 교체 시 409 `is_current_peer`"는 대체됨, 2026-12-03, [ADR-033](#adr-033-관심-회사-단일-목록-전환)). 1번과 3번은 유효.
- 배경: 계획의 나머지 미해결 결정에 대한 사용자 승인(권장안).
- 결정:
  1. 종속회사 변형(`...(종속회사의주요경영사항)`)은 같은 카테고리로 분류해 알림하고 "종속회사" 배지를 붙인다. 실제 문자열은 S2 이후 확인.
  2. 현재 경쟁사인 회사를 우리 회사로 교체하려 하면 409 `is_current_peer`로 거절한다.
  3. Phase 1의 모든 테이블을 M1 마이그레이션에서 생성한다.
- 검토한 대안: 종속회사 변형을 `기타`(피드 전용)로 분류 / 경쟁사를 원자적으로 승격 / 마일스톤별 마이그레이션.
- 선택 이유: 명시적이고 단순한 동작, 이후 마일스톤의 스키마 변경 최소화.
- 영향: 이후 단계는 테이블 추가 또는 nullable 컬럼 추가만(expand → migrate → contract). 로컬 롤백은 `docker compose down -v`.

## ADR-011: G7 — Phase 1은 `report_nm` 분류만 사용

- 날짜: 2026-12-01
- 상태: 유효
- 배경: DS005(주요사항보고서 36개 API)로 구조화 데이터를 가져올 수 있음.
- 결정: Phase 1은 `report_nm` 기반 규칙 분류만 사용하고 DS005 매핑은 Phase 3/4로 연기.
- 검토한 대안: DS005 API 병행 호출.
- 선택 이유: 호출량과 복잡도 절감, 알림 목적에는 보고서명으로 충분.
- 영향: 분류 규칙 표는 데이터 기반(`CLASSIFIER_VERSION`).

## ADR-012: 인증 — 단일 워크스페이스, 공개 열람, 단일 관리자

- 날짜: 2026-12-01
- 상태: 유효
- 배경: 포트폴리오 공개 데모와 수정 권한 분리 필요.
- 결정: 워크스페이스 1개를 공개 열람 가능하게 하고, 환경 변수 자격 증명 기반 관리자 1명만 수정. `scrypt` 해시 + DB 세션(해시만 저장), Route Handler에서 `requireAdmin`(401/403). 알림은 앱 내 + Slack Incoming Webhook(선택). 읽음 상태는 워크스페이스 단위.
- 검토한 대안: 인증 라이브러리, 다중 사용자.
- 선택 이유: 사용자 결정. 의존성 없음, 세션 폐기 가능.
- 영향: CSRF는 Origin/`Sec-Fetch-Site` 검사, CSP nonce를 `src/proxy.ts`에서 설정.

## ADR-013: stock_code는 영숫자 6자, 시장(corp_cls)은 list.json/company.json에서 취득

- 날짜: 2026-12-02
- 상태: 유효
- 배경: 스파이크 S1에서 `corpCode.xml`에 `corp_cls` 필드가 없고, `stock_code` 78건이 영숫자(예: `0001A0`)임을 확인([결과](research/2026-12-02-opendart-spikes.md)). 비상장사는 `stock_code`가 공백 1칸.
- 결정: `stock_code`는 trim 후 대문자화하여 `/^[0-9A-Z]{6}$/`로 검증하고, 비어 있으면 null. 시장(`corp_cls` Y/K/N/E)은 `list.json` 항목 또는 `company.json`에서 가져오며 `corpCode.xml`에서 유도하지 않는다.
- 검토한 대안: 6자리 숫자만 허용(상장사 78곳 누락), 시장 정보를 별도 소스에서 일괄 수집.
- 선택 이유: 실제 데이터와 일치. 추가 호출 없이 폴링 응답에서 시장을 얻는다.
- 영향: AC1 문구 변경("정확한 6자 영숫자 `stock_code`"). 검색의 숫자 전용 접두 검색 가정 수정 필요.

## ADR-014: report_nm 정규화와 접두/종속회사 분류 규칙

- 날짜: 2026-12-02
- 상태: 유효 (ADR-010의 "실제 문자열은 S2 이후 확인"을 구체화)
- 배경: S2에서 `report_nm`의 후행 공백 패딩(264/626건), 패딩 뒤 자유 텍스트 접미, 대괄호 접두, 종속회사 표기 변형을 확인.
- 결정:
  1. trim 후 내부 공백 연속을 하나로 줄이고, 자유 텍스트 접미는 별도 `detail`로 분리하며, 분류는 기본 이름(base name)으로 한다.
  2. 접두 `[기재정정]`, `[첨부정정]`, `[첨부추가]`, `[정정명령부과]`는 정정(`is_amendment`)으로 처리한다.
  3. 접두 `[발행조건확정]`, `[연장결정]`은 정정이 아니며 원문 접두를 저장하고 라벨로만 표시한다.
  4. `(종속회사의주요경영사항)`과 `(자회사의 주요경영사항)` 두 변형 모두 "종속회사" 배지로 매핑한다.
  5. 정정 판별에 `rm`을 사용하지 않는다.
- 검토한 대안: `rm` 플래그로 정정 판별(연결 플래그라 신뢰 불가), 접두 전부를 정정으로 취급.
- 선택 이유: 관찰된 데이터에 근거하며 오탐을 줄인다.
- 영향: 분류 규칙 표는 `CLASSIFIER_VERSION`으로 관리. 픽스처는 S2 수집 예시(70개 기본 이름)를 사용.

## ADR-015: 신규 공시 014는 백오프 재시도 후 "원문 없음"

- 날짜: 2026-12-02
- 상태: 유효
- 배경: S3에서 `list.json`에는 있으나 `document.xml`이 014를 반환한 신규 공시(접수 후 24시간 미만)를 확인. 원문 제공이 목록보다 늦다.
- 결정: 접수 후 24시간 미만 공시의 014는 10분, 30분, 2시간, 6시간, 24시간 백오프로 재시도하고, 모두 실패하면 최종 "원문 없음"으로 한다. 24시간 이상 된 공시의 014는 즉시 최종 처리한다.
- 검토한 대안: 014 즉시 최종 처리(신규 공시의 요약 누락), 무기한 재시도.
- 선택 이유: 일시적 지연과 영구 부재를 구분하면서 호출량을 제한.
- 영향: AC24 구체화. 기존 `DOCUMENT_NOT_FOUND_RETRY_MIN` 기본값(`10,60,240`)은 M4에서 조정 필요. 알림과 DART 링크는 재시도 중에도 유지.

## ADR-016: rcept_dt는 rcept_no에서 유도하지 않는다

- 날짜: 2026-12-02
- 상태: 유효
- 배경: S2에서 `rcept_no` 날짜 접두와 `rcept_dt`가 4/626건에서 1–4일 차이(시간 외/휴일 접수). 같은 날 내 API 정렬도 `rcept_no` 내림차순이 엄격하지 않음.
- 결정: `rcept_dt`는 항상 API 응답 값을 사용하고 `rcept_no`에서 계산하지 않는다. 조회 기간(lookback)도 `rcept_dt` 기준. 정렬은 API 순서에 의존하지 않고 `rcept_dt DESC, rcept_no DESC`로 자체 수행.
- 검토한 대안: `rcept_no` 접두를 날짜로 사용.
- 선택 이유: 실제 데이터에서 불일치가 확인됨.
- 영향: 폴링/백필 창 계산과 피드 정렬(AC25)에 적용.

## ADR-017: 문서 디코딩은 유효한 UTF-8 우선, 추출기는 대소문자 무시

- 날짜: 2026-12-02
- 상태: 유효
- 배경: S3에서 `<meta charset=euc-kr>`를 선언했지만 실제로 유효한 UTF-8인 HTML 문서와, 대문자 DART XML과 소문자 HTML이 섞인 태그 집합을 확인.
- 결정: 바이트가 유효한 UTF-8이면 선언된 charset과 무관하게 UTF-8로 디코딩하고, 실패할 때만 EUC-KR로 폴백한다. 추출기는 태그를 대소문자 무시로 처리하고 `STYLE`/`head`/`meta`/`IMAGE` 내용은 건너뛰며 `TE`는 `TD`처럼 취급한다. 오류 응답은 본문이 ZIP이 아닐 때 XML(`<result><status>`)로 파싱한다.
- 검토한 대안: 선언된 charset 신뢰(깨진 텍스트 발생).
- 선택 이유: 관찰된 실제 데이터와 일치.
- 영향: `EXTRACTOR_VERSION`으로 관리. 사업보고서는 엔트리 2개이므로 모든 엔트리를 처리.

## ADR-018: G5 해결 — 회사별 폴링으로 제3자 5% 보고서 포착

- 날짜: 2026-12-02
- 상태: 유효
- 배경: S2에서 제3자 5% 대량보유 보고서가 발행사 `corp_code`로 조회되고 `flr_nm`에 보고자가 표시됨을 확인. `corp_code` 없는 `pblntf_ty=D` 3개월 조회는 6,874건(69페이지)으로 비용이 큼.
- 결정: 회사별 폴링만 사용하고 `corp_code` 없는 `pblntf_ty=D` 추가 폴링 폴백은 구현하지 않는다.
- 검토한 대안: 폴백 폴링 병행.
- 선택 이유: 호출량 절감, 폴백이 불필요함이 확인됨.
- 영향: 기능 기록의 G5 위험 항목 폐기. 보고자는 `flr_nm`으로 표시.


## ADR-019: M1 스키마 구현 편차 (계획 대비)

- 날짜: 2026-12-02
- 상태: 유효 (우리 회사 부분 유니크 항목은 대체됨, 2026-12-03, [ADR-033](#adr-033-관심-회사-단일-목록-전환): `workspace_member_active_our_uq`는 `0004`에서 삭제)
- 배경: M1에서 `drizzle/0002_phase1_schema.sql`(20개 테이블)을 구현하며 승인된 계획과 다르게 확정한 항목이 생겼다. 0002는 미커밋 상태에서 리뷰 수정 반영을 위해 제자리 재생성했다(0000/0001은 그대로).
- 결정:
  - `workspace_member` 체크는 `effective_to >= effective_from`(계획은 `>`). 같은 시각에 추가 후 제거되는 경우(동일 트랜잭션 시각)를 허용하기 위함.
  - 우리 회사 부분 유니크는 `(role) WHERE role='our' AND effective_to IS NULL`(계획은 `((true))` 식). Drizzle이 식 인덱스를 표현하기 어렵고 동일한 효과를 낸다.
  - `alert_unread_idx`는 `(created_at DESC) WHERE read_at IS NULL`(계획은 `(read_at) WHERE read_at IS NULL`). 미읽음 목록 정렬에 직접 쓰인다.
  - `filing.corp_code`에는 FK를 두지 않는다. 마스터에서 사라진 회사의 공시도 보존하고 마스터 동기화 순서에 의존하지 않기 위함. 피드 쿼리는 `corp`에 LEFT JOIN하거나 `filing.corp_name`을 사용한다.
  - `api_call_ledger.purpose`는 DB CHECK 없이 코드(TS 유니온)에서 검증한다. ADR-010에 따라 이후 Phase가 용도를 추가해도 마이그레이션이 필요 없게 한다. `llm_call.purpose`도 닫힌 enum CHECK를 두지 않는다.
  - `filing.stock_code`는 `char(6)` nullable이며 `corp`와 동일한 CHECK(`^[0-9A-Z]{6}$`)를 가진다. `filing.corp_cls`는 `Y/K/N/E` CHECK. M2 수집은 빈 문자열/공백 `stock_code`를 NULL로 정규화해야 한다.
  - `corp.last_seen_at`의 의미는 "마지막으로 변경된 시각"이다(마스터 동기화가 `IS DISTINCT FROM`으로 변경된 행만 갱신하므로 "마지막으로 본 시각"이 아니다).
  - 추가 인덱스: `login_attempt_failed_time_idx`(`attempted_at` WHERE `success=false`), `filing_first_seen_poll_run_idx`(`first_seen_poll_run_id`).
- 검토한 대안: 계획대로 구현(위 항목 각각의 구현 난이도/운영 부작용 때문에 기각), `purpose` 닫힌 CHECK(후속 Phase에서 contract 마이그레이션 필요).
- 선택 이유: 구현 가능성, 후속 Phase 확장 비용 최소화(ADR-010), 리뷰(DB) 지적 반영.
- 영향: [데이터 모델](DATA_MODEL.md)에 구현 기준으로 기록. M2는 `corp_cls` 업서트와 `stock_code` 정규화를 구현해야 한다. "t 시점에 활성" 쿼리는 반개구간(`effective_from <= t AND (effective_to IS NULL OR t < effective_to)`)을 사용한다.

## ADR-020: llm_call 상태 집합과 M4 기록 규약

- 날짜: 2026-12-02
- 상태: 유효
- 배경: `llm_call`에 CHECK를 추가해야 했다(DB 리뷰).
- 결정: `status IN ('pending','succeeded','failed')`, 그리고 `purpose <> 'filing_summary' OR rcept_no IS NOT NULL`. M4 규약: 제공자 호출 전에 `pending` 행을 먼저 삽입(rcept_no 부분 유니크로 호출 ≤1 강제, AC22), 응답이 도착하면 출력 검증 실패와 무관하게 `succeeded`, 전송 오류(transport error)이면 `failed`로 갱신.
- 검토한 대안: 호출 후 삽입(유니크 보장 불가), 검증 실패를 `failed`로 기록(비용 발생 호출과 실패 구분 불가).
- 선택 이유: 호출 비용 계상과 일일 상한(AC22) 정확성.
- 영향: M4 `summary.generate` 구현이 이 순서를 지켜야 한다. 재생성 시 `citation`은 FK가 없으므로(제네릭 `owner_type/owner_id`) 명시적으로 삭제해야 한다.

## ADR-021: 세션 토큰 해시는 HMAC(SESSION_SECRET)

- 날짜: 2026-12-02
- 상태: 유효 (ADR-012 보완)
- 배경: 이전 설계는 DB에 `sha256(token)`만 저장. DB만 유출돼도 해시 오라클/사전 공격 여지를 줄이고자 키 있는 해시를 채택.
- 결정: `admin_session.token_hash = HMAC-SHA256(SESSION_SECRET, token)`(hex 64자). 토큰은 32바이트 랜덤. 로거는 세션 토큰 계열 키(복수형/접두 포함)를 마스킹한다.
- 검토한 대안: 단순 sha256.
- 선택 이유: 토큰이 고엔트로피라 실질 차이는 작지만 비용이 거의 없고 DB 단독 유출 시 검증 불가.
- 영향: `SESSION_SECRET`을 교체하면 모든 세션이 무효화된다(로그인 필요). 로그인 시도의 IP 해시도 같은 비밀로 해시한다.

## ADR-022: DART halt 기간

- 날짜: 2026-12-02
- 상태: 유효
- 배경: 계획은 `800` 유지보수 halt를 "다음 폴링 슬롯까지"로 모호하게 두었다.
- 결정: `020`(호출 한도 초과) halt는 다음 KST `DART_QUOTA_RESET_HOUR_KST`:00 + 5분까지(`now` 이후 처음 도래하는 시각). `800`(유지보수) halt는 10분. `010/011/012/901`은 `config_error`(만료 없음, 키 지문이 바뀌면 워커 시작 시 해제). `clearExpiredDartHalt`는 만료 시각이 있는 halt만 조건부 DELETE 한 문장으로 정리한다(`config_error`는 대상 아님).
- 검토한 대안: 800을 폴링 슬롯 경계까지 유지(슬롯이 60분이면 과도하게 길다).
- 선택 이유: 유지보수는 보통 짧고, 재시도해도 비용이 작다.
- 영향: M2는 `clearExpiredDartHalt`를 스케줄러 tick에 연결해야 한다(M1에서는 함수만 구현).

## ADR-023: 로그인 throttle과 TRUSTED_PROXY_HOPS

- 날짜: 2026-12-02
- 상태: 유효 (ADR-012 보완)
- 배경: `X-Forwarded-For`의 첫 항목을 신뢰하면 공격자가 임의 값으로 IP별 제한을 우회/오염시킬 수 있다(보안 리뷰 MEDIUM).
- 결정: 웹 env `TRUSTED_PROXY_HOPS`(정수 ≥0, 기본 0).
  - 0: `X-Forwarded-For`/`X-Real-IP`를 무시하고 상수 키 `direct`를 사용. IP별 제한 없이 전역 15분 100회 실패 상한만 적용.
  - N≥1: XFF를 `,`로 나눠 trim한 뒤 오른쪽에서 N번째 항목을 사용(`net.isIP` 검증, 실패 시 `unknown`). IP 해시당 15분 5회 실패 제한 + 전역 100회/15분.
  - 응답 429 `too_many_attempts` + `Retry-After`. 로그 `auth.login_throttled`에 `scope: 'ip' | 'global'` 기록.
  - 비상 해제: `pnpm auth:clear-throttle [--all]`(`scripts/clear-login-throttle.ts`). 워커 tick이 만료된 세션과 24시간 지난 로그인 시도를 삭제한다.
- 검토한 대안: 항상 XFF 신뢰(우회 가능), 항상 소켓 IP 사용(Next에서 신뢰성 있게 얻기 어려움), CAPTCHA/MFA(범위 밖).
- 선택 이유: 로컬 우선 환경에서는 프록시가 없으므로 안전한 기본값이 필요. `pnpm start`는 `127.0.0.1`에만 바인딩한다(`next start -H 127.0.0.1`).
- 영향/트레이드오프: 로그인 엔드포인트에 접근 가능한 공격자가 전역 상한(100회/15분)을 소진시켜 정상 관리자를 잠글 수 있다(DoS). 로컬 우선에서는 허용하고 break-glass 스크립트로 완화한다. **공개 노출 전에 IP 허용 목록 또는 MFA를 추가해야 한다.**

## ADR-024: 변경 요청 CSRF 헤더와 scrypt 검증 동시성 상한

- 날짜: 2026-12-02
- 상태: 유효 (ADR-012 보완)
- 배경: `Origin`/`Sec-Fetch-Site` 검사만으로는 브라우저가 아닌 클라이언트/구형 브라우저 경로에 방어가 얇다(보안 리뷰 LOW). scrypt 검증은 1회당 약 128 MiB를 쓴다.
- 결정: GET/HEAD가 아닌 모든 관리자 변경 라우트와 로그인/로그아웃은 `X-Requested-With: fetch` 헤더가 필수(없거나 교차 출처면 403 `forbidden`). 프론트 `api-client`가 모든 요청에 자동 첨부. scrypt 검증은 동시 2건으로 제한하고 초과 시 503 `server_busy`(`Retry-After: 5`).
- 검토한 대안: CSRF 토큰(상태 관리 필요), 대기 큐(메모리 상승).
- 선택 이유: 커스텀 헤더는 CORS 사전 요청이 필요하고 이 앱은 CORS를 허용하지 않는다. 단일 관리자 로컬 환경에서 동시성 상한은 충분하다.
- 영향: curl 등은 `-H 'X-Requested-With: fetch'`를 붙여야 한다(README에 기록). 부팅 시 `src/instrumentation.ts`가 웹 env(`ADMIN_PASSWORD_HASH` 형식 포함)를 검증하고 실패하면 값을 출력하지 않고 `process.exit(1)`로 종료한다. `src/proxy.ts`는 요청별 nonce CSP를 적용하고 `APP_BASE_URL`이 https이면 `Strict-Transport-Security: max-age=31536000`을 추가한다.

## ADR-025: 전체 상장사 시장(corp_cls) 일괄 갱신 배치 (`master.market_sync`)

- 날짜: 2026-12-02
- 상태: 유효 (ADR-013 보완)
- 배경: `corpCode.xml`에는 시장(`corp_cls`)이 없고(ADR-013), 회원이 아닌 상장사는 `list.json` 폴링 대상이 아니라 시장이 비어 있다. 사용자가 모든 상장사의 시장을 채우기로 결정했다(2026-12-02).
- 결정: 작업 `master.market_sync`를 추가한다.
  - Phase A: `corp_code` 없이 `list.json`을 `pblntf_ty=A`(정기공시)로 시장 전체 조회. 창은 89일 → 59일 → 29일 순으로 줄여 가며 재시도(corp_code 없는 조회의 최대 3개월 제한 대응). 항목에서 `corp_code`별 최신 `corp_cls`를 모아 `corp`에 `IS DISTINCT FROM` 배치 UPDATE(`corp`에 있는 회사만).
  - Phase B: Phase A 후에도 `corp_cls`가 NULL인 상장사(`stock_code IS NOT NULL`)를 `company.json`으로 한 건씩 조회. 실행당 `MARKET_SYNC_MAX_COMPANY_CALLS`(기본 1000)건까지, 커서 `phaseBCursor`(마지막 시도 `corp_code`)부터 이어서 처리.
  - 재시도 시 Phase A 생략: `phaseACompletedAt`이 `MARKET_SYNC_INTERVAL_DAYS` 이내이면 건너뜀.
  - 커서 목록을 모두 소진하면 해소 불가능한 회사가 남아 있어도 `success`로 종료한다(30분 재시도 루프 방지). 호출 한도에 도달해 `remainingUnknown > 0`이면 `partial`.
  - 스케줄: `master.sync` 성공 후 enqueue + 마지막 성공이 `MARKET_SYNC_INTERVAL_DAYS`(기본 7)보다 오래되면 스케줄러가 enqueue. 비성공 후 재시도 간격 30분. dedupe로 동시에 하나만 실행.
  - 관리자 라우트 `POST /api/admin/master/market-sync`(enqueue만, 202 `{jobId}`, 409 `already_running`).
  - 원장 `purpose`에 `market_sync` 추가(TS 유니온, DB CHECK 없음). 소프트 상한은 `market_sync`를 백필/문서처럼 차단하고 폴링은 우선한다. halt를 존중한다. `jobs.priority`는 −10(폴링 10)으로 폴링에 양보.
  - 실행 기록은 `system_state` 키 `market_sync`. 오류는 고정 코드 집합(`src/lib/market-sync-errors.ts`)과 한국어 라벨로 노출.
- 검토한 대안: (1) 회원 회사만 채우고 나머지는 "시장 미확인" 유지, (2) 전용 테이블, (3) Phase B 없이 Phase A만.
- 선택 이유: 마이그레이션 없이 기존 `corp`/`system_state`/원장으로 구현 가능하고, Phase A(약 수십 페이지)가 대부분을 채우며 Phase B가 잔여만 보충한다. 커서로 영구 해소 불가 회사가 나머지를 굶기지 않는다.
- 영향: 일일 호출 소비 증가(Phase B 최대 1,000건/실행). 이월: 커서는 halt(800/020) 및 5회 연속 실패 중단 시에도 전진(해당 회사는 다음 사이클 재시도), Phase A 직후/양보 체크포인트에서 상태 저장, 미해소 상장사용 부분 인덱스.

## ADR-026: 마일스톤 재번호와 M3(LLM 설정 UI) 신설

- 날짜: 2026-12-02
- 상태: 유효
- 배경: 사용자가 LLM 제공자/키/모델을 `.env`가 아니라 UI에서 설정하길 원한다(ADR-027).
- 결정: M2 = 수집 + 피드 + 시장 배치(기존 M2 확장), M3 = LLM 설정 UI(신규), M4 = 알림 + Slack(구 M3), M5 = 문서 + 요약(구 M4), M6 = 상태 페이지/하드닝/접근성(구 M5).
- 검토한 대안: LLM 설정을 구 M4(문서/요약)에 포함.
- 선택 이유: 요약 파이프라인 전에 제공자/키/모델 선택과 연결 테스트를 독립적으로 검증할 수 있다.
- 영향: 이전 문서의 "M3 알림", "M4 요약", "M5 상태" 표기는 새 번호로 바뀐다. ADR-020(요약 파이프라인 규약)은 M5에 적용한다.

## ADR-027: LLM 설정 UI와 API 키 암호화 저장 (M3 구현 완료)

- 날짜: 2026-12-02
- 상태: 유효 (M3에서 구현 완료, 구체 설계와 후속 결정은 [ADR-032](#adr-032-m3-llm-설정-구현-결정))
- 배경: 제공자 전환(Ollama/Claude/OpenAI)과 모델 선택을 UI에서 하려면 키를 앱이 저장해야 한다.
- 결정:
  - Ollama 텍스트 모델 선택 상자: 워커가 `/api/tags`(및 모델 상세의 capabilities)를 조회해 `completion` 지원 모델만 목록에 넣고 임베딩 전용 모델은 제외한 뒤 저장한다. 웹은 외부 호출을 하지 않고 저장된 목록만 읽는다. Claude/OpenAI는 선택 가능하게 하고 세부 모델은 이후에 추가.
  - API 키는 관리자 전용 UI에서 등록, 쓰기 전용(조회 시 마지막 4자만 표시), DB에 AES-256-GCM으로 암호화 저장하고 암호화 키 `APP_ENCRYPTION_KEY`는 `.env`에 둔다. 복호화는 워커에서만 수행. 연결 테스트도 워커가 수행.
  - OpenDART 키는 계속 `.env`(`OPENDART_API_KEY`).
- 검토한 대안: 모든 키를 `.env`에만 보관(UI 설정 불가), 평문 DB 저장.
- 선택 이유: 사용자 요구(UI 등록)를 충족하면서 DB 단독 유출 시 키를 보호하고 웹의 외부 호출 금지 원칙을 유지한다.
- 영향: 신규 env `APP_ENCRYPTION_KEY`와 설정 테이블(마이그레이션 `0003`). 로거/응답에서 키 마스킹 확대.
- 구현 결과(M3, 최종 설계):
  - 암호화: AES-256-GCM(`node:crypto`), IV 12바이트 랜덤, 태그 16바이트, AAD `dart-api:llm-api-key:v1:<provider>`(행 간 암호문 바꿔치기 방지), 봉인 버전 1, `keyId`(= HMAC-SHA256(key, `dart-api:llm-key-id:v1`)의 앞 16 hex). `APP_ENCRYPTION_KEY`는 base64(32바이트) 또는 hex 64자이며 웹/워커 env 스키마 모두에 선택 항목으로 존재한다(형식이 틀리면 값 없이 변수명만 밝히는 부팅 오류).
  - 모듈 분리: `src/core/llm-settings/secret-box.ts`(암호화 전용, 웹 사용 가능), `src/core/llm/decrypt.ts`(`openApiKey`, 워커 전용). 설정 저장은 `src/core/llm-settings/repository.ts`.
  - 저장: `llm_settings`(활성 제공자 싱글턴), `llm_provider_config`(제공자별 모델/암호화 키/마지막 테스트 결과), `system_state` 키 `llm_ollama_models`. 자세한 내용은 [데이터 모델](DATA_MODEL.md).
  - 작업: side 레인의 `llm.models_refresh`, `llm.connection_test`(둘 다 `maxAttempts` 1). 평문 키는 `jobs` 페이로드에 들어가지 않는다(페이로드는 `{provider}` 또는 `{reason}`).
  - API: `/api/admin/llm/*` 7개 연산([API 명세](API.md)). Ollama 기본 URL은 env(`OLLAMA_BASE_URL`)로만 설정하며 UI/API로 바꿀 수 없다(SSRF 표면 제거, 워커의 Ollama 호출은 `redirect: 'error'`).
  - 방문자는 제공자와 모델만 읽기 전용으로 본다(키 상태/테스트 결과/콤보박스 없음). `mock`은 UI/API/DB에서 선택할 수 없다.

## ADR-028: Phase 3 경쟁사 재무 비교 계획 (대량 로드 + 필요 시 전체)

- 날짜: 2026-12-02
- 상태: 유효 (계획, Phase 3에서 구현)
- 배경: 사용자가 경쟁사 재무 비교 방식을 정했다.
- 결정: 전체 상장사의 주요계정을 `fnlttMultiAcnt`(호출당 `corp_code` 최대 100개, 기간당 약 41회 호출)로 일괄 적재하고, 전체 재무제표는 필요할 때만 조회한다. UI는 두 회사를 클릭해 비교하는 방식.
- 검토한 대안: 회원 회사만 조회, 전체 재무제표 일괄 적재.
- 선택 이유: 호출 수가 적고 임의의 두 회사 비교가 가능하다.
- 영향: Phase 3 설계 시 재확인(호출량, 계정 정규화).
- 보완 (2026-12-15): [ADR-086](#adr-086-phase-3-회사-간-재무-비교-제품-결정-d1d12)가 Phase 3 제품 결정 D1–D12로 이 계획을 구체화한다(5개 회계연도 연간, 관심 회사 전체 재무제표 선적재 등).

## ADR-029: 작업 결과 알림은 모달 ResultDialog, window.alert 금지

- 날짜: 2026-12-02
- 상태: 유효
- 배경: 사용자 요청. 동기화 버튼 결과가 화면 아래쪽 인라인 알림으로 표시되어 보이지 않고 포커스가 `BODY`로 이동했다(QA 발견).
- 결정: 사용자 동작의 결과(마스터/시장 동기화, 데모 시드, 우리 회사 지정, 경쟁사 추가/제거, 로그아웃 실패)는 `src/components/ui/ResultDialog.tsx`(네이티브 `<dialog>` + `showModal()`)로 표시한다. 제목/메시지, 자동 포커스되는 "확인" 버튼, Esc 닫기, 닫으면 트리거 버튼으로 포커스 복원, success/error/info는 텍스트로 구분. `window.alert/confirm/prompt` 금지. 인라인 유지: 로그인 필드/자격 오류, 배너, 빈 상태, `error.tsx`, 페이지 알림.
- 검토한 대안: 인라인 알림을 버튼 옆으로 이동, 토스트.
- 선택 이유: 위치/포커스 문제가 구조적으로 해소되고 접근성이 좋다.
- 영향: 신규 UI 동작은 같은 컴포넌트를 재사용한다.

## ADR-030: 피드 역할 필터와 이전 경쟁사

- 날짜: 2026-12-02
- 상태: 유효 (역할 필터 `role` 부분은 대체됨, 2026-12-03, [ADR-033](#adr-033-관심-회사-단일-목록-전환). "이전" 회사 포함 의미(`former=1`)와 반개구간 판정은 유지되며 라벨은 "이전 관심 회사")
- 배경: `role=peer`에 `former=1`을 더하면 이전 경쟁사를 포함할지 정의가 필요했다.
- 결정: `role=peer&former=1`은 종료된 경쟁사 공시도 포함한다(수용). 기본(`former` 없음)은 활성 회원만. 멤버십은 반개구간(`effective_from <= t AND (effective_to IS NULL OR t < effective_to)`)으로 판정한다.
- 검토한 대안: `role=peer`는 항상 활성만.
- 선택 이유: "이전 경쟁사 포함" 필터(AC5)의 직관과 일치.
- 영향: 피드 URL 계약(`role`, `former`) 유지.

## ADR-031: 자기주식은 결정 공시만 알림 카테고리

- 날짜: 2026-12-02
- 상태: 유효 (ADR-014 보완)
- 배경: M2 코드 리뷰에서 `treasury_stock`이 결과보고서까지 매칭해 노이즈가 된다는 지적. 제품 결정을 메인 세션이 내렸다.
- 결정: `treasury_stock` 알림 카테고리는 `자기주식취득결정`, `자기주식처분결정`, `자기주식취득신탁계약체결결정`, `자기주식취득신탁계약해지결정`(및 규칙에 있는 `자기주식소각결정`)만 해당. `자기주식취득결과보고서`/`자기주식처분결과보고서` 등 후속 공시는 `기타`(알림 없음). `CLASSIFIER_VERSION`은 1 유지(M2 미커밋 상태).
- 검토한 대안: 결과보고서도 포함.
- 선택 이유: 알림 노이즈 감소(IR 팀은 결정 공시가 중요).
- 영향: 분류 규칙 표(`src/core/classify/rules.ts`)와 AC10 픽스처에 반영. 또한 정규화는 대괄호 접두를 먼저 떼고 그 뒤 패딩을 분리한다(`[기재정정]  주요사항보고서(...)`가 기본명 빈 값이 되어 알림이 누락되던 문제 수정).

## ADR-032: M3 LLM 설정 구현 결정

- 날짜: 2026-12-02
- 상태: 유효 (ADR-027 보완)
- 배경: M3 구현 중 설정 우선순위, 부팅 검증, 한도 집계, 암호화 키 배치에 대한 결정이 필요했다. 보안 리뷰가 웹이 복호화 키를 가진다는 점을 반복해서 지적했다.
- 결정:
  - 우선순위: 활성 제공자, 모델, API 키 모두 DB 값이 env보다 우선하고 DB에 없을 때만 env(`LLM_PROVIDER`, `*_MODEL`, `*_API_KEY`)로 폴백한다. 활성 제공자 행의 `none`은 "명시적 비활성"이다.
  - 워커 부팅 검증 완화: 선택된 제공자의 키/모델 env가 없어도 워커는 부팅한다(`superRefine`에서 anthropic/openai/ollama 검사 제거, `mock` 게이트는 유지). 누락은 사용 시점에 `missing_key`/`missing_model`로 드러나고, 부팅 시 `llm.env_incomplete`(키 이름만)를 한 번 경고한다.
  - 연결 테스트와 모델 목록 갱신은 `llm_call` 행을 쓰지 않으므로 `LLM_DAILY_CAP`과 "오늘 LLM 호출" 수에 집계되지 않는다(`llm_call`은 요약 파이프라인 원장, ADR-020). 관리자 전용, 제공자별 dedupe, 출력 ≤16 토큰, `maxRetries: 0`, `maxAttempts: 1`로 비용을 제한한다.
  - 공유 대칭 키 수용: 웹과 워커가 같은 `APP_ENCRYPTION_KEY`를 가진다. 로컬 우선 단일 관리자 환경에서는 수용한다. 웹이 복호화하지 않는다는 보장은 암호학적이 아니라 규약 경계다: ESLint `no-restricted-imports`(`@/core/llm` 및 `/./`, `/../`, `//` 우회 경로, `createDecipheriv` 금지)와 정적 테스트(`tests/unit/server/no-outbound-static.test.ts`, `tests/unit/server/decrypt-boundary-lint.test.ts`)가 강제한다. 추가로 런타임 가드 `markWorkerProcess()`(`src/core/llm/runtime.ts`)를 `src/worker/main.ts`가 기동 직후 호출해야만 `openApiKey`가 동작하고, 아니면 고정 오류 `decrypt_not_allowed_outside_worker`를 던진다(env로 켤 수 없는 모듈 수준 플래그). 암호화는 DB 덤프/백업 유출로부터 키를 보호할 뿐 호스트나 `.env` 유출은 막지 못한다.
  - 공개 배포 전 재검토: X25519 ECDH + HKDF + AES-GCM(웹은 공개 키만, 워커가 개인 키 보유)과 프로세스별 env/DB 역할 분리를 도입한다. 같은 키를 AES와 `keyId` HMAC에 같이 쓰는 문제도 이때 HKDF로 분리한다.
  - 쓰기 정합성: 제공자 행 변경(모델/키)은 `revision`을 올리고 `last_test_*`를 비운다. 테스트 결과 기록은 `revision` 일치와 `last_test_job_id`의 job id 단조 증가 조건으로만 쓰며, 중단(abort)된 작업은 결과를 쓰지 않고 고정 오류 문구로 실패한다. `llm_ollama_models`도 job id 단조 가드를 둔다.
- 검토한 대안: 비대칭 하이브리드 봉인(X25519, 위 "재검토" 항목으로 보류), `llm_call`에 테스트 호출 기록, 부팅 시 키 필수 유지(UI 등록 키가 있어도 env 키를 강제하게 되므로 기각), `models.retrieve` 같은 무과금 연결 테스트(생성 가능 여부를 증명하지 못해 기각).
- 선택 이유: 단일 관리자 로컬 환경에서 구현 단순성을 유지하면서 경계를 다층(린트 + 정적 테스트 + 런타임 가드)으로 강제한다. 설정 우선순위가 단순하고 M2까지의 env 동작과 호환된다.
- 영향: M5 요약 생성은 `resolveProviderConfig`(DB > env)를 재사용한다. 웹 env는 `APP_ENCRYPTION_KEY`를 가지므로 ARCHITECTURE의 신뢰 경계 문구가 "웹은 복호화하지 않는다(규약)"로 바뀌었다. 위 대안 중 보류한 X25519 분리는 공개 노출 전 필수 검토 항목이다.

## ADR-033: 관심 회사 단일 목록 전환

- 날짜: 2026-12-03
- 상태: 유효 (ADR-002의 페르소나·모델 부분, ADR-010 결정 2번, ADR-019의 우리 회사 부분 유니크 항목, ADR-030의 역할 필터를 대체)
- 배경: 이 제품은 공개 저장소로, 누구나 자기 키로 로컬에서 실행한다. "우리 회사/경쟁사"라는 IR 팀 전제는 더 이상 맞지 않는다. 사용자가 계획을 승인했고 4개 결정(아래)을 내렸다.
- 결정:
  - 페르소나: 상장사 회사 집합을 추적하려는 누구나. 회사 사이에 역할 구분(`our`/`peer`)이 없고 모두 동등한 하나의 "관심 회사" 목록이다(Phase 3 비교는 임의의 두 회사).
  - 한도: 활성 관심 회사 최대 11곳(`MAX_WATCHED_COMPANIES`, 계약 상수 `WATCHLIST_LIMIT`). **추가 시에만** 검사하며(409 `watchlist_limit_reached`) 기존 행을 자동으로 제거하거나 줄이지 않는다. 최소 0곳. 기존 1+10 구성은 마이그레이션 후 11곳으로 그대로 남는다.
  - 대량보유(5%) 알림: 회사별 설정 `workspace_member.large_holding_alert`(기본 꺼짐). 다른 알림 카테고리는 관심 회사 전부에 대해 알린다. 설정 변경은 변경 이후 처리되는 공시부터 적용되며 기존 알림은 바뀌지 않는다.
  - 설정은 멤버십 행에 저장한다. 제외 후 재추가하면 새 행이므로 기본값(꺼짐)으로 돌아간다(별도 테이블 없음).
  - 마이그레이션 `0004_watchlist`: 컬럼 추가 → `role='our'` 행(종료된 이력 포함)은 `true`, `peer`는 `false`로 매핑 → `workspace_member.role`(+`workspace_member_role_chk`, `workspace_member_active_our_uq`)과 `alert.role_at_detection`(+`alert_role_chk`) 삭제. 행은 하나도 지우지 않는다. 전진 전용이며 1차 롤백은 `pg_dump` 복원 + 이전 커밋이다.
  - 라우트 교체: `POST /api/admin/workspace/companies`, `DELETE`/`PATCH /api/admin/workspace/companies/{corpCode}` 신설. `PUT .../our-company`, `POST .../peers`, `DELETE .../peers/{corpCode}`는 삭제(404). 우리 회사 교체(409 `is_current_peer` 등 역할 오류 코드 6개)는 사라진다.
  - 피드: 역할 필터 삭제(`?role=`은 무시되고 정규 URL 리다이렉트로 제거됨). 종료된 회사 라벨은 "이전 관심 회사"(`former=1`, 의미는 ADR-030 유지).
  - 데모 시드: 6개 회사(엘앤에프, 에코프로비엠, 포스코퓨처엠, 코스모신소재, 에코프로, LG화학) 모두 동등, 대량보유 알림 꺼짐.
- 사용자 결정(2026-12-03): (1) 신규 회사 대량보유 알림 기본 꺼짐, 마이그레이션은 `our`→켜짐/`peer`→꺼짐. (2) 재추가 시 기본값으로 초기화(멤버십 행에 저장, 추가 테이블 없음). (3) `role`, `role_at_detection` 컬럼과 제약/인덱스를 `0004`에서 삭제. (4) 데모 시드는 모두 기본값(꺼짐), "our" 없음.
- 검토한 대안: 신규 회사 기본 켜짐(대형주 5% 보고가 잦아 M4 알림/Slack 과다), 모든 행 꺼짐으로 이전(현재 주력 회사의 5% 알림이 조용히 사라짐), 역할 컬럼을 nullable로 유지(죽은 데이터가 남고 후속 contract 마이그레이션 필요), 회사 코드별 별도 설정 테이블(테이블/고아 행/조인 증가), 상한 초과 시 자동 정리(데이터 손실).
- 선택 이유: 공개 저장소 사용성(누구나 사용), 모델 단순화, 현재 동작 보존(`our`의 5% 알림 유지), 최소 변경.
- 영향: M4 알림/Slack 설계에서 알림 역할 라벨이 사라진다(`CreatedAlert`에 role 없음, AC9 수정). 이전 설계의 `is_current_peer` 등 오류 코드와 `FeedRole`/`ROLE_LABELS`/`PEER_LIMIT` 제거. 이전 코드와 새 스키마는 서로 호환되지 않으므로 업그레이드는 웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작 순서다(README "Upgrading to the watchlist model"). 롤백 SQL(수동, 손실 있음)은 [데이터 모델](DATA_MODEL.md). 한 번 삭제된 `alert.role_at_detection` 원본 값은 복구할 수 없다. 이월: 관리자 변경 라우트 요청 제한 없음, 설정 변경 감사 이력 없음.

## ADR-034: 관리자 감사 로그 테이블 `admin_audit_log`

- 날짜: 2026-12-03
- 상태: 유효
- 배경: 대량보유 알림 설정 변경은 로그 한 줄(`workspace.large_holding_alert_set`)만 남아 변경 이력을 조회하거나 보존할 수 없었다(관심 회사 전환에서 이월). 사용자가 추가 마이그레이션을 승인했다(하드닝 배치 D1).
- 결정:
  - 마이그레이션 `0005_audit_rate_limit`에서 순수 추가 테이블 `admin_audit_log`(`id`, `occurred_at`, `actor`, `action`, `target`, `detail jsonb`)를 만든다. FK는 두지 않는다(멤버십 이력보다 오래 남기기 위함).
  - `recordAdminAudit`가 변경과 **같은 트랜잭션**에서 쓴다. `setLargeHoldingAlert`는 워크스페이스 advisory lock 안에서 값이 실제로 바뀔 때만 1행을 쓴다(`detail = {memberId, from, to}`). 동일 값, 404, 롤백이면 쓰지 않는다.
  - 비밀값, IP, 세션 정보는 저장하지 않는다. 읽기 화면은 만들지 않는다.
  - `llm.active_provider_changed`를 이 테이블로 옮기는 작업은 이번에 하지 않는다(계획자 권고, 보류).
- 검토한 대안: 로그만 유지(조회/보존 불가), 멤버십 행에 변경 이력 컬럼 추가(재추가 시 새 행이라 이력이 끊김), 모든 관리자 동작을 한 번에 이전(범위 과대).
- 선택 이유: 같은 트랜잭션 쓰기로 "변경됨 ⇔ 기록됨"이 보장되고 순수 추가라 롤백과 업그레이드가 단순하다.
- 영향: [데이터 모델](DATA_MODEL.md) `admin_audit_log`. 이후 관리자 동작을 `ADMIN_AUDIT_ACTIONS`에 추가해 같은 테이블을 재사용한다. 롤백 시 감사 행이 사라진다.

## ADR-035: DB 기반 고정 창 요청 제한, fail closed, 마이그레이션 선행

- 날짜: 2026-12-03
- 상태: 유효
- 배경: 관리자 변경 라우트와 LLM 연결 테스트에 요청 제한이 없었다(관심 회사 전환·M3에서 이월). 사용자가 인메모리가 아닌 **DB 기반**을 선택했고(D2 = b), 기본값 60회/분과 10회/시간(제공자별)과 additive `rate_limited` 429를 수용했다(D3).
- 결정:
  - `rate_limit_bucket`(`0005`)에 버킷당 1행(`bucket`, `window_start`, `window_end`, `count`)을 둔다. `consumeRateLimit`은 단일 `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`으로 원자적으로 증가시킨다. 창이 끝났으면 그 자리에서 재시작하고, 아니면 `LEAST(count + 1, limit + 1)`로 상한을 둔다. 시간은 앱 시계 기준이다.
  - 버킷: 전역 `admin.mutation`(세션 무관, 기본 60/분, `ADMIN_MUTATION_RATE_LIMIT_PER_MIN`)과 `llm.connection_test:<provider>`(기본 10/시간, `LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR`). 버킷 키는 닫힌 TS 유니온이라 요청 입력으로 행이 생기지 않는다.
  - `requireAdmin`에서 401 → 403 → (GET/HEAD 제외) 429 순으로 판정한다. 연결 테스트 라우트는 제공자 404 뒤, enqueue 앞에서 제공자 버킷을 추가로 소비한다. 429는 `Retry-After`(≥1초)와 `Cache-Control: no-store`를 가진다.
  - **fail closed**: 카운터 문장이 실패하면 오류를 변환하지 않고 전파해 500이 되며 핸들러는 실행되지 않는다.
  - 워커 스케줄러 tick이 만료 행(`window_end <= now`)을 별도 try/catch로 삭제한다. 실패해도 폴링은 계속된다.
  - **마이그레이션 선행**: 새 코드는 `rate_limit_bucket`이 없으면 관리자 변경이 500이므로 새 코드 시작 전에 `pnpm db:migrate`를 실행한다(README "Upgrading to migration `0005_audit_rate_limit`").
  - 비상 해제: `DELETE FROM rate_limit_bucket;`.
- 검토한 대안: 프로세스 메모리 제한(재시작/다중 프로세스에서 무력, 사용자가 기각), 세션별 버킷(단일 관리자라 이점 적음), 슬라이딩 창/토큰 버킷(구현 복잡도 대비 이점 작음), 실패 시 허용(fail open, 제한 우회 가능).
- 선택 이유: 단일 DB가 이미 진실의 원천이고 웹과 워커 프로세스 사이에서 상태가 공유된다. 단일 문장이라 락 보유 시간이 짧다.
- 영향: 고정 창이라 경계에서 최대 2배 버스트가 가능하다(수용). 전역 버킷이라 유효한 관리자 세션 보유자가 최대 60초간 소진시킬 수 있다(수용, 비상 해제 문서화). 웹과 워커가 서로 다른 호스트면 시계 차이로 만료 삭제가 조금 이를 수 있다(현재 같은 호스트). 공개 페이지(피드 등)의 요청 제한은 여전히 없다. API 계약은 [API 명세](API.md), 스키마는 [데이터 모델](DATA_MODEL.md).

## ADR-036: 재추가 시 catch-up 백필 창

- 날짜: 2026-12-03
- 상태: 유효
- 배경: 관심 회사를 제외했다가 다시 추가하면 새 `workspace_member` 행이 생겨 매번 `BACKFILL_DAYS`(기본 90일) 전체 백필이 다시 돌았다(dedupe 키가 멤버십별). 사용자가 catch-up 창을 승인했다(D4 = a).
- 결정:
  - 창은 큐잉 시점이 아니라 `runBackfill`이 `running`을 claim한 직후 **실행 시점**에 `resolveBackfillWindow`로 정한다. 대기 중인 작업과 스케줄러 재개도 같은 규칙을 따른다. 페이로드와 상태는 바꾸지 않는다.
  - catch-up 조건(모두 만족): `company_poll_state.last_success_at`이 null이 아님, 같은 `corp_code`의 이전 멤버십이 있고 `id <> memberId`, `effective_to IS NOT NULL`, `backfill_status = 'done'`, `backfill_completed_at <= last_success_at`. 이때 `days = max(0, kstDaysBetween(last_success_at의 KST 날짜, 오늘)) + catchUpOverlapDays`이고 `days < BACKFILL_DAYS`이면 catch-up이다. 그 외는 전체 창(`backfill.full`).
  - `catchUpOverlapDays`는 워커가 `POLL_LOOKBACK_DAYS`(기본 7)로 넘긴다. 결과 `list.json` 창은 `bgn_de = KST(last_success_at) − catchUpOverlapDays`, `end_de = 오늘(KST)`.
  - `markCompanySuccess`는 목록 조회와 저장이 모두 성공한 뒤에만 `last_success_at`을 갱신하므로, 실패하거나 중단된 시도는 값을 바꾸지 않아 재시도가 같은 창을 다시 계산한다.
  - 로그: `backfill.catch_up {days, lastSuccessAt}` 또는 `backfill.full {days}`.
- 검토한 대안: 항상 전체 백필(호출량 낭비, 기존 동작), 멤버십 행에 마지막 커버 시각을 복사(스키마 변경), 큐잉 시점에 창 결정(대기 중 작업이 낡은 창을 사용).
- 선택 이유: 이미 존재하는 `last_success_at`만으로 "어디까지 확인했는가"를 판단할 수 있고 스키마 변경이 없다. 보수적 조건이라 모호하면 전체 백필로 돌아간다.
- 영향: 재추가가 OpenDART 호출을 줄인다. 폴링 사이에 제외된 멤버십(`backfill_completed_at > last_success_at`)은 전체 백필을 받는다(보수적, 의도). KST 자정을 넘기는 경계에서는 시작일이 하루 밀릴 수 있으나 `POLL_LOOKBACK_DAYS >= 1`이라 마지막 성공일은 여전히 포함된다. 재추가마다 새 백필 작업이 큐잉되는 점 자체는 그대로다(요청 제한이 완화).

## ADR-037: OpenDART 기준 URL은 https 또는 loopback, 응답 본문/ZIP 상한

- 날짜: 2026-12-03
- 상태: 유효
- 배경: 하드닝 배치의 사용자 승인 항목. `OPENDART_BASE_URL`에 평문 http를 허용하면 API 키가 평문으로 나갈 수 있고, 응답 본문과 ZIP 크기에 상한이 없어 메모리 소모 위험이 있었다.
- 결정:
  - `OPENDART_BASE_URL`은 `https:`여야 하고 `http:`는 호스트명이 정확히 `localhost`, `127.0.0.1`, `[::1]`일 때만 허용한다(로컬 가짜 서버 테스트용). `URL.canParse`로 파싱 실패를 거부 메시지로 바꾼다. 기본값은 그대로다. 오류 메시지에 값은 넣지 않는다.
  - OpenDART 응답 본문은 `readCappedBytes`로 읽는다: `Content-Length` 사전 검사 후 스트림 바이트 수를 센다(압축 해제 후 기준이라 gzip 폭탄도 막는다). 초과하면 리더를 취소하고 비재시도 `invalid_response`(`DartInvalidResponseError`)로 처리한다. 원장 행은 기존 경로로 그대로 기록된다. 상한: JSON 10 MiB, ZIP 100 MiB(`DART_RESPONSE_MAX_BYTES`).
  - 회사 코드 ZIP은 항목 수 64개 이하, 선언된 `.xml` 누적 크기 200 MiB 이하만 해제한다(`MAX_CORP_CODE_ZIP_ENTRIES`).
- 검토한 대안: http 전면 금지(로컬 테스트 서버 불가), 호스트 허용 목록(OpenDART 외 환경 불가), 상한 없음(기존).
- 선택 이유: 키 유출 경로를 막으면서 테스트 가능성을 유지한다. 상한은 정상 응답보다 충분히 크다.
- 영향: 기존 `.env`에 http 기준 URL이 있으면 워커가 부팅 시 검증 오류로 중단한다. 최대 메모리는 본문 상한의 약 2배(청크 복사). 상한을 넘는 정상 응답이 생기면 상수를 조정해야 한다.

## ADR-038: 개발 서버는 loopback에만 바인딩

- 날짜: 2026-12-03
- 상태: 유효
- 배경: 전체 프로젝트 보안 점검(`No security blockers`)의 F1(MEDIUM). `next dev` 기본 바인딩은 모든 인터페이스라 로컬 개발 서버가 LAN에 노출된다. 프로덕션 `pnpm start`는 이미 `next start -H 127.0.0.1`이다.
- 결정: `pnpm dev`를 `next dev -H 127.0.0.1`로 바꾼다. LAN 노출은 명시적 옵트인이며 README에 경고와 함께 방법을 둔다. `next.config.ts`에 `agentRules: false`를 두어 `next dev`가 저장소 루트에 `AGENTS.md`를 자동 생성하지 않게 한다(Next 16.4.6에서 유효한 옵션 확인).
- 검토한 대안: 기본 바인딩 유지(노출), 방화벽 안내만(강제 아님).
- 선택 이유: 비밀번호가 있는 관리자 UI를 기본값으로 LAN에 열지 않는다.
- 영향: `http://localhost:3000`과 `http://127.0.0.1:3000` 모두 열린다. 단 `APP_BASE_URL`과 origin이 다른 주소(예: `APP_BASE_URL=http://localhost:3000`일 때 `127.0.0.1:3000`)에서 변경 요청은 기존 Origin 검사로 403이 된다(QA 관찰 O1, 문서화된 설정과 일치하므로 결함으로 보지 않음).

## ADR-039: 선택형(opt-in) pre-commit 비밀 스캔 훅

- 날짜: 2026-12-03
- 상태: 유효
- 배경: 저장소가 공개로 전환된다(공개 저장소 준비). 실수로 비밀값을 커밋하는 것을 막을 보조 수단이 필요했다. 사용자가 추적되는 선택형 훅을 승인했다(D5 = B, 새 의존성 없음).
- 결정:
  - `.githooks/pre-commit`(POSIX sh, 실행 권한)를 추적한다. 활성화는 `git config core.hooksPath .githooks`(자동 설치 스크립트 없음).
  - 항상 차단: 스테이지된 `.env`/`.env.*`(`.env.example` 제외), 루트의 `*.sql`/`*.sql.gz`, `*.dump`, `*.pem`, `*.key`.
  - 내용 검사: `gitleaks`가 PATH에 있으면 `gitleaks protect --staged --redact --no-banner`, 없으면 내장 ERE 패턴(Anthropic/OpenAI 키, 실제 형태의 Slack 웹훅, PEM 개인 키 헤더, scrypt 해시 리터럴, 비밀 env 대입 줄)으로 추가된 줄을 검사한다. `example`이 들어간 줄은 건너뛴다. 출력은 파일 이름과 규칙 이름만이며 값은 절대 출력하지 않는다.
  - 전체 점검 F2/F3도 이 배치에서 해소했다: `.gitignore`에 루트 덤프/키 패턴(`/*.sql`, `/*.sql.gz`, `*.dump`, `backup-*.sql`, `*.pem`, `*.key`, `.claude/settings.local.json`)을 추가하고, README의 `pg_dump` 출력은 `$HOME`에 권한 600으로 두며, `docs/API.md` 로그인 예시는 레포 밖 `$HOME/login.json`을 쓴다.
- 검토한 대안: husky 등 의존성 도입(새 프로덕션/개발 의존성), CI만(커밋 전 차단 불가), 훅 없음.
- 선택 이유: 의존성 없이 옵트인으로 가장 흔한 실수를 막는다. 권고용이라 `--no-verify`로 우회할 수 있다.
- 영향: 내장 패턴은 **연결 문자열의 비밀번호를 탐지하지 않는다**(테스트 픽스처의 `postgres://dart:pw@…` 오탐 때문에 의도적으로 제외, gitleaks가 설치된 경우에만 탐지). 줄에 `example`이 있으면 통과하므로 실제 비밀이 그 줄에 섞이면 놓칠 수 있다. gitleaks 분기는 미설치로 미검증이며 신규 gitleaks에서 `protect`가 제거되면 훅이 실패한다(fail closed). 훅은 `set -f`가 없어 파일 이름의 glob 문자는 검사를 놓칠 수 있다(수용).

## ADR-040: Slack 전송은 개별 메시지 + 트랜잭션 아웃박스 + 최대 1회 상태 기계

- 날짜: 2026-12-04 (구현·검증 2026-12-05)
- 상태: 유효
- 배경: M4에서 알림을 Slack으로 보낸다. 사용자 결정(2026-12-04): D1 메시지에 회사명, 카테고리 라벨, 보고서명, 접수일, 정정 표시, DART 링크, 앱 공시 상세 링크(`APP_BASE_URL`)를 넣는다. D2 인박스에 들어가는 **모든** 알림을 묶음/요약 없이 한 건씩 보낸다(다운타임 뒤 폭주 포함). D8 결과를 알 수 없는 전송(무응답 등)은 절대 다시 보내지 않고 상태 페이지에 보여주며, M4 배포 전에 만들어진 알림은 Slack으로 보내지 않는다. AC33(최대 1회 전송)이 기준이다.
- 결정:
  - **아웃박스**: `onAlertCreated` 훅이 알림 INSERT와 같은 트랜잭션에서 `notification_delivery(pending)`와 `notify.slack` 작업을 만든다(웹훅이 없으면 `skipped`/`webhook_unset` 행만, 작업 없음). `poll.run`에만 연결한다. 행이 없는 알림(M4 이전)은 핸들러가 no-op이다. 스키마 마이그레이션과 새 의존성은 없다.
  - **상태 기계**: `pending`만 전송할 수 있다. 행 잠금 아래에서 `sending` + `attempts+1`을 POST **전에** 커밋하고, 이후 전이는 `status='sending' AND attempts=n`으로 펜싱한다. `sending` 재진입은 `unknown`/`lease_expired`로 바꾸고 보내지 않는다.
  - **분류**: 2xx → `sent`. 재시도 가능한 확정 실패(408, 429, 5xx, 3xx, 요청 전 연결/DNS/TLS 오류 허용 목록)는 `pending`으로 되돌려 지수 백오프(30초 ~ 10분, 429는 `Retry-After` 상한 10분)로 재시도하며 총 POST ≤ `1 + SLACK_MAX_RETRIES`(429도 예산에 포함), 소진 시 `failed`/`retries_exhausted`. 영구 4xx(400, 403, 404, 410 등)는 즉시 `failed`. 요청이 나갔을 수 있는 모든 경우(타임아웃, 중단, `ECONNRESET`, 알 수 없는 오류)는 `unknown`이며 다시 보내지 않는다. `failed`는 종결 상태다(ARCHITECTURE의 이전 "failed(≤3회 재시도)" 문구를 이렇게 해석한다).
  - **페이싱**: 프로세스당 하나의 페이서가 전송 사이를 1100ms 이상 벌린다(Slack 웹훅 약 1건/초 한도). 이미 끝난 알림을 다시 처리하는 no-op 실행은 슬롯을 쓰지 않는다. 다수 워커 프로세스에서는 페이서가 프로세스별이므로 429 처리가 보완한다.
  - **정리 스윕**: 스케줄러 tick(DART halt 중에도 실행)에서 15분 넘게 멈춘 `sending` → `unknown`, `pending` → `failed`/`job_exhausted`로 바꾼다(활성 `notify.slack` 작업이 있는 행은 제외).
  - **비밀 보호**: `last_error`는 고정 코드 어휘만 쓰고, 로그와 `jobs.last_error`는 URL, 원시 오류, 응답 본문을 담지 않는다. `redirect:'manual'`, 10초 타임아웃, 응답 본문 1 KiB 상한. `core/notifications`는 ESLint와 정적 테스트로 웹 코드에서 임포트할 수 없다.
  - `system_state['slack_notify']`로 워커가 사용 여부를 보고하고 상태 페이지가 표시한다(URL 미저장). 전역 배너는 없다.
- 검토한 대안: 알림 생성 후 별도 enqueue(두 쓰기 사이 유실 위험), 모호한 실패도 재시도(중복 전송 위험, AC33 위반), 묶음/다이제스트(사용자가 D2로 거부), 429를 재시도 예산에서 제외(별도 카운터 = 스키마 변경 필요), 영구 4xx도 예산까지 재시도(폐기된 웹훅을 계속 두드림), 전역 `slack_disabled` 배너(선택 기능이라 소음).
- 선택 이유: 중복 전송 방지(최대 1회)를 어떤 충돌 시점에서도 지키고, 알림의 앱 내 표시는 Slack 결과와 무관하게 유지한다. 모호한 경우 "전송되지 않았을 수도 있음"을 감수하고 상태 페이지에 드러낸다.
- 영향: 결과 불명 알림은 사람이 확인해야 한다(상태 페이지, "결과 불명(재전송 안 함)"). `APP_BASE_URL` 기본값이 `http://localhost:3000`이라 Slack 상세 링크는 로컬에서만 열린다. 재시도가 소진되면 마지막 HTTP/네트워크 코드가 `retries_exhausted`로 덮어쓰인다(경고 로그에만 남음). 공개 상태 페이지가 Slack 사용 여부와 최근 실패 최대 10건의 고정 코드 라벨을 방문자에게도 보여준다(보안 리뷰: 비밀 없음, 수용). 롤백은 코드 되돌리기뿐이다.

## ADR-041: 읽음 상태는 관리자 전용 단일 전역 상태, 배지는 관리자 전용 폴링

- 날짜: 2026-12-04 (구현·검증 2026-12-05)
- 상태: 유효
- 배경: M4 알림함과 공시 상세. 사용자 결정(2026-12-04): D3 읽음 상태는 단일 전역이며 관리자에게만 보이고, 관리자가 공시 상세를 열거나 "읽음"/"모두 읽음" 버튼을 누르면 읽음이 된다. D4 헤더 읽지 않음 배지는 60초마다 자동 갱신(개수 엔드포인트 필요)하며 읽음이 관리자 전용이므로 개수 엔드포인트와 배지도 관리자 전용이다. D5 `/filings/[rceptNo]`는 알림 대상이 아닌 저장된 공시 전체에서도 동작한다. D6 요약 섹션은 M5까지 숨긴다. D7 알림함은 최신순 50건씩 이전 관심 회사 알림을 포함하고 관리자 전용 "안 읽음만" 필터가 있다.
- 결정:
  - 공개 `GET /api/alerts/unread-count` 계획을 폐기하고 `GET /api/admin/alerts/unread-count`(관리자, GET이라 `admin.mutation`에 포함하지 않음)를 쓴다. `POST /api/admin/alerts/{id}/read`(204, 멱등)와 `POST /api/admin/alerts/read-all`(200 `{updated}`, 선택 `upToId`)을 추가한다. 변경 요청은 기존 401 → 403 → 429 순서를 따르며 `admin.mutation`을 1회 소비한다. 감사 행은 남기지 않는다(ADR-034는 설정 변경 감사이고 읽음 표시는 설정이 아니다). 로그만 `alerts.marked_read`, `alerts.marked_all_read`.
  - 방문자 비노출은 서버에서 보장한다: `includeReadState=false`면 `readAt`/`unreadCount`를 `null`로 만들고 `unreadOnly`를 무시하며 `/?unread=1`은 `/`로 리다이렉트한다. 읽음 UI와 배지는 관리자에게만 렌더링된다.
  - 헤더 배지의 개수는 읽지 않은 알림 **전체**(이전 관심 회사 포함)다. ARCHITECTURE의 이전 문장 "현재 활성 회원의 미읽음 알림"은 대체되었다(배지가 기본 알림함과 "모두 읽음"과 어긋나지 않게 한다).
  - "모두 읽음"은 렌더링 시점의 `latestAlertId`를 `upToId`로 보내 그 뒤에 도착한 알림을 읽음 처리하지 않는다. 읽음 POST는 클라이언트가 마운트 시 한 번(`MarkReadOnView`, 이미 읽었으면 전송 안 함)만 보낸다(RSC 부작용 아님, 링크 prefetch가 읽음 처리하지 않는다). 자동 읽음의 429는 조용히 무시하고 명시적 버튼 오류는 ResultDialog로 보여준다. 개별 "읽음"은 성공 다이얼로그가 없다(화면 변화가 결과, ADR-029). "안 읽음만" 보기에서 읽음 처리 후 포커스는 다음 항목 → 이전 항목 → 목록 제목 순으로 옮긴다(QA 결함 D1).
  - 공시 상세는 `getFilingDetail`이 저장된 모든 공시에 `{filing, alert|null, summary: null, original|null}`을 돌려주고 형식 오류/없는 번호는 404다.
- 검토한 대안: 공개 개수 엔드포인트(방문자에게 읽음 상태 노출, D3와 충돌), 활성 회사만 세는 배지(인박스와 불일치), 서버 렌더링 중 자동 읽음(prefetch가 읽음 처리), 읽음마다 감사 행/성공 다이얼로그(소음), 읽음 전용 요청 제한 버킷(관리자 1명에 60/분이면 충분).
- 선택 이유: 읽음 상태는 한 명의 관리자 작업 도구이므로 공개 표면을 늘리지 않고 폴링이 변경 한도를 소진하지 않게 한다.
- 영향: 방문자는 알림 목록과 공시 상세만 본다. 서버 쿼리 응답에서 읽음 필드가 `null`이라 RSC 페이로드에도 읽음 값이 실리지 않는다. 배지 `visibilitychange`(숨김 탭 중지, 복귀 시 즉시 갱신)는 자동 테스트가 없다.

## ADR-042: 문서 수집 파이프라인 — 같은 작업 안의 014 재시도, 안전한 압축 해제

- 날짜: 2026-12-09 (구현·검증 2026-12-10)
- 상태: 유효
- 배경: M5에서 알림 공시의 `document.xml`(ZIP)을 수집한다. ADR-015의 014 재시도 일정은 문서 요청 6회가 필요하지만 `document.fetch`의 기본 `maxAttempts`는 5였다. 접수 후 24시간의 기준도 `rcept_dt`가 날짜뿐이라 모호했다.
- 결정:
  - 014는 **같은 작업**에서 `RetryJobError(고정 메시지, 지연)`으로 재시도한다(작업이 `queued`로 남아 dedupe 키가 유지됨). 작업별 `maxAttempts = schedule.length + 1 + 3`(기본 9: 014 일정 6회 + 네트워크/5xx 예비 3회)를 enqueue 시 지정한다. 일정의 기준은 `filing_document.not_found_attempts`이며 요청은 +0, +10m, +40m, +2h40m, +8h40m, +32h40m(6회) 뒤 `not_found`다. 작업이 `dead`가 되기 전에 최종 처리한다.
  - "젊은 공시" 판정 `isYoung`: `now < (rcept_dt 다음 날 00:00 KST) + 24h`. `first_seen_at`은 항상 알림 생성 시각에 가까워 24시간 이상 분기가 적용되지 않으므로 채택하지 않았다. 젊지 않은 공시의 첫 014는 즉시 `not_found`다.
  - 소프트 상한/halt는 문서를 `deferred_cap`/`pending(halted)`로 두고 작업은 완료한다. 스케줄러의 `requeueDocuments`가 halt 없음 + 상한 미도달일 때 5분 이상 지난 대기 문서의 작업을 다시 만든다(KST 날짜 초기화 후 자동 재개). 72시간이 지난 대기 요약/문서는 `no_source`/`not_found`(`abandoned`)로 닫는다.
  - 응답 상한은 `DOCUMENT_MAX_ZIP_MB`(클라이언트 `documentMaxBytes`, 초과 시 `DartResponseTooLargeError`, 압축을 풀지 않음). 압축 해제는 fflate 스트리밍으로 실제 해제 바이트를 세어(선언 크기를 믿지 않음) 항목 또는 누적이 한도를 넘으면 중단한다. 항목 수 ≤200, 항목 이름은 `^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$`이며 `..` 불가, 위반 시 문서 전체 `extract_failed`(`unsafe_entry_name`). 디스크 쓰기 없음. `.xml`/`.htm`/`.html`만 추출한다.
  - `zip_bytes`는 보관해 이후 `EXTRACTOR_VERSION`으로 다시 추출할 수 있게 한다.
- 검토한 대안: 작업 안에서 새 작업 enqueue(자기 자신 dedupe), `maxAttempts`를 단순히 키움(백오프가 014 일정과 다름), `first_seen_at` 기준(위 이유), 항목 이름 정리 후 계속(경로 조작 위험).
- 선택 이유: dedupe 키 유지로 중복 작업이 없고 ADR-015 일정을 그대로 지키며, 해제 바이트 계산이 헤더를 속이는 압축 폭탄을 막는다.
- 영향: `zip_bytes`가 Postgres에 영구 보관된다(수용된 위험, 정리는 M6 이후 후보). 롤백은 코드 되돌리기뿐이다. 구현은 [아키텍처](ARCHITECTURE.md)의 "문서 및 요약" 절.

## ADR-043: 추출기 v1 — 결정적 문단 추출과 검증기와 공유하는 정규화

- 날짜: 2026-12-09 (구현·검증 2026-12-10)
- 상태: 유효
- 배경: 인용 검증과 뷰어 하이라이트는 LLM이 본 텍스트와 저장된 텍스트가 정확히 일치해야 한다(S3, S5).
- 결정:
  - `EXTRACTOR_VERSION = 1`. 디코딩은 ADR-017(BOM → 엄격 UTF-8 → EUC-KR). htmlparser2(비 XML 모드, 태그 소문자화)로 파싱하고 `head/style/script/meta/image/img`는 건너뛴다. `title`, `cover-title`, `h1..h6`은 `heading`, `tr`은 `table_row`, 나머지는 `para`다.
  - 표 행은 셀(`td, th, te, tu`)을 정규화하고 빈 셀을 버린 뒤 `" | "`로 잇는다. 스파이크(S5)와 LLM이 보는 형식이 같다.
  - 정규화 `normalizeText`(NFC, 제어 문자를 공백으로, 공백류 압축, 앞뒤 공백 제거)는 추출기와 검증기가 공유하므로 인용 오프셋이 저장된 문단 텍스트에 1:1로 대응한다.
  - 4000자를 넘는 문단은 마지막 공백에서 같은 종류의 연속 문단으로 나눈다. 문단 수 > 20000이면 `too_many_paragraphs`, 0개이면 `no_paragraphs`.
  - `para_id = 'p' + 5자리 번호`(파일별 0부터), 파일 텍스트는 문단을 `\n`으로 이은 것, `char_start/char_end`는 그 텍스트 안의 오프셋이다. 파일 순서는 해제 크기 내림차순 → 이름 오름차순. `section_path`는 v1에서 비어 있다.
- 검토한 대안: 셀별 문단(여러 셀에 걸친 인용이 불가능), 정규화 전 원문 오프셋(매핑 복잡), XML 모드 파서(대문자 태그 문제).
- 선택 이유: 같은 문자열을 프롬프트, 검증, 뷰어가 쓰므로 하이라이트가 정확하다.
- 영향: 행 경계를 넘는 인용은 P5에 따라 버려진다. 추출기를 바꾸려면 `EXTRACTOR_VERSION`을 올리고 `zip_bytes`로 다시 추출한다.

## ADR-044: 요약 생성 — `llm` 레인, 상한 예약, P5 인용 규칙

- 날짜: 2026-12-09 (구현·검증 2026-12-10)
- 상태: 유효
- 배경: 사용자 결정 P2(자동, 한 번에 하나), P4(재생성 없음), P5(부분 유효 출력). ADR-009, ADR-020, ADR-032가 전제다.
- 결정:
  - `LaneName`에 `llm`을 추가하고 동시성 1로 `summary.generate`를 돌린다. 워커 프로세스당 요약 1건이며 `notify.slack`의 side 슬롯을 차지하지 않는다. 연결 테스트/모델 갱신은 `side`에 남는다.
  - 생성 시점의 활성 제공자를 쓴다(`readEffectiveProvider`, DB > env). `none`이면 `disabled`, 설정 오류(`missing_key` 등)는 `failed` + 고정 코드이며 `llm_call` 행이 없다.
  - 예약 트랜잭션: `pg_advisory_xact_lock`으로 직렬화 → 오늘(KST) `filing_summary` 호출 수 ≥ `LLM_DAILY_CAP`이면 `cap_exceeded`(다음 날 재시도 없음) → `llm_call(pending)` 삽입(`ON CONFLICT DO NOTHING`, 이미 있으면 `call_exists`) → 요약 `generating`. 호출 후 `llm_call`은 응답이 오면 검증 결과와 무관하게 `succeeded`, 전송 오류면 `failed`.
  - P5: 인용은 정규화 후 5–300자이며 포함된 문단의 부분 문자열이어야 한다. 입력 순서상 **첫 번째** 문단에 매핑한다(반복 표 머리글이 항상 실패하지 않도록 "정확히 한 문단"이 아니라 "첫 출현"). 잘못된 인용과 인용이 없어진 글머리표는 버리고 1개 이상 남으면 `ready`(+ 안내), 아니면 `validation_failed`. 구조 위반(JSON 아님, 스키마 불일치, 글머리표 수/길이, 인용 수)은 전체 `validation_failed`. 글머리표 간 중복 인용은 허용한다.
  - `output_raw`는 `{v:1, text(≤65,536자), validation:{droppedCitations, droppedBullets, failure}}` 봉투이며 웹은 두 정수만 읽는다. `error_class`는 고정 어휘(`src/core/summaries/codes.ts`)만 쓴다.
  - 스윕: 활성 작업이 없는 `generating` → `failed/lease_expired`(해당 `llm_call`도), 문서 `fetched`인데 작업이 없는 `queued` → 재큐, 문서가 `not_found|extract_failed`인 대기 요약 → `no_source`, 72시간 초과 대기 → `abandoned`. 매 tick(halt 중에도), 문장당 100행.
- 검토한 대안: side 레인 공유(Slack 굶김), DB 수준 "실행 중 요약 없음" 조건(공통 claim SQL 변경), 전부 아니면 전무(8B 모델이 자주 실패, S5 19/22), 정확히 한 문단 매핑.
- 선택 이유: 한 번에 하나의 GPU 호출, 상한과 호출 기록의 원자성, 모든 표시된 인용이 검증된 원문이라는 보장을 함께 얻는다.
- 영향: 다중 워커 프로세스에서는 프로세스당 1건이 돈다(현재 워커 1개). 스윕의 `failed` 전환과 `llm_call` 전환은 원자적이지 않다(LOW 이월). LLM의 숫자 바꿔쓰기 오류는 검증하지 않으며 AI 라벨이 이를 알린다.

## ADR-045: 제공자 요청 형태와 기본값 변경

- 날짜: 2026-12-09 (구현·검증 2026-12-10)
- 상태: 유효
- 배경: S5(2026-12-09, [스파이크](research/2026-12-09-s5-llm-spike.md))는 Ollama `qwen3:8b`만 실행했다. Anthropic/OpenAI 요청 형태는 실제 호출로 검증하지 못했다.
- 결정:
  - Anthropic: GA `messages.create` **비스트리밍** + `output_config: { effort, format: json_schema }`(도구, 사고, prefill 없음). 서버 폴백 베타(`betas: ["server-side-fallback-2026-07-01"]`, `fallbacks: "default"`)는 `ANTHROPIC_SERVER_FALLBACKS=true`일 때만 `client.beta.messages.create`로 쓴다. 이로써 [아키텍처](ARCHITECTURE.md)의 "베타 스트림" 요청 형태 기록은 **대체됨**이다.
  - OpenAI: Responses API, 엄격 JSON 스키마(`strict: true`), `store: false`.
  - Ollama: `/api/chat`, `stream:false`, `think:false`, `format`=JSON 스키마, `options{num_ctx, num_predict, temperature:0}`, `redirect:'error'`. 입력 예산은 `min(LLM_MAX_INPUT_CHARS, OLLAMA_NUM_CTX − LLM_MAX_OUTPUT_TOKENS − 1024)`자로 Ollama의 앞부분 조용한 절단을 막는다.
  - 모든 요청에 도구/함수가 없고 문서 텍스트는 `<document>` 구분자 사이에만 둔다(구분자 문자열은 전각으로 치환). 프롬프트 버전 `filing-summary@1`.
  - 기본값 변경: `LLM_TIMEOUT_MS` 120000 → **300000**(S5 66–99초, 타임아웃은 ADR-009에 따라 영구 `failed`), `ANTHROPIC_SERVER_FALLBACKS` true → **false**(베타 조합 미검증, 400이면 요약이 영구 실패). 관리자가 실제 확인 후 켤 수 있다.
  - 테스트 전용 `mock` 제공자(`NODE_ENV=test` 또는 `ALLOW_MOCK_LLM`)를 둔다.
- 검토한 대안: 스트리밍(최대 토큰 2000이라 불필요), 폴백 베타 기본 켬, Ollama 기본 `think` 생략(qwen3 사고 토큰으로 지연).
- 선택 이유: 검증되지 않은 조합이 모든 요약을 영구 실패시키지 않게 보수적인 GA 형태를 기본으로 한다.
- 영향: Anthropic/OpenAI 실제 형태와 비사고형 모델에서의 `think:false` 동작은 미검증이다(이월). 이미 설정된 환경에서 기본값 변경이 반영되므로 `.env`에 값이 있으면 그 값이 우선한다.

## ADR-046: 요약 표시와 원문 뷰어

- 날짜: 2026-12-09 (구현·검증 2026-12-10)
- 상태: 유효
- 배경: 사용자 결정 P3, P6, P7, P8, P9.
- 결정:
  - 요약 행이 없으면 상세 페이지에 요약 섹션이 없다(P3). 있으면 상태 라벨(텍스트 배지)을 보이고 `ready`일 때 글머리표, 인용 링크 "인용 n 원문 보기", AI 라벨, 제공자/모델/KST 생성 시각, "출처: 금융감독원 DART"를 보인다. 일부 항목이 버려졌으면 `SUMMARY_PARTIAL_NOTICE`, 절단되었으면 `SUMMARY_TRUNCATED_NOTICE`를 보인다. 알림함 항목에는 상태 문구만, Slack은 변경 없음(P6).
  - 원문 뷰어는 공개 페이지 `/filings/{rceptNo}/source?cite=&file=`. 인용된 파일의 모든 문단을 보여주고 인용 범위를 정확히 하나의 `<mark id="quote" tabIndex={-1}>`로 감싸며 마운트 시 스크롤+포커스한다. 여러 파일이면 `?file=` 전환(`aria-current`). 잘못된/남의 `cite`, 잘못된 `file`은 오류 없이 무시한다. 형식 오류/없는 접수번호는 404. 미수집이면 상태 문구와 DART 링크.
  - `SourceDTO`는 `{rceptNo, corpName, reportNm, status, files[], selectedFile, paragraphs[], highlight, dartViewerUrl}`. 요약과 뷰어는 방문자와 관리자에게 동일하다(P9, ADR-012). 웹은 DB만 읽고 DART/LLM을 호출하지 않는다(ESLint + 정적 테스트).
  - 텍스트 노드만 쓰고 `dangerouslySetInnerHTML`/`style=` 금지, 긴 행은 `overflow-wrap:anywhere`. 뷰어의 문단 `<section>` 앞에 `sr-only` `<h2>`를 두어 제목 순서(h1 → h2 → h3)를 지킨다.
- 검토한 대안: 문서 전체 한 페이지(P7-A, 페이로드 큼), ±N 문단 창(P7-C, 페이로드가 문제될 때의 후속 안), 뷰어 관리자 전용(P9-B, G10 대비책).
- 선택 이유: 대부분의 알림 공시가 ZIP 항목 1개이므로 인용 파일 전체 표시가 단순하다.
- 대체됨 (2026-12-10, [ADR-050](#adr-050-뷰어-응답-상한과-인용-문단-창)): 아래 "영향"의 "응답 크기 상한 없음"과 "인용된 파일의 모든 문단" 부분. 요청 제한 없음은 그대로다.
- 영향: 공개 뷰어는 응답 크기 상한과 요청 제한이 없다(보안 LOW 이월). 큰 사업보고서 본문 파일(≈135k자)에서 HTML ≤2 MB 예산은 계획 값이며 QA에서 실측값은 기록되지 않았다. 상업적 사용 FAQ 확인(G10)은 여전히 사용자 몫이다.

## ADR-047: 상태 페이지 공개 범위 — 집계는 공개, 항목별 진단은 관리자 전용

- 날짜: 2026-12-10
- 상태: 유효
- 배경: 사용자 결정 Q1, Q2(M6). M4에서 "공개 상태 페이지의 `lastError` 노출"을 수용 위험으로 두었다(Slack `recentIssues`와 회사별 오류 코드가 방문자에게 보임). M5 AC16(`dartMessage` 표시)은 구현되지 않은 상태였다.
- 결정:
  - 공개: 집계와 건강 배지(중단 `reason`/`until`/`dartStatus`와 한국어 `message`, 호출 수와 상한, 마스터/시장 정보, Slack `enabled`/`reportedAt`/`counts`, 회사별 `lastSuccessAt`/`lastAttemptAt`/`consecutiveFailures`/`backfillStatus`, 문서·요약 파이프라인 건수, 저장된 ZIP 총량).
  - 관리자 전용: `halt.dartMessage`, 회사별 `lastErrorClass`/`lastDartStatus`/`lastErrorLabel`, `slack.recentIssues`. 방문자에게는 **쿼리 계층에서 비운다**(`recentIssues`는 쿼리도 실행하지 않음). UI에서 숨기는 방식이 아니다.
  - `getStatus`/`getBanners`는 `{ includeAdminDetails }`를 받고 **기본값은 방문자 형태**(ADR-041 `includeReadState` 선례). 클라이언트 컴포넌트에는 스칼라 props만 넘겨 RSC 페이로드로도 새지 않게 한다. `StatusDTO.adminDetails`로 화면이 어느 형태인지 알려 "상세 진단 정보는 관리자에게만 표시됩니다." 안내를 보인다.
  - 회사별 오류는 서버가 `pollErrorLabel`로 한국어 라벨을 만들고(`dart_NNN`, `http_5xx`, `timeout` 등, 모르는 코드는 `기타 오류 (<code>)`), UI는 라벨에 상태 코드를 덧붙인다.
  - 배너 공개 범위 `BANNER_AUDIENCE`: `dart_config_error`, `dart_rate_limited`, `dart_maintenance`, `soft_cap_reached`, `poll_stale`은 모두에게, `master_missing`, `workspace_unconfigured`, `slack_disabled`는 관리자에게만. 방문자에게는 설정 안내 배너를 아예 보이지 않는다(각 페이지에 자체 빈 상태가 있다).
- 검토한 대안: 전부 공개 유지(M4 상태), 전부 관리자 전용, UI에서만 숨기기.
- 선택 이유: 운영 상태(정상/지연/중단)는 공개해도 비밀이 없고 방문자에게 유용하다. 반면 업스트림 메시지와 오류 코드는 운영자용 진단이다. 쿼리 계층 제거와 안전한 기본값은 호출자가 옵션을 빠뜨려도 새지 않게 한다.
- 영향: 대체됨 (2026-12-10): M4의 수용 위험 "공개 상태 페이지의 `lastError` 노출"은 해소되었다. `/settings`는 방문자 기본값으로 `getStatus()`를 호출한다(마스터/시장 필드만 필요). 방문자 HTML/RSC에 진단 문자열이 없음을 E2E와 브라우저 QA가 확인했다.

## ADR-048: `poll_stale` 배너 정의와 임계값

- 날짜: 2026-12-10
- 상태: 유효
- 배경: 사용자 결정 Q2. 워커가 멈추거나 폴링이 성공하지 못해도 중단(halt) 배너가 없는 상태에서는 화면이 정상처럼 보인다. `BannerId`에는 `poll_stale`이 선언만 되어 있었다.
- 결정: 다음 조건이 모두 참일 때만 표시한다(`warning`, `href /status`).
  1. 활성 중단이 없다(중단 배너가 이미 설명하고 스케줄러도 중단 중에는 작업을 넣지 않는다).
  2. 백필이 `done`인 활성 관심 회사가 하나 이상 있다(백필 중인 회사는 폴링 대상이 아니다).
  3. 기준 시각 = 대상 회사들의 `last_success_at` 최댓값, 없으면 가장 이른 `backfill_completed_at`(백필 후 한 번도 폴링하지 않은 경우를 잡는다). 둘 다 없으면 배너 없음.
  4. `now − 기준 > (2 × max(현재 시각의 간격, 기준 시각의 간격) + 10)분`. 간격은 `pollIntervalMinAt`(피크/비피크).
- 해석(사용자 결정 "현재 간격의 2배 + 10분"에 대한): 현재 간격과 기준 시점 간격 중 큰 값을 써서 비피크 → 피크 경계 직후 1분간의 오탐을 막는다(예: 08:00 성공, 09:01 확인 시 단순 규칙은 임계 30분으로 오탐, 최댓값 규칙은 130분). 회사별 실패는 최댓값을 쓰므로 배너가 아니라 회사별 건강 배지가 맡는다.
- 문구: "공시 수집이 지연되고 있습니다. 예상 수집 주기보다 오래 새 수집 결과가 없습니다." + 상세 "마지막 성공 {KST} (KST)" 또는 "아직 성공한 수집이 없습니다". 위치는 중단 배너 뒤, 설정 배너 앞.
- 구현: 순수 함수 `pollStaleThresholdMs`, `pollScheduleConfigFromCommonEnv`를 `src/core/shared/poll-schedule.ts`에 두고 `src/core/ingestion/schedule.ts`가 재수출한다(웹의 `core/ingestion` 임포트 금지 가드 때문, 가드는 약화하지 않음). 배너 쿼리는 `hasActiveMember`와 `lastPollSuccess`를 집계 하나로 합쳐 5개에서 4개로 줄었다.
- 검토한 대안: 모든 회사 중 하나라도 오래되면 표시(개별 실패에 과민), 현재 간격만 사용(경계 오탐), 고정 임계값.
- 선택 이유: 워커 정지나 반복 실패를 오탐을 줄이며 잡는다.
- 영향: 긴 중단이 풀린 직후 첫 폴링이 성공할 때까지 배너가 잠시 보일 수 있다(그 시점에는 사실이므로 수용). 라이브 알림 영역은 쓰지 않는다(서버 렌더링, 초기 콘텐츠는 낭독되지 않음).

## ADR-049: 관리 작업 — 지금 폴링(run-now)과 중단 해제(clear-halt)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: 사용자 결정 Q3. [API 명세](API.md)에 계약만 있고 라우트가 없던 두 엔드포인트를 구현한다.
- 결정:
  - 웹 쓰기 모듈 `src/server/system.ts`(`server-only`)가 각각 한 트랜잭션에서 처리한다. 웹 코드는 `src/core/opendart/**`를 임포트할 수 없으므로(ESLint) `system_state`를 직접 다룬다. 두 라우트 모두 키를 읽거나 쓰지 않고 외부 호출이 없다.
  - `POST /api/admin/poll/run-now`: 활성 중단이면 423 `dart_halted`(만료됐지만 정리 전인 `rate_limited` 행은 중단 없음으로 본다). 그다음 `poll.run`(`{kind:'manual'}`, dedupe `poll`)을 넣고 `deduped`면 409 `already_running`. 성공하면 202 `{jobId}` + 감사 `poll.run_now {jobId}`. **423이 409보다 먼저**다.
  - `POST /api/admin/system/clear-halt`: `system_state['dart_halt']`를 `FOR UPDATE`로 읽고, 없거나 활성이 아니면 204(멱등, **감사 행 없음**, ADR-034의 "실제 변경당 한 행"), `config_error`가 아니면 409 `not_config_error`(행 불변), 맞으면 `DELETE ... AND value->>'reason'='config_error'` + 감사 `dart_halt.clear {reason, dartStatus, setAt}`. **`dartMessage`와 `keyFingerprint`는 감사 `detail`과 로그에 넣지 않는다.**
  - 검사 순서는 401 → 403(동일 출처 + `X-Requested-With: fetch`) → 429(`admin.mutation`) → 비즈니스 오류(423/409). `ADMIN_AUDIT_ACTIONS`에 두 값을 추가한다(TS 유니언, DDL 없음).
  - 수동 폴링은 예정 슬롯을 소비하지 않는다(T1): `runPoll`의 슬롯 중복 제거와 `duePollSlot`은 `kind='scheduled'`만 센다. 수동 작업이 대기/실행 중이면 예정 슬롯의 enqueue는 dedupe로 건너뛰고 다음 틱에 다시 평가한다(지연되지 않고 사라지지도 않음). 반대로 예정 폴링이 대기/실행 중이면 run-now는 409. 폴링은 소프트 상한에서 제외되므로 소프트 상한 중에도 run-now가 가능하다.
  - UI는 `/status`의 관리자 전용 "관리 작업" 구역(`AdminStatusActions`): "지금 폴링"은 항상, "중단 해제"는 `config_error`일 때만 표시. 요청 중 비활성, 결과 대화상자, 버튼이 사라지면 구역 제목으로 포커스 복귀.
- 검토한 대안: 수동 폴링에 별도 dedupe 키(동시 폴링 가능, 거부), 수동 폴링이 슬롯을 대신함(예정 폴링 누락 위험), 중단 해제를 모든 종류에 허용(`rate_limited`/`maintenance`는 자동으로 풀림), 중단 없을 때 409(비멱등).
- 선택 이유: 기존 `jobs` dedupe와 요청 제한을 그대로 재사용해 새 메커니즘 없이 계약을 만족한다.
- 영향: 인증된 관리자가 반복해서 누르면 DART 일일 쿼터를 쓸 수 있다(최대 한 번에 하나, `admin.mutation` 60/분, 한 번에 약 11회 호출). 신뢰된 운영자의 자기 영향으로 수용했다. 같은 키로 clear-halt를 하면 워커가 한 번 더 호출하고 키가 여전히 틀리면 새 `config_error` 중단이 생긴다(README 런북에 기재). 라우트 파일은 17개에서 19개가 되었다([API 명세](API.md)).

## ADR-050: 뷰어 응답 상한과 인용 문단 창

- 날짜: 2026-12-10
- 상태: 유효
- 배경: 사용자 결정 Q4(ADR-046의 P7-C 구현). M5 공개 뷰어는 선택된 파일의 모든 문단을 읽고 응답 크기 상한이 없었다(보안 F2, DB 3, code F1).
- 결정:
  - 상수(`src/server/queries/source.ts`): `SOURCE_VIEWER_MAX_PARAGRAPHS = 1500`, `SOURCE_VIEWER_MAX_CHARS = 250_000`. 한글을 UTF-8 약 3바이트로 보고 HTML과 RSC 데이터에 두 번 실리는 점(250k × 3 × 2 ≈ 1.5 MB)과 문단당 마크업(약 0.3 KB × 1500)을 합친 약 2 MB 예산에서 정했다.
  - 순수 함수 `computeParagraphWindow(lengths, anchor, caps)`(`src/server/queries/source-window.ts`): 인용 문단(앵커)을 항상 포함하고 뒤, 앞 순서로 번갈아 확장하며, 한쪽이 상한에 닿으면 그쪽을 닫고 다른 쪽을 계속 확장한다. 앵커가 없거나 유효하지 않으면 파일 시작(0). 앵커 문단 하나만 `maxChars`를 넘을 수 있고 그 경우도 포함한다(문단 최대 4000자).
  - `getSource`는 먼저 `(para_id, seq, char_end - char_start)`만 읽고(텍스트 컬럼 없음), 창을 계산한 뒤 `seq BETWEEN lo AND hi`로 텍스트를 읽는다. `SourceDTO.paragraphWindow { truncated, shown, total }`, 안내문 `SOURCE_TRUNCATED_NOTICE`("원문이 길어 일부만 표시합니다 — 전체는 DART 원문 보기에서 확인하세요")와 `shown/total`, DART 링크를 `SourceViewer`가 표시. 하이라이트(`<mark>` 정확히 1개, 포커스)는 그대로.
  - `generateMetadata`는 새 `getSourceTitle`(`filing` 한 행)을 쓰므로 `getSource`는 요청당 한 번만 실행된다.
- 검토한 대안: 문서 전체 한 페이지(ADR-046 P7-A, 크기 무제한), 고정 ±N 문단, 뷰어 관리자 전용.
- 선택 이유: 큰 사업보고서(약 135k자 본문 파일)도 문자 수 기준으로는 한 번에 들어가고, 문단 수가 많은 파일만 잘린다. 인용 문단이 항상 보이므로 AC21(인용 → 원문)이 유지된다.
- 영향: 대체됨 (2026-12-10): ADR-046의 "인용된 파일의 모든 문단"과 "응답 크기 상한 없음". 실측: 3000문단 파일에서 1500문단 표시, 응답 706,999바이트(QA), 최악 경우 약 1.56 MiB(E2E, 2.5 MiB 예산 이내). 공개 페이지 요청 제한은 여전히 없다(Q5, README 체크리스트).

## ADR-051: M6 하드닝 묶음

- 날짜: 2026-12-10
- 상태: 유효
- 배경: 사용자 결정 Q7(M5 리뷰의 코드만으로 고칠 수 있는 LOW 항목 + M4 `getAlerts` 스냅샷). 인덱스는 [ADR-052](#adr-052-인덱스-마이그레이션-0006-q7-b)에서 따로 다룬다.
- 결정:
  - **추출기 스트리밍 상한(security F1)**: `extractRawParagraphs(source, { maxParagraphs })`가 문단을 넣기 전에 예산을 확인해 초과하면 `ExtractError('too_many_paragraphs')`를 던진다(동기 htmlparser2 콜백이므로 `parser.write`가 중단됨). `extractDocument`는 `limits.maxParagraphs - total`을 넘기고 기존 사후 검사를 방어선으로 유지한다. 상한 이하 입력은 코드 경로와 출력이 같고 경계(`total == max` 허용)도 같으므로 **`EXTRACTOR_VERSION`을 올리지 않는다**. 증거: 기존 문서 픽스처 13개의 출력 해시(골든)를 HEAD 코드로 계산해 작업 트리와 비교, 일치.
  - **스윕 원자성(DB 1)**: 데이터 변경 CTE는 하위 문장 순서를 보장하지 않으므로 명시적 트랜잭션을 쓴다. 1단계는 `llm_call`(`ORDER BY rcept_no, id FOR UPDATE`) → `filing_summary` → `llm_call`, 3단계는 `filing_document`(`ORDER BY rcept_no FOR UPDATE`) → `filing_summary` → `filing_document`. 잠금 순서는 기존 트랜잭션과 같아(generate 실패 트랜잭션은 `llm_call` → `filing_summary`, fetch/persist는 `filing_document` → `filing_summary`) 교착이 없다. UPDATE는 후보 선택 이후 변화를 막기 위해 조건을 다시 확인한다.
  - **`persistExtraction`(DB 2)**: 첫 문장 `SELECT status FROM filing_document ... FOR UPDATE`, 상태가 `pending`/`deferred_cap`이 아니면 쓰기 없이 건너뛰고 `document.persist_skipped`를 기록한다(같은 `rcept_no`의 동시 영속화가 직렬화되어 PK 충돌과 포기된 행 덮어쓰기가 사라진다).
  - **`loadSource` 접두 읽기(DB 3 워커 쪽)**: 창 함수 누적 합으로 `before <= maxChars`인 문단만 읽는다(프롬프트 한 줄 길이 ≥ 텍스트 길이 + 3이므로 `buildSummaryInput`이 쓸 수 있는 모든 문단과 첫 초과 문단이 포함되고 `user`, `truncated`, 해시가 전체 읽기와 같다). `char_end - char_start == length(text)`(추출기 v1) 가정에 의존한다.
  - **`createHandlers` 즉시 실패(code F2)**: `deps.summary`가 있고 `deps.llm`이 없으면 부팅 시 예외.
  - **`getAlerts` 스냅샷(M4 DB LOW 1)**: 연결을 직접 얻을 때 4개 문장을 `REPEATABLE READ READ ONLY` 트랜잭션에서 순차 실행. 주입된 `db`/트랜잭션이면 중첩 없이 그 위에서 순차 실행.
  - **ZIP 보관(Q6)**: `zip_bytes`는 영구 보관하고 `/status`에 `zip_size` 합계(`zip_bytes IS NOT NULL`만, 디토스트 없음)를 표시한다.
- 검토한 대안: `EXTRACTOR_VERSION` 상향(기존 인용 오프셋 재계산 필요, 불필요), CTE 한 문장 쌍(순서 보장 없음), 보관 기한 설정.
- 선택 이유: 각 항목이 작고 증거(골든 해시, 트랜잭션 장애 주입, 동시성 테스트, 접두 읽기와 전체 읽기 동치 테스트, 스냅샷 테스트)로 안전성을 확인할 수 있다.
- 영향: 대체됨 (2026-12-10): M5 이월 항목(code F1/F2, security F1/F2, DB 1/2/3)과 M4 DB LOW 1이 해소되었다. 남은 것: `loadSource`가 DB에서는 여전히 문서 전체 텍스트를 정렬(LOW, 워커에서 작업당 1회).

## ADR-052: 인덱스 마이그레이션 `0006` (Q7-B)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: 사용자 결정 Q7은 "`EXPLAIN`이 필요성을 보일 때만 인덱스 마이그레이션, 그때는 사용자에게 질문"이었다. 임시 DB(jobs 100만 행, alert 10만 행 등 시드, 따뜻한 캐시)의 측정에서 두 문장이 기준(주기 작업 > 50 ms, 요청 > 100 ms)을 넘었다: 백필 재개의 종료 상태 `jobs` 조회(`scheduler.ts` 약 277행) 약 75 ms, `getAlerts` 1페이지 약 250 ms. 사용자가 Q7-B로 두 인덱스를 `0006`으로 추가하기를 승인했다.
- 결정: 마이그레이션 `0006_m6_indexes`(`when = 1796833298023`):
  - `CREATE INDEX jobs_dedupe_key_terminal_idx ON jobs (dedupe_key, id DESC NULLS FIRST) WHERE status in ('succeeded','failed','dead') and dedupe_key is not null`.
  - `CREATE INDEX alert_created_id_idx ON alert (created_at DESC NULLS FIRST, id DESC NULLS FIRST)`, 그리고 `DROP INDEX alert_created_idx`.
  - `NULLS FIRST`가 필수다. drizzle의 `.desc()`는 `NULLS LAST`를 내는데 `ORDER BY x DESC`는 `NULLS FIRST` 순서라 플래너가 그 인덱스를 쓰지 못한다(첫 시도에서 `getAlerts`가 250 ms 그대로였음). 옛 `alert_created_idx (created_at DESC NULLS LAST)`는 어떤 쿼리도 제공하지 못해 교체한다(`alert_unread_idx`는 유지).
  - 부분 인덱스 조건은 스케줄러 문장의 `status IN (...)`과 텍스트상 같아야 플래너가 조건을 증명한다(스키마 주석과 `schema-constraints` EXPLAIN 테스트가 보호).
- 측정(이전 → 이후): 종료 상태 `jobs` 조회 74.9–75.9 ms → 0.009–0.026 ms(`Limit → Index Scan`), `getAlerts` 1페이지 227.9–251.0 ms → 21.2–24.8 ms, 읽지 않음 목록 20.5 ms → 0.17 ms. 깊은 OFFSET(49,950)은 약 150 ms 그대로(키셋 페이지네이션은 계약 변경, 범위 밖). `getAlerts`의 남은 약 20 ms는 선택 목록의 중복 `EXISTS (... alert a0 ...)` 서브쿼리(알림 목록 안에서는 항상 참)이며 이월한다. 그 외 주기/요청 문장(스윕 1–4단계 1.1–18 ms, 파이프라인 GROUP BY 약 18 ms, 뷰어 10.6/4 ms, `loadSource` 18.8 ms, Slack 스윕 13.7 ms)은 기준 이내라 인덱스를 추가하지 않았다.
- 검토한 대안: 인덱스 없이 이월(M6 결정 기본값), `CREATE INDEX CONCURRENTLY`(drizzle `migrate()`가 대기 마이그레이션 전체를 한 트랜잭션으로 실행해 불가), 옛 인덱스 유지(쓰이지 않는 쓰기 비용), `.desc()` 기본값(`NULLS LAST`, 사용되지 않음).
- 선택 이유: 측정 근거가 있고 인덱스 전용이라 데이터 손실이 없으며 옛/새 코드가 모두 호환된다.
- 영향: 일반 `CREATE INDEX`는 `jobs`/`alert`에 `SHARE` 잠금을 잡고(`DROP INDEX`는 `alert`에 `ACCESS EXCLUSIVE`) 마이그레이션 트랜잭션이 끝날 때까지 유지된다. 측정상 약 1.8초이고 업그레이드 순서(웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작)가 실영향을 없앤다. `jobs` 인덱스는 종료 상태 작업당 항목 하나의 쓰기 비용이 늘며(100만 행에서 39 MB) 보존 정책(14/60일)으로 제한된다. 롤백은 [데이터 모델](DATA_MODEL.md)의 "0006 수동 롤백 SQL"(0006 → 0005 → 0004 순서). 이로써 M5 이월 "`jobs (dedupe_key, id)` 인덱스 M6 재평가"와 "DB 4 중 인덱스"는 해소된다(다른 상태 스윕 인덱스는 측정상 불필요).


## ADR-053: Phase 2 사업보고서 Q&A 제품 결정 D1–D11

- 날짜: 2026-12-10
- 상태: 유효
- 배경: Phase 2(사업보고서 Q&A, 이슈 #51) 계획 전에 product-analyst가 사용자 결정이 필요한 항목 D1–D11을 선택지와 권장안으로 제시했다. 사용자가 모두 권장안으로 승인했다. 분석가가 "가정해도 안전"으로 분류한 항목도 함께 승인되었다.
- 결정:
  - D1(B): 질문은 관리자만 한다. 질문·답변은 방문자에게 읽기 전용 공개(M5 요약과 동일), 관리자는 질문을 삭제할 수 있다. 방문자 동작은 외부 호출을 일으키지 않는다([ADR-005](#adr-005-로컬-우선-웹과-워커-분리-외부-호출은-워커만)와 AC27 유지).
  - D2(A): 활성 관심 회사별 최신 사업보고서(A001) 1건. 연도 확대는 설정으로 나중에.
  - D3(A): 회사 추가 또는 폴링의 새 A001 감지 시 자동 색인(GPU 장시간 점유가 확인되면 수동으로 전환).
  - D4(A): 질문 범위는 선택한 보고서 1건. D5(A): 1–5문장 × 문장당 verbatim 인용 1–3개. D6(A): 엄격 모드(근거가 없으면 "근거를 찾지 못했습니다", 일부만 유효하면 부분 답변과 안내). D7(B): 문장 본문의 숫자가 인용문에 없으면 경고하는 결정적 검사. D8(A): 단일 턴.
  - D9(A): Q&A 전용 일일 상한(환경 변수, 기본 50)과 대기 질문 최대 1건. D10(A): 단일 `llm` 레인(동시성 1), 우선순위 답변 > 요약 > 색인. D11(A): Ollama bge-m3만, 환경 변수로 설정.
  - 안전 가정: 인용은 문단 단위 verbatim(M5 P5 규칙), 한국어, 활성 제공자로 답변·테스트는 로컬 qwen3:8b만(Claude/OpenAI는 픽스처 테스트만), 임베딩 모델명은 env 전용, 관심 목록에서 제거해도 색인·답변 유지.
- 검토한 대안: D1-A(관리자 전용 열람), D1-C(누구나 질문, ADR-005와 AC27에 반하고 IP별 요청 제한·전역 상한·큐 길이 제한이 필수라 새 ADR이 필요), D2-B/C(여러 연도, 반기·분기), D3-B/C(수동, 야간 창), D4-B/C(회사 전체, 전 회사 — Phase 3와 겹침), D5-B(인라인 `[n]` 산문), D6-B(미검증 답변 경고 표시), D7-A/C(검사 없음, 해당 문장 삭제), D8-B(스레드), D9-B(`LLM_DAILY_CAP` 공유), D10-B(레인 분리), D11-B(OpenAI 임베딩 어댑터).
- 선택 이유: 신뢰 경계(방문자는 외부 호출 불가)를 지키면서 기능을 공개 화면에 보여준다. GPU와 저장 비용이 가장 낮은 범위로 시작하고 설정으로 넓힐 수 있다. 금융 문서는 숫자가 많고 S5에서 100배 오류가 인용 검증을 통과한 사례가 있어 D7의 결정적 검사가 필요하다. Q&A 전용 상한은 알림 요약이 굶지 않게 한다. 임베딩 공간이 바뀌면 전체 재임베딩이 필요해 모델은 하나로 고정한다.
- 영향: 기능 기록 [Phase 2](features/2026-12-10-phase2-report-qa.md)의 인수 기준 P2-1~26과 마일스톤 P2-M0~M5의 근거다. 새 입력 표면(질문)에 대한 보안 리뷰는 P2-M5에서 수행한다. D3은 P2-M0 측정(보고서 1건 GPU 약 2–2.3분)으로 자동 색인이 유지 가능함을 확인했다.

## ADR-054: P2-M0 스파이크 기반 기술 선택 — ANN 인덱스 없음, 하이브리드 검색, 임베딩 배치

- 날짜: 2026-12-10
- 상태: 유효
- 배경: P2-M0 스파이크(이슈 #52, [결과](research/2026-12-10-p2-m0-spike.md))가 삼성전자·LG화학 사업보고서와 로컬 bge-m3·pgvector 0.8.7·PostgreSQL 17.12(M1 Pro 16 GB)로 측정했다.
- 결정:
  - 탐색: `list.json`을 `corp_code` + `pblntf_detail_ty=A001`로 호출하고 `pblntf_ty`는 보내지 않는다(함께 보내면 상세 유형이 무시되어 분기·반기보고서가 섞임). `last_reprt_at=Y`, `bgn_de` 범위, 페이징을 쓰고 `report_nm`에 "사업보고서"가 있는지 재확인해 연도별 최신 `rcept_no`를 고른다. 분석가 AC P2-1의 "`pblntf_ty=A` 포함"은 이 결정으로 대체된다.
  - 한도와 청크: 보고서 전용 문단 한도를 별도로 둔다(예: 40,000, 이벤트 공시는 20,000 유지). 보고서는 약 100만 자(문단 약 14,400–15,000개)다. 문단 경계 정렬 청크(목표 1,000자, 겹침 없음, 제목 수준 1–3에서 분리, 제목 경로와 표 맥락을 임베딩 텍스트에 포함). `EXTRACTOR_VERSION`은 올리지 않는다.
  - 임베딩: Ollama `/api/embed`, 배치 16, `truncate:true`, 1024차원. 색인 작업은 64–128청크 단위로 나눠 레인을 양보한다. 답변마다 모델 교체 약 8.5초를 예산에 넣는다(두 모델이 16 GB에서 공존하지 못함).
  - 인덱스: 보고서 범위 검색에는 HNSW/IVFFlat을 만들지 않고 `(report_id, chunk_no)` B-tree + 정확 정렬을 쓴다. Phase 3에서 보고서 간 질의가 생기면 재검토한다.
  - 검색: 벡터 + `pg_trgm`(GIN) 키워드를 RRF(k=60)로 결합한 하이브리드, top-K 10–12청크. P2-M5에서 원문을 보지 않고 쓴 질문으로 키워드 단독과 비교해 재평가한다.
  - 마이그레이션: `CREATE EXTENSION IF NOT EXISTS vector`를 P2-M1 drizzle 마이그레이션에 넣는다. 앱 역할이 superuser가 아닌 환경에서는 superuser가 먼저 확장을 만드는 절차를 문서화한다.
- 검토한 대안: HNSW(5만 행에서 빌드 90–94초, 인덱스 398 MB, 보고서 범위 쿼리에서 플래너가 선택하지 않음), IVFFlat, 벡터 단독(숫자·표 질문에 약해 q02를 놓침, top-10 8–9/10, MRR 약 0.48), 키워드 단독(이 표본에서 top-10 10/10, MRR 0.750으로 하이브리드 9/10, 0.706보다 높았음), 배치 32(처리량은 같고 배치 지연이 길어 p50 3.3초 vs 1.6초), 이벤트 공시와 같은 20,000 문단 한도(보고서 72–75% 점유라 대형 보고서가 실패할 수 있음).
- 선택 이유: 보고서 범위 B-tree + 정확 정렬은 p95 약 7 ms로 지연 목표(p95 < 200 ms)를 크게 만족하고 재현율이 정확하며 인덱스 비용이 없다. 하이브리드는 질문이 키워드로 편향된 표본(원문을 읽으며 작성, 10문항)에서 키워드 단독이 더 높았지만, 의역 질문에서는 벡터가 강하므로(q03) 선택하고 평가 편향을 P2-M5에서 다시 확인한다. 배치 16은 처리량 손실 없이 레인 양보 지연을 줄인다.
- 영향: P2-M1–M3 설계의 근거다. 미측정 항목은 P2-M1(비 superuser 역할의 `IF NOT EXISTS`, `[첨부추가]`/`[첨부정정]` 접두와 `last_reprt_at=Y`), P2-M2(4,000자 청크의 4,096 토큰 이내 여부 — 추정 약 2.1k 토큰), P2-M5(하이브리드 재평가)로 이월한다. 24 GB 이상 장비 등 다른 환경에서는 두 모델 공존과 지연이 달라질 수 있다. 스파이크의 합성 행(49,800개, 무작위·비정규화)으로 잰 HNSW 빌드 시간과 크기는 참고용이다.
- 갱신 (2026-12-14, P2-M5): 하이브리드 재평가가 완료되었다. 원문을 보지 않고 쓴 질문 14개에서 하이브리드는 `hit@prompt` 14/14, 키워드 단독은 11/14라 하이브리드를 유지한다([ADR-077](DECISIONS.md), [평가 결과](research/2026-12-14-p2-m5-qa-eval.md)). 키워드 레그는 `pg_trgm` `word_similarity`에서 정확 부분 문자열 IDF로 바뀌었다([ADR-076](DECISIONS.md)). 위 결정의 "`pg_trgm`(GIN) 키워드"는 이 변경으로 대체되었다.

## ADR-055: 탐색한 사업보고서는 `filing.origin`으로 피드에서 숨기고 폴링·백필이 보면 승격한다 (PD-1)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: P2-M1(이슈 #57)이 찾은 과거 사업보고서의 원문을 저장하려면 `filing_document.rcept_no`의 FK 때문에 `filing` 행이 필요하다. 그런데 `/feed`의 모든 쿼리와 `getFeedCompanies`의 `filing_count`는 회사 소속만으로 `filing` 행을 보여주므로, 행을 그대로 넣으면 90일보다 오래된 사업보고서가 피드에 나타난다. 이는 Phase 2 비범위 "피드 변경 없음"에 어긋난다.
- 결정:
  - 탐색한 보고서는 기존 `persistFiling`으로 `filing`에 넣는다. `isBackfill=true`(알림 없음)와 새 열 `filing.origin = 'report_discovery'`로 저장한다. 열은 `text NOT NULL DEFAULT 'list'`이고 체크 `filing_origin_chk`가 `list`, `report_discovery`만 허용한다(마이그레이션 `0007`). Phase 1 수집(폴링·백필)은 `list`를 쓴다.
  - **피드 불변식: 공시는 Phase 1 수집이 목록에서 본 경우에만 /feed에 보인다.** `getFeed`의 `whereClause`와 `getFeedCompanies`의 `filing_count`가 `f.origin = 'list'`로 거른다. 알림 조인 쿼리는 숨은 행을 보지 못하고(알림 없음), 상세·원문 화면은 rcept_no 조회라 숨은 행도 열린다(P2-M4 인용에 필요하고 공개 DART 데이터다).
  - 승격: `origin='list'`로 저장하다 `origin='report_discovery'` 행과 충돌하면 같은 트랜잭션에서 `origin='list'`, `is_backfill`=이번 수집 값, `first_seen_poll_run_id`=비어 있을 때만 채움으로 갱신한다. `inserted:false`로 반환하고 알림은 만들지 않으며 `first_seen_at`은 유지한다. 탐색은 사업보고서(`periodic_report`, 알림 비대상)만 넣으므로 승격이 알림을 놓치지 않는다. 이 불변식은 `selectReportCandidates`가 사업보고서 기본 이름만 통과시켜 강제하고 테스트한다.
- 검토한 대안: 별도 보고서 저장소(FK 없음)는 `filing_document`, `document_file`, `document_paragraph`와 추출기 쓰기 경로를 중복시킨다. 탐색 행을 피드에 보이게 하는 방식은 비범위와 충돌한다. 백필 이후로 탐색 순서를 강제하는 방식은 백필 실패와 탐색이 먼저 새 A001을 보는 경합에서 깨진다. `is_backfill`만으로 숨기는 방식은 90일 안의 폴링 행과 구분되지 않는다.
- 선택 이유: 분류, 정정 연결, FK를 그대로 재사용하고 피드 쿼리 변경은 조건 한 줄이다. 불변식이 단순해 누락된 소비자를 찾기 쉽다(`FROM filing`, `JOIN filing`을 점검했고 목록 소비자는 `feed.ts`뿐이다).
- 영향: 폴링의 `items_new`가 승격된 행만큼 적게 센다(문서화됨). 폴링·백필의 충돌 경로(이미 본 항목마다)에 승격 `UPDATE`가 왕복 1회 추가된다(code F2, LOW, 이월). 롤백 SQL은 이전 코드에서 숨은 행이 피드에 보이게 되므로 `origin='report_discovery'`이면서 알림·원문이 없는 행을 지운다([데이터 모델](DATA_MODEL.md)). 기록: [기능 기록](features/2026-12-10-phase2-report-qa.md) P2-M1.

## ADR-056: 보고서 탐색 트리거(D3)는 스케줄러 스윕 하나로 처리한다 (PD-5)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: D3(자동 색인)은 회사 추가와 폴링의 새 A001 감지를 트리거로 한다. 업그레이드 시 이미 있는 관심 회사, 중단·소프트 상한 해제 후 재개(S13), 실패 백오프도 같은 경로가 필요하다.
- 결정: `src/core/reports/sweep.ts:enqueueDueReportDiscoveries`를 `scheduleJobs`의 `!softCapReached` 블록(중단이면 이미 반환)에서 `requeueDocuments` 뒤에 호출한다. `schedule.reports`가 있을 때만 돈다. 활성 `workspace_member`가 있는 회사가 아래 중 하나이면 대상이다: `last_success_at IS NULL`(추가, 업그레이드), `last_success_at < effective_from`(재추가), `origin='list'` 사업보고서가 `last_success_at` 뒤에 처음 저장됨. 그리고 쿨다운(`last_attempt_at`과 `consecutive_failures` 기준 15분/1시간/6시간/24시간)을 지나고 활성 `report-discover:{corpCode}` 작업이 없어야 한다. 틱당 50곳 상한. 소프트 상한·halt와 취소는 연속 실패로 세지 않고, 예상하지 못한 오류(`internal_error`)는 센다(수정 사이클 1). `REPORT_DISCOVERY_ENABLED=false`면 `main.ts`가 `schedule.reports`를 생략한다(D3 운영 스위치).
- 검토한 대안: `insertMember`와 `persistFiling`에 훅을 넣는 방식은 알림 트랜잭션과 워크스페이스 서비스에 결합을 만들고 업그레이드·재개·백오프를 따로 처리해야 한다. 별도 크론은 기존 스케줄러 게이팅(중단, 소프트 상한)을 중복한다.
- 선택 이유: 하나의 메커니즘이 모든 트리거와 재개를 덮고 `jobs` dedupe로 중복이 막힌다. 지연은 최대 한 틱(30초)에 `dart` 레인 대기를 더한 정도다. 탐색이 넣은 행은 `origin='report_discovery'`이고 `first_seen_at`이 `last_success_at` 이하라 탐색이 스스로를 다시 트리거하지 않는다.
- 영향: 업그레이드 직후 모든 활성 회사가 한 번에 대상이 된다(회사당 `list.json` 약 1회와 `document.xml` 약 1회, `dart` 레인에서 폴링 뒤 순차, 우선순위 -5). 최종 실패한 최신 보고서는 자동 재시도하지 않는다(P2-19 관리자 재시도는 P2-M2). 쿨다운 도우미는 `core` → `worker` 임포트 순환을 피하려고 `backfillResumeCooldownMs`와 같은 단계로 복제했다.

## ADR-057: D10 `llm` 레인 우선순위 조정은 P2-M2로 미룬다 (PD-10)

- 날짜: 2026-12-10
- 상태: 대체됨 (2026-12-10, [ADR-061](DECISIONS.md))
- 배경: D10은 단일 `llm` 레인(동시성 1)에서 답변 > 요약 > 색인 순 우선순위를 요구한다. P2-M1에는 `llm` 레인 작업이 추가되지 않는다.
- 결정: `summary.generate` 우선순위 변경을 P2-M1에서 하지 않는다. P2-M2와 P2-M3에서 `qa.answer` 20 > `summary.generate` 10 > 보고서 색인 작업 0으로 정한다(모두 `llm` 레인). P2-M1은 `dart` 레인에서 보고서 탐색과 보고서 `document.fetch`를 -5로 두어(폴링 10 > 이벤트 `document.fetch` 5 > 백필 0 > 보고서 -5 > `master.market_sync` -10) 같은 취지를 적용했고 클레임 순서를 통합 테스트로 고정했다.
- 검토한 대안: 지금 `summary.generate` 우선순위를 바꾸는 방식은 효과가 없고 P2-M2에서 다시 검증해야 한다.
- 선택 이유: 효과 없는 변경을 두 번 검증하지 않는다.
- 영향: P2-M2 계획이 우선순위 값과 색인기 선택 불변식(`is_current AND index_status='queued'`)을 함께 다룬다.

## ADR-058: 청크와 임베딩을 `report_chunk` 한 테이블에 두고 `report`에 색인 메타데이터를 둔다 (PD-11)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: P2-M2(이슈 #60)가 보고서 청크와 bge-m3 임베딩을 저장해야 한다. P2-5는 청크당 임베딩이 정확히 1개일 것을, P2-7은 부분 색인이 `ready`가 되지 않을 것을 요구한다.
- 결정: `report_chunk(report_id, chunk_no, file_name, start_seq, end_seq, heading_path, table_context, body, embedding vector(1024) NULL, embedding_model, embedded_at)`, PK `(report_id, chunk_no)`, GIN `report_chunk_body_trgm_idx`, `report` 삭제 시 CASCADE. 임베딩 세 열은 모두 NULL이거나 모두 값이 있어야 한다(`report_chunk_embedding_chk`). `report`에 `chunk_count`, `chunker_version`, `embed_model`, `indexed_at`를 두고 CHECK `report_ready_chk`가 `ready`에 이 메타데이터를 강제한다. 임베딩 입력은 `heading_path`·`table_context`·`body`로 `buildEmbedText`가 결정적으로 다시 만들므로 저장하지 않는다. HNSW·IVFFlat은 만들지 않는다(ADR-054). 마이그레이션 `0008_p2_chunks`.
- 검토한 대안: 청크 테이블과 임베딩 테이블 분리(청크당 1개를 구조로 보장하지 못하고 모델 변경 시 행이 늘어남), 임베딩 입력 텍스트 저장(중복 저장), `ready` 보장을 코드에만 두기(DB가 보장하지 않음).
- 선택 이유: 한 행에 임베딩이 있으면 P2-5가 구조적으로 성립하고, 진행률은 "현재 모델 임베딩이 없는 행"이며, 모델 변경은 제자리 UPDATE라 새 행이 없다. DB CHECK가 부분 색인의 `ready`를 막는다.
- 영향: 큰 보고서 1건에 약 1,150–1,200행, 보고서당 약 7–10 MB(전체 11개 회사 약 100 MB). 롤백은 `report_chunk`를 지우므로 손실이 있으나 재색인으로 복구된다. 롤백 순서는 0008 → 0007 → 0006 → 0005 → 0004다. 대체된 `ready` 보고서는 청크를 이력으로 남기므로 P2-M3 검색은 `is_current`와 `ready`로 걸러야 한다. 대체된 비-ready 보고서의 부분 청크는 그 보고서의 `report.index` 작업이 실행될 때만 지워지고 작업이 없으면 남는다(수용한 잔여 위험, [데이터 모델](DATA_MODEL.md)). 기록: [기능 기록](features/2026-12-10-phase2-report-qa.md) P2-M2.

## ADR-059: 청커 규칙 — 제목 병합과 2,000자 분할 (PD-12, 수정 사이클 1)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: 스파이크 청커는 제목만 있는 청크를 만들었고(1,200개 중 54개) 문단 1개를 최대 4,000자까지 한 청크로 허용했다. 실측(P2-M2 실제 색인)에서 Ollama 0.40.18 기본값의 입력 1개당 실제 한도는 4,096 토큰이 아니라 배치 크기 2,048 토큰이었고, 청크 1,153개 중 3개가 한도를 넘어 `truncate:true`로 조용히 잘렸다([스파이크 정정](research/2026-12-10-p2-m0-spike.md)).
- 결정: `src/core/reports/chunk.ts`(순수·결정적, `CHUNKER_VERSION = 1`). 목표 1,000자, 문단 경계, 수준 1–3 제목에서 분리, 파일 하나 안에서만 묶음. 연속된 제목 문단은 서로, 그리고 다음 본문과 병합한다(제목만 있는 청크 방지, 파일 끝 제목 묶음과 목표를 넘는 제목 묶음은 예외). 본문 문단이 `CHUNK_MAX_CHARS = 2000`을 넘으면 문장 경계(없으면 공백, 없으면 하드 컷, 서로게이트 쌍 보호)로 조각을 내어 조각마다 한 청크가 된다. 제목 버퍼가 다음 본문을 받을 때 첫 조각이 제목과 합쳐진다. 불변식: `body` ≤ 2,000자, 임베딩 입력 ≤ 2,275자. `truncate:true`는 안전망으로 유지한다. `CHUNKER_VERSION`은 청크가 담긴 빌드가 배포된 적이 없어 1로 유지했고, 이후 올리면 스윕이 현재 `ready` 보고서를 다시 색인한다.
- 검토한 대안: 4,000자 단일 문단 청크 유지와 `truncate:true`에 의존(말미가 조용히 잘림), Ollama에 `num_batch`·`num_ctx` 상향 전달(환경 의존적이고 러너 메모리가 변함), 합성 입력만으로 한도 검증(실데이터 토큰 비율이 더 높음).
- 선택 이유: 청크 시간에 한도를 지키면 환경 설정에 의존하지 않고 잘림이 없다. 최악 합성 입력 926 토큰, 실데이터 최대 비율 0.756 토큰/글자로 환산해 약 1,720 토큰으로 한도 안이다.
- 영향: 한 문단이 연속된 여러 청크에 들어갈 수 있어 seq 범위로 다시 읽은 문단은 `body`보다 길 수 있다. 숫자·라틴 문자가 매우 많은 내용은 약 0.9 토큰/글자까지 갈 수 있어 약 2,050 토큰에 닿을 수 있다(잔여 위험, `truncate:true`가 방어). 실제 보고서 청크 수는 1,153개다(스파이크 1,200개).

## ADR-060: 러너 수준 양보 프리미티브 — `YIELD_JOB`, `yieldJob`, 실패 순번 백오프 (PD-14, 수정 사이클 2)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: 큰 보고서 1건의 색인은 GPU 약 2–2.3분이다. D10과 ADR-054는 단일 `llm` 레인에서 색인이 요약과 답변을 오래 막지 않도록 64–128청크 단위로 레인을 양보하라고 한다. 핸들러가 같은 dedupe 키로 연속 작업을 등록하면 실행 중인 자기 자신과 dedupe된다.
- 결정: `JobHandler`가 `Promise<void | JobOutcome>`을 반환할 수 있고 `YIELD_JOB`을 반환하면 러너가 하트비트를 멈추고 `yieldJob(db, id, {workerId, attempt, now})`를 호출한다. 이 함수는 임대 펜싱된 `UPDATE`로 작업을 `queued`로 되돌리고 `max_attempts`를 1 올리며 `run_after`는 그대로 둔다. 작업은 계속 활성이라 dedupe 키가 중복 등록을 막고, `attempts`는 단조 증가하며, 양보는 실패 예산을 쓰지 않는다. 다음 claim에서 우선순위가 더 높은 작업이 먼저 나가고, 같은 우선순위 안에서는 `run_after`가 이른 이 작업이 이어져 한 보고서가 끝나야 다음이 시작된다. 기존 핸들러는 `void`를 반환하므로 동작이 같다. `report.index` 핸들러는 `failureOrdinal(job, baseMaxAttempts) = max(1, attempts - (maxAttempts - base))`로 양보를 뺀 실패 순번을 구해 `RetryJobError(고정 메시지, exponentialBackoffMs(순번, 1분, 10분))`로 1분 → 2분 대기를 적용한다. 러너의 기본 백오프(`attempts` 기준)는 모든 큐에서 그대로다.
- 검토한 대안: 핸들러가 같은 키로 연속 작업 등록(자기 자신과 dedupe됨), 단위마다 다른 dedupe 키(활성 검사가 LIKE 또는 두 키가 필요하고 틈이 생김), 긴 단일 작업(레인을 2–2.3분 막음), `RetryJobError(0)`(실패 예산을 쓰고 `last_error`를 씀), 러너에서 실패 순번 일반화(일부 큐가 enqueue 시점에 `max_attempts`를 바꿔 러너가 기준값을 알 수 없음).
- 선택 이유: 작은 일반 프리미티브로 중복 방지와 우선순위 반응성, 실패 예산을 모두 지킨다.
- 영향: 보고서 1건당 `max_attempts`가 약 20(양보 횟수만큼) 늘어난다(`jobs_attempts_chk`는 1 이상만 요구해 문제없음). 예상하지 못한 오류(DB 오류, 검증 실패)는 러너의 `attempts` 기준 백오프를 쓰므로 양보가 쌓이면 최대 10분까지 대기할 수 있다(드문 경로, [데이터 모델](DATA_MODEL.md)에 기록). 실제 색인에서 19개 단위와 18회 양보가 확인됐다.

## ADR-061: D10 `llm` 레인 우선순위 확정 — `qa.answer` 20 > `summary.generate` 10 > `report.index` 0 (PD-17)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: [ADR-057](DECISIONS.md)이 우선순위 조정을 P2-M2로 미뤘다. P2-M2는 `llm` 레인에 색인 작업을 처음 추가한다.
- 결정: `summary.generate`의 큐 정의에 `priority: 10`을 둔다(`enqueueJob`이 모든 등록 지점에 정의 값을 적용해 호출부 변경이 없다). `report.index`는 0, `qa.answer`의 20(`QA_ANSWER_PRIORITY`)은 P2-M3용 예약 상수로만 둔다(큐는 추가하지 않음). 클레임 순서는 통합 테스트로 고정했고, 레인 동시성 1에서 두 핸들러가 동시에 돌지 않는 것도 테스트한다.
- 검토한 대안: 우선순위를 두지 않고 `run_after`·`id` 순서만 사용(색인이 요약보다 먼저 나갈 수 있음).
- 선택 이유: 요약이 색인에 굶지 않고, 양보 프리미티브(ADR-060)와 함께 레인 대기를 64청크 단위로 제한한다.
- 영향: 업그레이드 시점에 이미 큐에 있던 `summary.generate` 행은 우선순위 0을 유지해 그 동안 색인과 `run_after`·`id`로만 경쟁한다(새 등록은 모두 10). 이전 코드에는 우선순위 10 행이 무해하다. 답변 1건마다 모델 교체 약 8.5초 예산은 ADR-054 그대로다.

## ADR-062: 임베딩은 텍스트 제공자와 독립이고 `llm_call` 원장에 기록하지 않는다 (PD-19)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: D11은 임베딩 모델을 Ollama bge-m3로 env에서 정하고 생성 제공자와 독립이라고 했다. 색인 1건에 `/api/embed`를 약 75회 호출한다.
- 결정: `report.index`는 `resolveProviderConfig`나 `readEffectiveProvider`를 부르지 않고 `deps.reportIndex`(`fetch`, `OLLAMA_BASE_URL`, `OLLAMA_EMBED_MODEL`)만 쓴다. 그래서 `LLM_PROVIDER`가 `none`·`anthropic`·`openai`여도 색인이 돈다. 호출은 `llm_call`에 기록하지 않고 일일 상한(`LLM_DAILY_CAP`)에도 집계하지 않는다. `fetch`에는 기본값이 없어 통합 테스트가 실제 Ollama에 닿을 수 없다. 모델명은 `report.embed_model`과 글자 그대로 비교한다. 모델을 바꾸면 스윕이 현재 `ready` 보고서를 제자리에서 다시 임베딩한다. `REPORT_INDEX_ENABLED=false`는 핸들러와 스윕을 모두 생략한다(D3 운영 스위치).
- 검토한 대안: `llm_call`에 임베딩 호출 기록(호출 수가 많아 원장이 불어나고 상한이 요약 용도와 섞임).
- 선택 이유: 호출은 로컬이고 무료이며, 연결 테스트·모델 갱신을 원장에서 제외한 [ADR-032](DECISIONS.md)의 선례를 따른다. Q&A 원장(P2-13)은 답변용이다.
- 영향: 임베딩 호출 수와 비용은 원장으로 보이지 않고 로그의 건수·시간으로만 본다. 모델 변경 중에는 보고서가 질의 가능하지 않다(P2-M3은 `ready`만 사용).

## ADR-063: 관리자 재색인과 관리자 전용 실패 목록 (PD-18)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: [ADR-056](DECISIONS.md)이 최종 실패한 최신 보고서의 자동 재시도가 없다는 공백을 P2-M2의 관리자 재시도(P2-19)로 넘겼다. `/status` 공개 범위는 [ADR-047](DECISIONS.md)이 정한다.
- 결정: `POST /api/admin/reports/{reportId}/reindex`(본문 없음, 관리자 + `X-Requested-With`). 판정 순서 401 → 403 → 429(`admin.mutation`) → 400 → 404 → 409 `already_indexing` → 409 `not_retryable` → 202 `{jobId}`. 한 트랜잭션에서 보고서 행을 `FOR UPDATE`로 잠그고 `queued`로 바꾼 뒤 `report.index` 작업과 감사 행 `report.reindex`(target `rcept_no`)를 쓴다. 이미 쓴 청크·임베딩은 남겨 작업이 이어 처리한다. `ready` 보고서는 재색인 대상이 아니다. 방문자에게는 집계(`reportChunks`, `reportIndexProgress`)만 공개하고, 보고서별 실패 목록 `StatusDTO.reportIndexFailures`는 관리자에게만 채우며 방문자에게는 `null`이다(쿼리도 실행하지 않음). 페이지가 RSC 경계 전에 `rceptNo`와 원시 오류 코드를 제거한다.
- 검토한 대안: 실패한 보고서의 자동 재시도(영구 실패를 반복해 GPU를 쓰고 원인을 숨김), 방문자에게 실패 목록 공개(회사명·오류 코드 노출, ADR-047 위반).
- 선택 이유: 기존 M6 관리 작업 패턴(세션·CSRF·요청 제한·감사)을 그대로 따라 라우트 1개, 서비스 1개, 쿼리 1개, 컴포넌트 1개로 끝난다.
- 영향: 라우트 파일이 19 → 20개로 늘고 `ApiErrorCode`에 `already_indexing`, `not_retryable`이 추가된다. 활성 작업 없이 `queued`이고 최신 작업이 `dead`인 보고서는 스윕이 `failed/index_interrupted`로 바꿔 목록에 보이게 한다. 원문 수집 실패 보고서는 "원문 수집 후 재색인 가능"으로 표시되고 버튼이 없다. 기록: [API 명세](API.md), [기능 기록](features/2026-12-10-phase2-report-qa.md) P2-M2.

## ADR-064: Q&A 저장 모델 — 답변 문장당 1행 `qa_answer`와 제네릭 `citation` 재사용 (PD-22)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: Q&A 답변은 1–5개 문장이고 문장마다 검증된 인용 1–3개를 가진다(D5). M5 요약은 글머리표마다 `citation`(`owner_type='summary_bullet'`)을 쓰고 `owner_type` CHECK는 이미 `qa_answer`를 허용한다. 일일 상한은 `llm_call`로 센다.
- 결정: 마이그레이션 `0009_p2_qa`가 `qa_question`(질문 1건당 1행, 상태·진단·`llm_call_id`·`output_raw` 봉투)과 `qa_answer`(문장 1개당 1행, `(question_id, seq)` 유니크, `number_warning`)를 추가한다. 인용은 제네릭 `citation`에 `owner_type='qa_answer'`, `owner_id = qa_answer.id`, `rcept_no` = 보고서의 `rcept_no`로 저장한다(DDL 없음). `llm_call`도 DDL 없이 `purpose='qa_answer'`를 쓴다. 소유자 FK가 없으므로 저장·삭제 때 인용을 명시적으로 먼저 지운다. 질문당 호출 1회는 `qa_question_llm_call_uq`와 상태 기계로 보장한다.
- 검토한 대안: 답변 전체를 `qa_question`의 JSON 열에 저장(인용을 뷰어의 `citation` 해석에 재사용할 수 없고 문장별 쿼리가 어려움), Q&A 전용 인용 테이블(뷰어와 검증기 재사용 불가), `llm_call` 연결 없이 시각으로만 상한 계산(삭제 후 상한 집계가 깨질 수 있음).
- 선택 이유: 뷰어 `getSource`가 `summary_bullet`에 `qa_answer`만 더해 그대로 동작하고, 질문을 지워도 `llm_call` 원장이 남아 일일 상한 집계가 유지된다.
- 영향: 새 테이블 2개와 새 삭제 규약(인용 → 답변 → 질문 순). 롤백은 `qa_answer` 인용과 `qa.answer` 작업을 지우지만 `llm_call` 원장과 감사 행은 남긴다([데이터 모델](DATA_MODEL.md)). 기록: [기능 기록](features/2026-12-10-phase2-report-qa.md).

## ADR-065: 대기 질문은 앱 전체에서 1건이고 자동 재시도는 없다 (PD-23, PD-25, PD-30)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: D9는 Q&A 전용 상한과 대기 질문 최대 1건을 정했고, P2-18은 시간 초과·전송 오류를 자동 재시도하지 않는 `failed`로 정했다. GPU 한 장과 단일 `llm` 레인(D10)이라 질문이 쌓이면 모두 늦어진다.
- 결정: 상수 식 `((true))`에 대한 부분 유니크 인덱스 `qa_question_pending_uq`(`WHERE status IN ('queued','generating')`)로 DB가 대기 질문 1건을 강제한다. 라우트는 먼저 조회해 409 `already_pending`을 돌려주고, 동시 경합에서 `23505`(제약 이름까지 확인)가 나면 같은 409로 바꾸며 그 트랜잭션은 아무것도 남기지 않는다. `qa.answer` 큐는 `maxAttempts 1`이다. 작업이 죽으면 스윕이 활성 작업 없는 `generating`·`queued` 질문을 `failed/lease_expired`로 바꾸고 `pending` `llm_call`을 같은 트랜잭션에서 `failed`로 정리한다. 제공자 요청을 다시 보내지 않는다. `generating` 질문은 삭제할 수 없고(409 `question_pending`) `queued` 질문은 삭제할 수 있다.
- 검토한 대안: 질문 큐잉(여러 건 대기, GPU 대기 시간이 길어지고 사용자가 상태를 추적하기 어려움), 앱 수준 확인만 사용(경합에서 두 건이 생길 수 있음), 자동 재시도(제공자를 두 번 호출해 상한과 비용이 어긋나고 숨은 재시도가 생김), 스윕이 질문을 다시 큐에 넣기(같은 이유).
- 선택 이유: DB가 불변식을 보장하고 외부 호출은 질문당 최대 1회라 비용·상한 계산이 결정적이다. 스윕이 모든 대기 질문의 종료를 보장해 슬롯이 영원히 막히지 않는다.
- 영향: 사용자는 이전 질문이 끝나거나 삭제될 때까지 새 질문을 할 수 없다(P2-M4 UI에서 안내). 실패한 질문은 새 질문으로 다시 해야 한다. 잠금 순서 `llm_call → qa_question`(실패·스윕)과 `qa_question → qa_answer → citation`(저장·삭제)은 [데이터 모델](DATA_MODEL.md)에 기록했다. 스윕과 저장이 겹치는 좁은 창은 PostgreSQL이 한쪽을 중단하고 결과는 일관되며 다음 tick이 정리한다(문서화만 하고 동작은 바꾸지 않음).

## ADR-066: Q&A 일일 상한은 `LLM_DAILY_CAP`과 별도이고 advisory lock 아래에서 센다 (PD-29)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: D9는 Q&A 전용 상한(환경 변수, 기본 50)을 정했다. 요약 상한(`LLM_DAILY_CAP`)은 이미 `filing_summary` 호출만 센다. `/status`의 `llmCallsToday`는 `llm_call` 전체였다.
- 결정: `QA_DAILY_CAP`(공통 env, 기본 50, 0이면 모든 질문이 `cap_exceeded`)은 오늘(KST) `purpose='qa_answer'` 호출만 센다. 핸들러가 임베딩 전에 잠금 없이 사전 확인해 GPU 작업을 아끼고, 예약 트랜잭션이 `pg_advisory_xact_lock(hashtext('qa_daily_cap'))` 아래에서 다시 센 뒤 `llm_call`을 `pending`으로 넣는다(요약의 `llm_daily_cap` 키와 별도). 상한 도달은 `cap_exceeded`로 끝나고 제공자는 호출하지 않으며 다음 날 자동 재시도하지 않는다. 임베딩 호출은 세지 않는다. `/status`는 `qaCallsToday`·`qaDailyCap`을 추가하고 **`llmCallsToday`는 `filing_summary`만 센다**(`LLM_DAILY_CAP`과 같은 기준).
- 검토한 대안: 요약과 Q&A를 하나의 상한으로 합산(요약이 질문을 막거나 반대), 잠금 없는 확인만(동시 질문은 1건뿐이라 실제 경합은 드물지만 요약 상한과 같은 방식의 보장이 없음), 임베딩 호출도 세기(로컬·무료이고 단일 대기 규칙과 요청 제한이 이미 상한을 둠).
- 선택 이유: 두 집계가 `purpose`로 서로소라 한쪽이 다른 쪽을 소진하지 않는다. 두 집계 모두 `llm_call_kst_date_purpose_idx`를 쓴다.
- 영향: `llmCallsToday`의 의미가 바뀐다(Q&A 호출이 없으면 값 동일). P2-M4가 "오늘 Q&A 호출 n / 상한"을 표시하고 기존 "오늘 LLM 호출" 라벨을 요약 의미로 바꾼다. 침해된 관리자 세션이 임베딩으로 GPU를 쓰는 위험은 단일 대기 규칙과 `admin.mutation` 요청 제한이 제한한다.

## ADR-067: 하이브리드 검색 — 보고서 범위 정확 벡터 + `pg_trgm` 키워드, RRF, 키워드 레그 지연 기록 (PD-26)

- 날짜: 2026-12-12
- 상태: 유효
- 배경: P2-M0이 ANN 없이 정확 정렬과 벡터 + `pg_trgm` RRF 하이브리드를 권고했다([ADR-054](DECISIONS.md)). 검색 SQL의 목표는 p95 200 ms였다.
- 결정: 모든 레그는 `c.report_id = $reportId`와 `report`의 `is_current AND index_status='ready'` 조인으로 한정하고 `embedding_model`이 설정된 임베딩 모델과 같은 청크만 벡터 비교한다(질문은 `OLLAMA_EMBED_MODEL`로 임베딩해 같은 공간에서 비교). 벡터 레그는 정확 정렬 상위 50, 키워드 레그는 질문에서 뽑은 키워드(최대 `QA_MAX_KEYWORDS=8`)의 `word_similarity` 합 상위 50(`<%` 연산자로 GIN 사용). `fuseRrf`가 RRF(k=60)로 결합해 상위 24개를 문단 단위로 해석하고 12청크(최대 12,000자, 설정의 입력 예산 이내)까지 채운다. 이 상수들은 env가 아니라 코드 상수이며 P2-M5가 조정한다. 보고서가 바뀌어 발췌가 0개이거나 예산 때문에 하나도 못 넣으면 `report_not_ready` 또는 `context_budget_too_small`로 끝난다.
- 검토한 대안: HNSW 인덱스(보고서 범위 쿼리에서 플래너가 쓰지 않음, ADR-054), 벡터 단독(숫자·표 질문에 약함), 키워드 단독(스파이크 표본에서는 더 높았으나 의역 질문에 약하고 표본이 키워드 쪽으로 편향됨, P2-M5에서 재평가), 재순위 모델(비범위).
- 선택 이유: 보고서 1건 범위(D4)라 정확 정렬이 충분히 빠르고(벡터 레그 실제 약 8 ms) 재현율이 정확하다.
- 영향: **알려진 성능 격차**: 합성 5만 청크 테스트에서는 키워드 레그가 약 17 ms였지만 실제 삼성전자 보고서(청크 약 1,200개, 키워드 4개)에서는 중앙값 724–760 ms, 최대 892 ms였다(`word_similarity`의 CPU 비용, 키워드 8개면 약 1.5–2초 예상). 분 단위 답변(실제 종단 51–78초)에서는 허용 가능하다고 판단했지만 PD-26의 p95 200 ms 목표는 미충족이다. P2-M5 후속 선택지: (1) 키워드×청크마다 `LATERAL`로 `word_similarity`를 한 번만 계산, (2) `QA_MAX_KEYWORDS` 축소, (3) 문서 빈도가 높은 키워드 제외, (4) 목표를 벡터 레그 기준으로 다시 쓰기. P2-M5의 골든 질문 평가에서 하이브리드 대 키워드 단독도 다시 비교한다.
- 갱신 (2026-12-14, P2-M5): "알려진 성능 격차"는 해소되었다. 같은 기계에서 K0(이 ADR의 `pg_trgm` 키워드 레그) 풀링 p95는 265.4 ms였고(이전 724–760 ms 기록은 재현되지 않음), 키워드 레그를 정확 부분 문자열 IDF로 바꾼 뒤 34.5 ms(대소문자 접기 포함)다([ADR-076](DECISIONS.md)). 이 ADR의 "`pg_trgm` 키워드" 결정은 대체됨 (2026-12-14, [ADR-076](DECISIONS.md)). 벡터 레그와 보고서 범위 규칙은 그대로 유효하다.

## ADR-068: 프롬프트 주입 방어 — 구분 블록, 구분자 무력화, 도구 없음, 인용 검증 (PD-27, PD-28)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: 질문과 보고서 본문은 신뢰할 수 없는 입력이다(S10). 출력이 스키마를 지키고 모든 표시 문장이 검증된 인용을 가져야 한다(D5, D6).
- 결정: 사용자 메시지는 `<question>`과 `<document>` 두 개의 구분 블록으로 나누고 시스템 프롬프트가 각 블록의 지시를 따르지 말라고 명시한다. `neutralizeQaDelimiters`가 질문, 문단, 제목 경로, 표 맥락에서 `<`를 전각 `＜`로 치환한다(`<`는 `document`·`question`(대소문자 무관) 앞에 공백·`/`가 있어도 해당). 수정 사이클 1에서 `</ document>`, `< /question>`, NBSP·U+3000을 낀 변형도 포함하도록 정규식을 넓혔다(길이 불변). 제공자 요청에 도구·함수를 넣지 않고 JSON 스키마 출력만 받는다(`schemaName: 'report_qa'`). 출력은 M5의 인용 규칙(`matchQuotes`: 정규화한 5–300자, 프롬프트에 있던 문단의 부분 문자열, 첫 출현)으로 검증하고 인용이 없는 문장은 제거하며 남은 것이 없으면 `no_evidence`다. 문장 텍스트 자체는 검증하지 않으므로 AI 라벨과 `number_warning`(ADR-069)으로 보완한다.
- 검토한 대안: 구분자 단순 포함 검사만 하기(공백 변형을 놓침), 시스템 프롬프트만 믿기, 문장 텍스트를 인용과 의미 비교(결정적이지 않음).
- 선택 이유: 주입이 성공해도 표시 가능한 결과가 검증된 인용과 스키마 안으로 제한된다.
- 영향: 방어는 위험을 줄일 뿐 없애지 않는다. 잔여(수용, 심층 방어): U+FE64 같은 호모글리프 구분자 유사 문자는 무력화하지 않는다. P2-M4는 질문·답변을 텍스트 노드로만 렌더링해야 한다(P2-20). 요약 쪽 `neutralizeDelimiters`는 바꾸지 않았다.
- 갱신 (2026-12-14, P2-M5): 위 잔여 중 U+FE64 같은 호모글리프 `<` 구분자는 이제 무력화한다([ADR-078](DECISIONS.md)). 새 잔여(Cyrillic·Greek 유사 글자, 이름 안의 zero-width)는 ADR-078에 기록한다.

## ADR-069: D7 숫자 경고 규칙 — 한국어 단위 합성 수, 연도, 일반 숫자는 인용 조각으로만 확인 (PD-28)

- 날짜: 2026-12-12
- 상태: 유효
- 배경: D7(B)은 문장 본문의 숫자가 그 문장의 인용에 없으면 경고를 표시한다(문장은 버리지 않음). 계획의 단순 비교(숫자 집합 포함)는 실제 확인에서 정상 문장 4개를 모두 경고로 만들었다("130조 1,282억원" 문장과 표의 "1,301,282"(백만 단위), "2025년" 연도). 반대로 인용 쪽 단위 후보를 넓게 쓰자 "500명"이 "5억원" 인용으로 통과했고(R2-1), 합성 수끼리 단위를 섞으면 500억 vs 5억도 통과했다(R3-1).
- 결정: `src/core/qa/numbers.ts`의 규칙. (1) 숫자는 NFKC 후 쉼표·앞 0·소수 끝 0을 정규화한다. (2) 조·억·만이 붙은 숫자가 연속(단위 감소, 공백만 사이)하면 한 합성 수로 묶고 BigInt로 정확히 계산한다(소수는 올림·반올림 없이 정확 값). (3) 문장의 합성 수는 (a) 단위 후보(1, 천, 만, 백만, 억, 조) 중 하나가 인용의 **단위가 붙지 않은** 숫자 조각에 있거나(표 단위 일치: 5억 ↔ `500`, 130조 1,282억 ↔ `1,301,282`) (b) 정확한 값이 인용의 합성 수의 정확한 값과 같을 때만 통과한다(1조 2,000억 ↔ `1.2조`, 187조 9,673억 ↔ `1,879,673억`). (4) 단위 없는 일반 숫자는 인용의 숫자 조각만으로 확인한다. (5) 연도(`년`·`년도`·`회계연도`·`사업연도` 앞 또는 `FY` 뒤의 4자리 19xx/20xx)는 인용, 질문, 보고서 사업연도에 있으면 통과한다. (6) 파싱에 실패한 합성 수와 천·백 같은 작은 단위 합성(예: 500백만원)은 해석하지 않고 종전 규칙(모든 조각이 인용에 있어야 함)을 쓴다.
- 검토한 대안: 단순 숫자 집합 비교(실제 정상 답변이 전부 경고, 경고가 무의미해짐), 인용 쪽 단위 후보를 모든 문장 숫자에 적용(R2-1: 서로 다른 숫자가 우연히 통과), 합성 수끼리도 단위 후보 비교(R3-1: 10배·100배 오류가 통과), 모델에게 숫자 확인을 맡김(비결정적).
- 선택 이유: 정상 표기 변환은 경고하지 않고 실제 불일치는 계속 경고한다. "약 35,000억 원" vs "35,000,016,135원"과 "130조 1,283억원" vs `1,301,282`는 계속 경고, 실제 Q1 문장 4개는 경고 없음.
- 영향: 보수적 한계(수용): 작은 단위 합성은 경고가 남을 수 있고, 인용의 합성 수 일부만 말하는 문장("1,282억원" vs "130조 1,282억원")도 경고를 받으며, 표 단위 일치는 본질적으로 10^k 오차를 완전히 막지 못한다(예: 5조 vs 단독 `5`). 수정 사이클 3에서 지시서의 (a)를 "인용의 모든 숫자 조각"에서 "단위가 붙지 않은 조각"으로 좁힌 근거는 [기능 기록](features/2026-12-10-phase2-report-qa.md)에 있다.

## ADR-070: `src/core/qa/**`는 워커 전용 경계이고 `normalizeText`는 공용 `src/lib`로 이동 (PD-33)

- 날짜: 2026-12-10
- 상태: 유효
- 배경: 웹 프로세스는 Ollama, LLM, OpenDART를 호출하지 않는다(ADR-005, P2-8). Q&A는 질문 임베딩과 제공자 호출을 하므로 코어 모듈이 웹에서 임포트되면 안 된다. 웹 라우트는 질문을 요약 검증기와 같은 방식으로 정규화해야 한다.
- 결정: `core/qa`를 ESLint `webOutboundPatterns`(정적·동적 임포트와 `src/proxy.ts`)와 `no-outbound-static` 테스트의 금지 목록에 추가하고 `qa-boundary-lint` 테스트가 `src/server`, `src/app/api`, `src/components`의 위반 픽스처를 검사한다. `normalizeText`는 임포트가 없는 동형 모듈 `src/lib/normalize-text.ts`로 그대로 옮기고 `src/core/documents/normalize.ts`는 이를 다시 내보낸다(`EXTRACTOR_VERSION` 영향 없음, 정규식 바이트 단위 동일 확인). 웹 쪽 `src/server/qa.ts`는 `@/lib/normalize-text`, `@/db/schema/qa`, `@/core/jobs/queues`, `@/core/audit/admin-audit`, `@/core/llm-settings/repository`만 임포트한다.
- 검토한 대안: 웹이 `core/documents/normalize`를 임포트(코어 경계 예외 필요), 정규화 코드 복제(드리프트 위험), 경계를 문서 규약으로만 유지.
- 선택 이유: 기존 요약 경계(`summary-boundary-lint`)와 같은 기계적 검사로 P2-8을 강제한다.
- 영향: 새 `core` 하위 모듈이 웹 경계에 영향을 줄 때는 같은 목록에 추가해야 한다. 기록: [아키텍처](ARCHITECTURE.md).

## ADR-071: 영속화 실패 로그 위생 — 고정 메시지, SQLSTATE, 생성자 이름만 (코드 F2, DB 1, R2 선택 항목)

- 날짜: 2026-12-12
- 상태: 유효
- 배경: 결과 저장 트랜잭션이 예상하지 못한 DB 오류로 실패하면 drizzle 오류 메시지가 쿼리 파라미터(모델 출력, 답변 텍스트)를 담아 `jobs.last_error`와 로그에 들어갈 수 있다(P2-23 위반). 또한 모델 출력의 NUL과 짝 없는 서로게이트는 PostgreSQL이 `jsonb`·`text`에서 거부해 이미 쓴 호출 결과를 잃을 수 있다.
- 결정: Q&A와 요약 파이프라인의 저장 트랜잭션 catch에서 `QaNotGeneratingError` 같은 의도된 종료가 아니면 로그 `qa.persist_failed`·`summary.persist_failed`에 고정 코드, `dbErrorCode`(5자 SQLSTATE만), `errorName`(생성자 이름, 식별자 형식 64자 이하, `err.name`·메시지·파라미터는 읽지 않음)과 id만 남기고 고정 메시지 `PERSIST_FAILED_MESSAGE`를 던진다. 원래 오류는 기록하지 않는다. 저장 전에 `sanitizeStoredText`로 NUL을 제거하고 짝 없는 서로게이트를 U+FFFD로 바꾼다(`stop_reason`, `output_raw` 봉투의 `text`). 요약 검증은 원문 텍스트로 계속한다.
- 검토한 대안: 원래 오류 메시지를 로그에 남기고 길이만 줄이기(파라미터 누출 가능), 오류 로그를 완전히 없애기(원인 분석 불가).
- 선택 이유: SQLSTATE와 생성자 이름만으로 분류하기에 충분하고 문서·질문 텍스트가 노출될 경로가 없다.
- 영향: 요약 파이프라인에도 같은 위생이 적용되었다(요약 동작은 불변). 웹 라우트의 예상하지 못한 DB 오류는 이 규칙 밖이며 drizzle 파라미터를 로그에 남길 수 있다. 프로젝트 전체 `describeError` 강화가 후속 후보다([프로젝트 현황](PROJECT_STATUS.md)). `errName`은 drizzle이 오류를 감싸는 클래스(현재 `DrizzleQueryError`)에 의존하므로 라이브러리 업그레이드가 이를 바꾸면 관련 테스트가 의도적으로 실패한다.
- 갱신 (2026-12-14, P2-M5): "웹 라우트의 예상하지 못한 DB 오류는 이 규칙 밖"이라는 잔여와 `describeError` 강화 후보는 [ADR-079](DECISIONS.md)로 해소되었다. 로거와 `describeError`가 DB 오류를 공통으로 가려 웹·워커·`jobs.last_error` 모두 쿼리·파라미터·메시지를 남기지 않는다. 이 ADR의 `qa.persist_failed`·`summary.persist_failed` 규칙은 그대로 유효하다.

## ADR-072: Q&A 대기 상태 갱신은 공개 GET 라우트 대신 `router.refresh()` 폴링 (PD-37)

- 날짜: 2026-12-12
- 상태: 유효
- 배경: 대기 중인 질문은 DB 행이 바뀐 뒤 10초 안에 수동 새로고침 없이 최종 상태로 갱신되어야 하고(P2-17) 방문자도 같은 화면을 읽는다. 상태 확인용 새 공개 엔드포인트는 새 공개 표면, 보안 리뷰, README 라우트 표, `auth-mutations` 예외, 요청 제한(이월 Q5) 문제를 만든다.
- 결정: 클라이언트 컴포넌트 `QaStatusPoller`가 대기(`queued`·`generating`) 중일 때만 5초(`QA_POLL_INTERVAL_MS`)마다 `startTransition(() => router.refresh())`로 서버 컴포넌트를 다시 읽는다. 숨겨진 탭은 건너뛰고 보이게 되면 한 번 갱신하며 이전 전이가 끝나기 전에는 새 tick을 시작하지 않는다. 대기가 끝나면 효과가 정리되어 멈춘다. `role="status" aria-live="polite" aria-atomic="true"` 영역은 트리의 안정된 위치에 항상 두어 DOM 노드가 갱신 사이에 유지되고 문구만 바뀐다.
- 검토한 대안: 공개 `GET /api/qa/questions/{id}/status` 라우트(새 공개 표면과 위 부담), 긴 폴링·SSE(과한 구조), 수동 새로고침만(P2-17 위반).
- 선택 이유: 기존 읽기 모델과 ADR-047의 필드 제한을 그대로 쓰고 새 공격 표면이 없다. 대기 질문은 앱 전체에서 최대 1건(ADR-065)이고 최종 상태에서 폴링이 멈추므로 부하가 제한된다. 최악 지연은 5초 + RSC 렌더로 10초 이내다.
- 영향: 수용한 한계: 워커가 꺼져 있으면 질문이 `queued`로 남아 열린 탭이 5초마다 계속 읽는다(로컬 DB 읽기 1회, 추가 상한 없음). 새 JSON 라우트가 없으므로 라우트 파일은 22개 그대로다. 기록: [기능 기록](features/2026-12-10-phase2-report-qa.md), [API 명세](API.md).

## ADR-073: Q&A 페이지 경로와 가시성 — 공개 읽기, 관리자 전용 폼·삭제·진단, 클라이언트에는 스칼라 props만 (PD-36, PD-38, PD-39, PD-41)

- 날짜: 2026-12-12
- 상태: 유효
- 배경: D1은 질문과 답변을 방문자에게 읽기 전용으로 공개하고 질문은 관리자만 하도록 정했다. 방문자 HTML과 RSC 페이로드에 제한 필드가 없어야 한다(P2-21, ADR-047).
- 결정: 서버 렌더링 페이지 `/qa`(이력 + 관리자용 질문 폼, `?page=N`)와 `/qa/[questionId]`(`^\d{1,16}$` + 안전한 정수가 아니면 `notFound()`)를 만들고 내비게이션에 '사업보고서 Q&A'를 모두에게 보인다. 관리자 전용 데이터는 서버에서만 만든다: `getQaAskState()`는 `src/app/qa/page.tsx`의 `if (isAdmin)` 안에서만 호출하고(정적 테스트가 강제), 상세 페이지는 `includeAdminDetails: session.isAdmin`으로 읽으며, 진단 `dto.admin`은 서버 컴포넌트 `QaAdminDetails`만 렌더링한다. 클라이언트 컴포넌트는 스칼라 props만 받고(`rceptNo`·`corpCode` 없음) `@/server/contracts` 외의 `@/server/*`를 가져오지 않는다. 질문 폼은 비활성 사유를 항상 보여 주고, 일일 상한 도달은 경고만 하며 제출은 막지 않는다(워커가 권위, S7은 유효한 종료 상태). 질문·답변은 텍스트 노드로만 렌더링한다.
- 검토한 대안: `/reports/qa`(더 길고 보고서 페이지가 없음), 별도 `/qa/new`(목록 위에 폼이 들어가므로 불필요한 페이지), 관리자 데이터를 클라이언트에 넘겨 숨기기(방문자 페이로드 누출 위험).
- 선택 이유: 기존 짧은 영문 경로 관례를 따르고 서버에서 데이터를 만들지 않으면 방문자 페이로드에 제한 필드가 들어갈 경로가 없다.
- 영향: 방문자 HTML·RSC에 관리자 필드가 없음을 E2E와 정적 테스트가 검사한다. 새 클라이언트 컴포넌트는 같은 props 규칙을 지켜야 한다. 기록: [기능 기록](features/2026-12-10-phase2-report-qa.md), [API 명세](API.md).

## ADR-074: 질문 삭제는 이력 목록에서만, 목록 단위 대화상자 공급자 (PD-40, 수정 사이클 1)

- 날짜: 2026-12-12
- 상태: 유효
- 배경: 삭제 후 상세 페이지는 404가 되어 결과 대화상자가 함께 사라진다. 목록에서도 마지막 행이 삭제되면 목록 대신 빈 상태 안내가 렌더링되어, 공급자를 목록 안에 두었을 때 결과 대화상자와 포커스 복원이 사라지는 결함이 E2E(`M4-10`)에서 드러났다.
- 결정: 삭제 버튼 `QaDeleteButton`은 `/qa` 이력 행(`generating` 제외)에만 둔다. 2단계 인라인(`삭제` → `삭제 확인` / `취소`)이고 결과는 하나의 `ResultDialog`가 보여 준다. `ResultDialog`와 상태를 가진 `QaDeleteProvider`는 이력 섹션 전체(제목, 요약, 목록 또는 빈 상태 안내, 쪽 이동)를 관리자일 때 감싸는 안정된 조상에 둔다. 성공·오류 후 `router.refresh()`를 하고 포커스는 항상 렌더링되는 `#qa-history-heading`으로 돌린다. N쪽(N>1)의 마지막 행을 지워도 자동 리다이렉트는 하지 않고 "이 페이지에 질문이 없습니다"와 "첫 페이지로 이동" 링크를 보여 준다.
- 검토한 대안: 상세 페이지에도 삭제 둠(삭제 후 대화상자 소실), 행마다 공급자(행이 사라지면 대화상자가 사라짐), 마지막 쪽으로 자동 리다이렉트(대화상자 도중 이동과 상태 초기화 위험).
- 선택 이유: `isAdmin`은 새로고침으로 바뀌지 않아 공급자가 항상 같은 트리 위치에 있고, 대화상자와 포커스 복원이 행 수와 무관하다.
- 영향: `QaDeleteButton`은 공급자 밖에서 쓰면 오류를 던진다(결합을 드러냄). 삭제는 `DELETE /api/admin/qa/questions/{questionId}`(ADR-064~065)를 그대로 쓰고 `llm_call` 행은 남는다. 기록: [기능 기록](features/2026-12-10-phase2-report-qa.md).

## ADR-075: `/status` 라벨 변경 — "오늘 요약 LLM 호출"과 "오늘 Q&A 호출" 분리 (PD-42)

- 날짜: 2026-12-12
- 상태: 유효
- 배경: P2-M3부터 `llmCallsToday`는 `purpose='filing_summary'`만 세고 Q&A 호출은 별도 상한(`QA_DAILY_CAP`)으로 센다(ADR-066). 이전 라벨 "오늘 LLM 호출"은 모든 호출을 센다는 오해를 준다.
- 결정: 카드 "오늘 LLM 호출"을 "오늘 요약 LLM 호출"(값·상한·제공자 줄 그대로)로 바꾸고 "오늘 Q&A 호출"(`qaCallsToday / qaDailyCap`, 부제 `사업보고서 Q&A (KST)`) 카드를 추가한다. 공개 집계이며 방문자와 관리자가 같다. 카드 6개가 3×2로 놓이도록 `xl:grid-cols-5`를 없앴다. 새 라벨은 이전 라벨을 부분 문자열로 포함하지 않으므로 `llm-settings.spec.ts`의 로케이터도 새 라벨로 바꿨다.
- 검토한 대안: 기존 라벨을 두고 합계를 보여 주기(`LLM_DAILY_CAP` 기준과 어긋남), 한 카드에 두 값 표시(좁은 폭에서 읽기 어려움).
- 선택 이유: 각 카드가 자기 상한과 같은 기준의 호출 수를 보여 주어 한도 판단이 명확하다.
- 영향: README와 문서의 "오늘 LLM 호출"은 "오늘 요약 LLM 호출"로 정정했다. DTO 변경은 없다. 기록: [기능 기록](features/2026-12-10-phase2-report-qa.md), [API 명세](API.md).

## ADR-076: Q&A 키워드 레그를 정확 부분 문자열 IDF(K5)로 교체하고 대소문자를 접는다 (PD-50, PD-51, C1)

- 날짜: 2026-12-14
- 상태: 유효
- 배경: [ADR-067](DECISIONS.md)의 키워드 레그(`pg_trgm` `word_similarity`, GIN)는 실제 보고서(청크 1,187개)에서 P2-M3가 724–760 ms로 기록해 PD-26의 200 ms 목표를 넘는다고 알려졌다. P2-M5에서 같은 기계로 다시 쟀을 때 K0 풀링 p95는 265.4 ms(`b07`과 합성 8키워드 프로브 `P8`이 200 ms 초과, 이전 724–760 ms는 재현되지 않음)였다. 선택은 결과를 보기 전에 고정한 규칙(PD-50)으로 했다.
- 결정:
  - 규칙 ③에 따라 K5를 제품 키워드 레그로 채택한다. 질문 키워드(중복 제거)마다 청크 본문에 부분 문자열로 들어있는지(`strpos > 0`)를 보고, 점수는 `Σ ln((N+1)/(df+0.5)) · (1 + ln tf)`(N은 보고서의 청크 수, df는 키워드가 든 청크 수, tf는 겹치지 않는 출현 횟수), 정렬은 점수 내림차순과 `chunk_no` 오름차순, 상위 50개다. 키워드는 `text[]` 하나의 파라미터로 묶어 바인딩하고 `strpos`·`replace`를 쓰므로 LIKE 이스케이프가 필요 없다. 보고서 범위(`is_current`, `index_status='ready'`)와 키워드가 없을 때 쿼리 없이 빈 결과를 돌려주는 동작은 그대로다.
  - 리뷰(code F1, db F1)의 지적으로 C1 측정 뒤에 대소문자 접기를 추가했다. 키워드와 본문을 모두 `lower()`로 접는다(본문은 청크마다 한 번 접어 `strpos`·`replace`·`length`에 쓴다). 한글에는 영향이 없다. 블라인드 질문 14개의 순위는 접기 전후 바이트 단위로 같다.
  - 채택 근거: K5만 적격이었다. (a) 풀링 p95 25.3 ms(K3 927.7, K4 295.9, K1 1,447.8, K0 265.4), (b) 하이브리드 `hit@prompt` 14로 K0와 같음, (c) 하이브리드 MRR 0.723으로 K0 0.763보다 0.04 낮아 허용 0.05 안, (d) 키워드 단독 `hit@10` 10에서 11. 접기 추가 뒤 키워드 레그 풀링 p95는 34.5 ms, 벡터 레그는 5.6 ms.
  - `report_chunk_body_trgm_idx`(GIN)는 Q&A가 더 이상 쓰지 않지만 마이그레이션 없이 유지한다. 삭제 후보로 이월한다.
  - 보완 (2026-12-15, [ADR-082](DECISIONS.md)): 이 인덱스는 마이그레이션 `0010`에서 삭제되었다. 위 "유지한다. 삭제 후보로 이월한다"는 그 시점의 결정이고 지금은 대체됨 (2026-12-15, ADR-082)이다.
  - 새 마이그레이션, 새 의존성, 새 환경 변수는 없다. 검색 상수(`QA_TOP_K`, `QA_CANDIDATES_PER_LEG`, `RRF_K`, 예산, `QA_MAX_KEYWORDS`)는 바꾸지 않았다.
- 검토한 대안:
  - K0 유지(p95 265.4 ms로 목표 초과).
  - K1(한 번만 계산): 풀링 p95 1,447.8 ms로 더 느리고 `sum(real)` 합산 순서 때문에 `b02`·`b07`의 동점 순서가 달라 출력이 K0와 같지 않다.
  - K3(흔한 키워드 제외, 최대 5개): 927.7 ms로 목표 초과.
  - K4(`strict_word_similarity`): 295.9 ms로 목표 초과.
  - 저장된 `tsvector` 열이나 키워드 df 테이블(마이그레이션 필요, 별도 이슈와 사용자 승인 대상이라 제외).
  - 목표를 벡터 레그 기준으로 재정의(규칙 ④, 적격 변형이 있어 필요 없었다).
- 선택 이유: 목표(p95 200 ms)를 지키면서 순위 품질이 사전에 고정한 허용 오차 안이고 키워드 단독 재현율이 오히려 좋아졌다. 마이그레이션 없이 되돌릴 수 있다. 평가 스크립트의 K5는 제품 빌더를 그대로 호출해 평가와 제품이 어긋나지 않는다.
- 영향:
  - 비용은 보고서 한 건의 청크 수에 선형이다(약 1,200청크에서 p95 34.5 ms). 보고서가 훨씬 커지거나 회사 간 검색이 생기면 다시 평가한다.
  - `pg_trgm` GIN 인덱스는 청크 쓰기와 저장 공간 비용(실제 보고서 한 건 기준 인덱스 약 6.7 MB, 테이블 힙 약 2.3 MB)만 낸다. 삭제는 마이그레이션과 사용자 승인이 필요하고 K0 기준선 재측정이 불가능해진다는 점을 기록한다. 이월 항목으로 둔다([프로젝트 현황](PROJECT_STATUS.md), [데이터 모델](DATA_MODEL.md)). 보완 (2026-12-15): 이월 항목은 `0010`(ADR-082)으로 해소되어 K0 지연은 이제 기록과 비교할 수 없다.
  - [ADR-067](DECISIONS.md)의 키워드 레그 결정은 대체됨 (2026-12-14, ADR-076). 평가: [평가 결과](research/2026-12-14-p2-m5-qa-eval.md).

## ADR-077: 평가 방법, 게이트, 하이브리드 유지 결정 (PD-45 ~ PD-52, PD-58)

- 날짜: 2026-12-14
- 상태: 유효
- 배경: 인수 기준 P2-25는 실제 보고서에 대한 골든 질문 10개 이상에서 검색 포함률 8/10 이상과 로컬 `qwen3:8b` 답변 7/10 이상을 요구한다. [ADR-054](DECISIONS.md)와 [ADR-067](DECISIONS.md)은 하이브리드 재평가를 P2-M5로 미뤘다.
- 결정:
  - 평가는 `scripts/eval/qa-eval.ts`(`pnpm eval:qa --phase=index|restore|measure|retrieval|answer|drop`)로 로컬에서만 돌린다. 워커 프로세스와 스케줄러 없이 실제 작업 핸들러를 직접 소진하고(`report.discover`, `document.fetch`, `report.index`, `qa.answer`) 질문은 제품의 `createQaQuestion`으로 등록하므로 제품 경로 전체를 거친다. 테스트 스위트·CI와 연결하지 않는다(정적 테스트가 강제).
  - 안전장치(코드로 강제): 로컬 포트 54339의 `dart_api_eval`만 허용하고 `dart_api`·`dart_api_test`는 거부, 허용 출처 외 네트워크 차단과 모든 리다이렉트 거부, OpenDART 호출은 색인 단계에서만 최대 3회(실제 2회), 생성 제공자는 `ollama`/`qwen3:8b`만 허용(Claude·OpenAI 호출 0), 단계 종료·종료 신호 시 두 모델 언로드와 `/api/ps` 확인, 색인 캐시 덤프는 저장소 밖에 0600으로 저장.
  - 골든 질문은 원문을 보지 않고 쓰고, 정답 라벨은 순위를 보지 않은 별도 작업자가 문자열 검색으로 붙여 sha256으로 고정한다. 지표(`hit@prompt`, `hit@5`, `hit@10`, `MRR@50`)와 게이트(`ceil(0.8·n)`, `ceil(0.7·n)`), 변형 선택 규칙, 하이브리드 유지 규칙은 결과를 보기 전에 고정했다. 질문·라벨·지표만 커밋하고 보고서·답변·인용 텍스트는 커밋하지 않는다.
  - 결과: 하이브리드 `hit@prompt` 14/14(게이트 12), 답변 2회차 14/14(게이트 10)로 P2-25 통과. 키워드 단독 `hit@prompt` 11/14, MRR 0.584는 하이브리드를 앞서지 못하므로(전환 조건 `hit@prompt` +2 이상 그리고 MRR +0.10 이상에 해당하지 않음) **하이브리드를 유지한다**. 벡터 단독 MRR 0.762가 하이브리드 0.723과 같은 수준인 것은 결정이 아닌 관찰로만 기록한다.
  - 조정 예산(PD-58): 답변 게이트 실패 시 허용했던 한 번의 조정 반복은 답변 1회차에서 발견된 검증기 결함 수정([ADR-080](DECISIONS.md))에 쓰였다. 검색 상수와 프롬프트 문구는 바꾸지 않았다.
- 검토한 대안: 평가를 CI·테스트 스위트에 넣기(로컬 GPU·OpenDART가 필요해 부적합), 워커 프로세스로 실행(스케줄러가 추가 OpenDART 호출을 만들고 비결정적), 질문을 본 뒤 라벨 붙이기(편향), 키워드 단독으로 전환.
- 선택 이유: 제품 경로를 그대로 측정하면서 외부 호출과 데이터 노출을 코드로 제한한다. 사전 고정한 규칙은 결과에 맞춘 해석을 막는다.
- 영향: 표본이 작다(보고서 1건, 질문 14개, 라벨러 1명). 의역 질문이 많아지거나 다른 보고서를 추가하면 벡터 대 하이브리드를 재평가한다(이월). 상세와 한계는 [평가 결과](research/2026-12-14-p2-m5-qa-eval.md).

## ADR-078: 프롬프트 구분자 호모글리프 무력화 — 유니코드 닮은꼴 스캐너 (PD-53, [ADR-068](DECISIONS.md) 잔여 해소)

- 날짜: 2026-12-14
- 상태: 유효
- 배경: ADR-068의 `neutralizeQaDelimiters`는 ASCII `<`와 `document`·`question` 태그만 막았고 U+FE64(`﹤`) 같은 닮은꼴 구분자는 남겨 두었다.
- 결정: 정규식을 UTF-16 단위 스캐너로 바꾼다. 빠른 경로: `<` 닮은꼴이 없으면 입력을 그대로 돌려준다. `<` 닮은꼴은 `＜`(U+FF1C)·`﹤`(U+FE64)·`‹`·`〈`(U+3008, U+2329)·`⟨`·`❬`·`❮`·`˂`·`ᐸ`이다(수학 기호 `≤`는 제외). `/` 닮은꼴은 `／`·`⁄`·`∕`·`⧸`, 사이에 올 수 있는 틈은 JS `\s`(NBSP, U+3000, U+FEFF 포함)와 U+200B–U+200D·U+2060·U+00AD다. 태그 이름 글자는 코드 포인트마다 NFKC로 ASCII 한 글자로 접고(전각·혼합 대소문자, 수학용 영숫자 U+1D400–U+1D7FF 같은 보조 평면 글자 포함) `document`·`question`과 비교한다. 일치하면 `<` 닮은꼴 하나만 `＜`로 바꾼다. 출력 길이는 입력 길이와 항상 같다(예산 계산과 문자 오프셋이 어긋나지 않는다).
- 검토한 대안: 입력 전체를 NFKC로 정규화(길이가 바뀌어 문자 오프셋과 인용 위치가 어긋남), 정규식에 닮은꼴 나열(조합 수 폭발), 태그 이름 전체를 거부.
- 선택 이유: 길이 불변 1:1 치환은 프롬프트 예산과 인용 검증을 건드리지 않는다. 방어는 심층 방어이고 인용 검증(부분 문자열)과 스키마가 마지막 방어선이다.
- 영향: 수용한 잔여 위험: (1) 태그 이름 안의 Cyrillic·Greek 닮은 글자(예: U+043E), (2) 이름 안의 zero-width 문자, (3) 요약 쪽 `neutralizeDelimiters`(ADR-068에서 바꾸지 않음). 모두 인용이 프롬프트 발췌의 부분 문자열이어야 한다는 검증 때문에 인용 위조로는 이어지지 않고 답변 문구에 영향을 줄 수 있는 수준이다. 보안 리뷰 1라운드의 보조 평면 글자 지적(LOW)은 코드 포인트 단위 접기로 고쳤다. 테스트: `tests/unit/qa/prompt.test.ts`.

## ADR-079: DB 오류 로그·`jobs.last_error` 위생 — 쿼리·파라미터·메시지를 남기지 않는다 (PD-54, [ADR-071](DECISIONS.md) 잔여 해소)

- 날짜: 2026-12-14
- 상태: 유효
- 배경: ADR-071은 저장 트랜잭션의 DB 오류만 다뤘다. 웹 라우트의 예상하지 못한 DB 오류와 일반 작업 핸들러의 오류는 drizzle 메시지(쿼리 문장과 파라미터)와 pg 메시지(예: `22P02`가 값을 포함)를 로그와 `jobs.last_error`에 남길 수 있어 질문·답변 텍스트가 새는 경로가 있었다(P2-23).
- 결정: `src/core/shared/logger.ts`에 `isDbError`(duck typing: 생성자 `DrizzleQueryError`, 또는 문자열 `query`와 `params`, 또는 생성자 `DatabaseError`와 5자 SQLSTATE)와 `redactDbError`를 둔다. DB 오류는 `{name, message: '쿼리 실패(쿼리·매개변수 생략)', code(SQLSTATE 또는 null), constraint?, table?}`만 남기며 `constraint`·`table`은 식별자 형식일 때만 유지한다. SQLSTATE가 없는 연결 수준 오류(`ECONNREFUSED` 등)는 진단을 위해 `causeName`(원인의 생성자 이름, 식별자 형식)과 `causeCode`(`/^E[A-Z0-9_]{2,30}$/`)만 추가하고 원인 메시지는 남기지 않는다. `maskValue`가 이를 쓰므로 웹 `http.unhandled_error`·`http.app_error`와 워커 로그가 모두 적용된다. `describeError`(`src/core/jobs/queue.ts`)는 `Name[SQLSTATE|-/causeCode]: 쿼리 실패(쿼리·매개변수 생략) (constraint) (원인 Name)` 형식으로 `jobs.last_error`를 쓴다. DB 오류가 아닌 오류의 형식·마스킹·길이 상한은 그대로다.
- 검토한 대안: 메시지를 남기고 길이만 줄이기(값 노출), 모든 오류에서 메시지 제거(진단 불가), `summaries/generate.ts`의 `dbErrorCode`를 공용으로 옮기기(ADR-071 경로에 영향). SQLSTATE 로직은 로거에 복제했다.
- 선택 이유: SQLSTATE·제약 이름·테이블 이름만으로 운영 분류가 충분하고 사용자 텍스트가 노출될 경로가 없다. 연결 오류는 코드와 이름만으로 구분된다(code 리뷰 F2).
- 영향: DB 오류의 로그·`last_error` 문구가 바뀐다(진단 필드는 유지, 값은 제거). DB 오류가 비-Error 객체에 감싸이거나 핸들러가 새 `Error` 메시지로 복사하면 가려지지 않는다(`src/`에서는 발견되지 않음, 잔여). 5자 Node 코드(`EPIPE` 등)가 SQLSTATE로 보고되는 기존 동작은 그대로다(사용자 데이터 없음). 테스트: `logger-mask.test.ts`, `describe-error.test.ts`, `http-error-redaction.test.ts`, `last-error-redaction.test.ts`(실제 `22P02`).

## ADR-080: QA 인용 검증기가 문단 줄 머리 표지를 떼고 표지의 `para_id`를 힌트로 쓴다 (평가에서 발견된 결함)

- 날짜: 2026-12-14
- 상태: 유효
- 배경: 답변 평가 1회차에서 3개 질문이 `no_evidence`(`no_valid_citations`)로 끝났다. 프롬프트는 각 문단 줄을 `f1.p07494] ` 같은 표지로 시작하는데 `qwen3:8b`가 인용문 앞에 이 표지를 복사했고, 검증기의 부분 문자열 검사가 표지가 붙은 인용을 모두 버렸다.
- 결정: `src/core/qa/validate.ts`에서 `normalizeText` 뒤의 인용 맨 앞의 표지 하나(`^\[?f\d+\.(p\d{5})\]\s*`, 여는 `[`는 선택, 닫는 `]`는 필수)만 떼고 기존 `matchQuotes`를 그대로 적용한다. 앞에서 한 번만 적용하고 중간·반복된 표지는 건드리지 않는다. 표지가 있으면 같은 `para_id`의 포함 문단을 먼저 찾고, 없거나 모르는 `para_id`이면 기존 규칙(프롬프트 순서로 처음 포함하는 문단)으로 돌아간다. `f` 파일 번호는 쓰지 않는다. 저장되는 인용은 표지를 뗀 텍스트다. 같은 문장 안에서 표지가 있는 인용과 없는 인용이 같은 텍스트면 하나로 센다. D7 숫자 경고는 뗀 인용으로 계산하므로 표지의 숫자는 인용 숫자로 세지 않는다. 공유 `matchQuotes`와 요약 검증기는 바꾸지 않았고 프롬프트 문구와 `QA_PROMPT_VERSION`(`report-qa@1`)도 그대로다.
- 검토한 대안: 프롬프트에 "표지를 복사하지 말라" 추가(모델이 따른다는 보장이 없고 프롬프트 버전을 올려야 함), 인용 어디서든 표지 제거(정당한 본문 변조), 공유 `matchQuotes` 변경(요약 동작이 바뀜).
- 선택 이유: 남은 텍스트는 이미 문단의 정확한 부분 문자열이므로 검증기만 고쳐도 인용 무결성(정확 부분 문자열)이 유지된다. 표지는 위치가 고정이라 앞 한 번만 떼면 충분하다.
- 영향: 표지가 붙은 인용도 유효해진다(2회차 14/14). 같은 `para_id`가 여러 파일에 있고 같은 텍스트면 기존대로 첫 포함 문단에 귀속된다(잔여). 테스트: `tests/unit/qa/validate.test.ts`(+33).

## ADR-081: 스윕 순서와 죽은 `queued` 판정 — 변경 단계를 먼저, 종료 시각이 `updated_at` 이후일 때만 실패 처리 (PD-55, R2-1)

- 날짜: 2026-12-14
- 상태: 유효
- 배경: P2-M2 code R2-1: `sweepReportIndex`에서 모델·청커 변경 단계(`ready` → `queued`)가 죽은 `queued` 단계(최신 종료 작업이 `dead`이면 `failed/index_interrupted`)보다 먼저 돌아, 마지막 작업이 `dead`인 `ready` 보고서가 같은 tick에서 재색인 대신 `failed`가 될 수 있었다.
- 결정: 문장 순서를 `interrupted` → `deadQueued` → `changed` → `due`로 바꾼다. 그러면 모델·청커가 바뀐 `ready` 보고서는 `queued`가 된 같은 tick에서 작업이 등록되고(`changed`가 `due` 앞이라 종전 동작 유지) 다음 tick에는 활성 작업이 있어 `deadQueued`가 건너뛴다. 리뷰(code F3, db F2)가 지적한 `due` 상한(`REPORT_INDEX_SWEEP_LIMIT` 50) 초과분 문제는 `deadQueued`의 최신 종료 작업 서브쿼리에 `finished_at >= report.updated_at` 조건을 더해 해소한다. 보고서가 `queued`로 바뀐 뒤에 끝난 `dead` 작업만 중단으로 센다. `queued`로 가는 모든 경로가 `report.updated_at`을 갱신하고 `dead`가 되는 모든 경로가 `finished_at`을 채운다는 것을 코드로 확인했다. SQL 문장 수·인덱스(`jobs_dedupe_key_terminal_idx`)는 그대로다.
- 검토한 대안: 순서만 바꾸고 50건 초과분 허용(다음 tick까지 거짓 `failed` 가능), 새 열이나 인덱스 추가(마이그레이션 필요), `deadQueued`를 `due`와 같은 상한 안에서 처리.
- 선택 이유: 마이그레이션 없이 두 문제를 모두 닫는다. 오탐 방향이 안전하다(관련 없는 `updated_at` 갱신은 죽은 작업을 한 주기 가린 뒤 한 번 더 등록할 뿐 정상 보고서를 잘못 실패 처리하지 않는다). S12 루프(준비 단계가 계속 실패)는 롤백된 트랜잭션이 `updated_at`을 그대로 둬 계속 감지된다.
- 영향: `docs/ARCHITECTURE.md`의 스윕 순서 설명을 갱신했다. 한 tick에 변경된 보고서가 50개를 넘어도 3 tick 안에 모두 등록되는 테스트가 있다. `registerReport`의 멱등 `onConflictDoUpdate`가 `updated_at`을 갱신하면 죽은 작업이 한 주기 가려진다(수용, 잔여). 테스트: `tests/integration/worker/scheduler-report-index-sweep.test.ts`.

## ADR-082: 미사용 `report_chunk_body_trgm_idx`(trgm GIN)를 마이그레이션 `0010`으로 삭제한다 (이슈 #75, P2-M5 이월)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: [ADR-076](DECISIONS.md)이 키워드 레그를 `strpos` 기반 K5로 바꾼 뒤 이 인덱스는 Q&A 어느 경로에서도 쓰이지 않고 청크 쓰기 비용과 저장 공간(실제 보고서 한 건 기준 약 6.7 MB)만 냈다. ADR-076은 삭제를 이월 항목으로 두었고 사용자가 삭제를 승인했다. `tests/integration/qa/retrieval-plan.test.ts`는 이미 키워드 레그가 이 인덱스를 쓰지 않음을 단언한다.
- 결정:
  - 마이그레이션 `0010_p2_drop_chunk_trgm`(`DROP INDEX "report_chunk_body_trgm_idx";` 한 문장, `IF EXISTS`와 `CONCURRENTLY` 없음, 한국어 머리 주석만 추가)로 삭제한다. 스키마(`src/db/schema/reports.ts`)에서도 인덱스 정의를 지웠다. 데이터·열·제약은 바뀌지 않는다.
  - `pg_trgm` 확장은 유지한다. 회사 마스터 검색의 `corp_name_trgm_idx`가 쓴다.
  - 롤백은 `docs/DATA_MODEL.md`의 `<!-- test:rollback-0010 -->` 블록(인덱스 재생성 + 마이그레이션 기록 삭제)이며 `0010 → 0009 → … → 0004` 순서의 맨 처음에 실행한다. 테이블 전체 GIN 빌드 동안 쓰기가 잠긴다(읽기는 가능). 첫 번째 롤백 수단은 `pg_dump` 백업 복원과 이전 커밋 체크아웃이다. 롤백 SQL은 `migration-rollback.test.ts`가 실제로 실행해 검증한다.
  - 평가 스크립트(`scripts/eval/keyword-variants.ts`)의 K0(`<%`)와 K4(`<<%`)는 코드 변경 없이 0010 이후에도 돌며 순위와 `hit`는 같다. 다만 GIN 사전 필터가 없어져 **K0 지연은 P2-M5에 기록된 값(인덱스 계획)과 비교할 수 없다**. 예전 계획을 다시 재려면 0009 상태 DB를 복원하거나 일회용 `dart_api_eval`에서 롤백 블록을 실행한다. 평가 캐시 덤프 이름에는 마이그레이션 번호가 들어가므로 오래된 덤프를 재사용하지 않는다.
- 검토한 대안: 인덱스 유지(쓰기 비용과 저장 공간, 코드와 문서의 오해 유발), `DROP INDEX IF EXISTS`(이미 없는 환경을 조용히 통과시킴, 0006 선례와 어긋남), `CONCURRENTLY`(마이그레이터가 한 트랜잭션으로 실행해 불가), `pg_trgm` 확장까지 삭제(마스터 검색이 쓴다).
- 선택 이유: 데이터를 건드리지 않는 카탈로그 변경이라 위험이 작고, 신구 코드가 모두 이 인덱스 없이도 동작해 적용 순서가 자유롭다. 롤백 SQL이 테스트로 검증된다.
- 영향:
  - `DROP INDEX`는 `report_chunk`에 짧은 ACCESS EXCLUSIVE 잠금을 건다. 웹과 워커를 먼저 멈추는 README 절차를 따른다. 개발 DB `dart_api`의 `0010` 적용은 병합 후 메인 세션이 한다(`pg_dump` 백업 먼저).
  - 마이그레이션 기록 수가 10에서 11로 늘어 `migration-0008`·`migration-0009`·`migration-rollback`·`schema-constraints` 테스트가 바뀌었고 `migration-0010.test.ts`가 새로 생겼다. 저널 `when`을 다시 만들면 `DATA_MODEL.md`의 리터럴도 바꿔야 하며 롤백 테스트가 어긋남을 바로 드러낸다.
  - 기록: [기능 기록](features/2026-12-10-phase2-report-qa.md)의 "P2-M5 이월 정리 (이슈 #75)", [데이터 모델](DATA_MODEL.md), [평가 결과](research/2026-12-14-p2-m5-qa-eval.md).

## ADR-083: D7 월·일 규칙 — 인용·질문의 날짜와 보고서 기말을 근거로 월·일 숫자를 인정한다 (이슈 #75, P2-M5 이월)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: P2-M5 답변 평가에서 `number_warning`이 붙은 4개 답변 중 `b04`, `b10`은 금액이 맞는데 날짜 표기 때문에 경고가 붙은 거짓 경고였다. 문장의 "12월 31일", "1월부터 12월까지"가 인용의 "2025.01~2025.12" 같은 표기와 숫자 토큰이 달랐다. `b04`는 인용이 날짜 없는 표 합계 행이라 인용만으로는 고칠 수 없고 보고서의 사업기간(`fiscal_period`, 예: `2025.12`)이 유일한 정당한 근거였다. 같은 규칙이 실제 날짜 오류(다른 기준일, 월·일 섞기)를 가리면 안 된다.
- 결정: `src/core/qa/numbers.ts`의 `numberWarning`에 월·일 규칙을 더한다. `NumberContext`에 선택 필드 `fiscalPeriod`(`'YYYY.MM'`)를 추가하고 `answer.ts`가 `rep.fiscal_period`를 넘긴다(기존 `fiscalYear`는 유지, 호환).
  - 판정 대상: 쉼표·소수점이 없는 1~2자리 단독 숫자로 큰 단위가 없고 앞이 숫자·`.`·`,`가 아닌 토큰. 바로 뒤(공백 1개 허용)에 `월`이 오거나 "1~12월"의 앞 숫자면 월(1~12), `일`이 오면 일(1~31)이다. 합성 수(조·억·만) 규칙, 연도 규칙, 그 밖의 숫자 규칙은 그대로이고 날짜 성분은 날짜가 아닌 숫자("31명", "12개월")를 통과시키지 않는다.
  - 알려진 날짜의 출처: (1) 인용·질문 안의 점·하이픈·슬래시 날짜 `YYYY.MM[.DD]`(월·일 두 자리, `2,025.12`·`2025.5`는 날짜가 아님)와 인용·질문의 한글 날짜("2025년 6월 30일", "6월 30일", "2025년 6월", "6월"), (2) 보고서 기말 월과 그 달의 말일(윤년 반영), (3) 질문 안의 "M월 D일" 같은 월·일. 인용·질문 점 날짜의 연도는 연도 규칙의 알려진 연도에도 더한다.
  - 기말 규칙(충돌 규칙): 기말 월·말일·(월, 일) 쌍은 그 문장의 **인용 날짜 중 기말과 어긋나는 것이 하나도 없을 때만** 쓴다. 인용 날짜가 어긋난다는 것은 (a) 연도가 있고 연도.월이 `fiscal_period`와 다르거나 (b) 월이 기말 월과 다르거나 (c) 일이 있고 기말 월의 말일과 다른 것이다. 기말과 맞는 인용 날짜("2025.12", "2025.12.31", "2025년 12월 31일", "12월")는 막지 않는다. 질문 날짜는 기말을 막지 않는다. 이 규칙은 기말 날짜가 인용의 다른 기준일("2025.06.30 기준", "2025년 6월 30일 기준")을 덮지 못하게 한다.
  - 쌍 규칙: 월 토큰 바로 뒤(공백, `월`만 사이)에 일 토큰이 오는 "M월 D일"은 한 덩어리로 판정한다. 두 숫자가 모두 인용 숫자 조각에 있거나(종전 규칙) (M, D) 쌍이 알려진 날짜 하나와 같아야 통과다. 서로 다른 날짜의 월과 일을 섞어 맞추지 않는다. 단독 월·단독 일은 같은 성분이 알려진 날짜에 있으면 통과다.
  - 문장 안 다른 숫자 하나라도 실패하면 문장은 여전히 경고다(`b02` 자릿수 오류, `b06` 인용에 없는 값은 계속 경고).
- 남는 보수적(경고) 경우: 인용의 기간 시작 날짜("2025.01~2025.12"의 01, "1~12월"의 1)처럼 기말 월과 다른 인용 날짜가 있으면 기말을 막는다. 일상적 월 언급이 든 인용도 같다(예: 인용 "매년 3월 정기주주총회", 문장 "2025년 12월 31일"이면 경고, code 3라운드 정보 사항). 문장 쪽 점 날짜("2025.12.31 기준", 한국어 월·일 토큰이 아니라 조각 비교), NFKC가 `~`로 바꾸지 않는 물결표(U+223C `∼`, U+301C `〜`), 쉼표로 이은 월 목록("3월,12월")도 경고다. 모두 경고를 더할 뿐 오류를 숨기지 않는다.
- 남는 덜 엄격한(경고 누락) 경우: "YYYY년도 M월" 형태의 인용 날짜는 연도를 싣지 않아, 월이 기말 월과 같고 일이 없으며 연도만 다르면 기말을 막지 못한다(예: 인용 "2024년도 12월", 기말 2025.12). 일이 있으면 인용 쌍 자체가 근거가 되고 월이 다르면 어차피 충돌한다. "30일간" 같은 기간도 일로 보므로 30이 알려진 날짜의 일일 때만 통과한다. 경고 라벨만 누락될 뿐 인용 근거는 바뀌지 않는다.
- 검토한 대안: 인용 날짜만 인정(`b04`는 인용에 날짜가 없어 고치지 못함), 기말을 항상 인정(리뷰 1·2라운드 code F1a, R2-F1이 지적한 대로 다른 기준일 오류를 가림), 월·일을 각각 독립 판정(서로 다른 날짜의 월·일 섞기 오류 통과, F1b), 날짜 규칙 전체를 없애고 경고 유지(거짓 경고 과다).
- 선택 이유: 경고가 필요한 오류(다른 기준일, 월·일 섞기, 비날짜 숫자)는 유지하면서 `b04`·`b10` 같은 표기 차이만 줄인다. 충돌 규칙은 기말 날짜를 더 허용하지 않고 오히려 withhold만 하므로 수락 범위를 넓히지 않는다. D7은 심층 방어이며 접근 제어가 아니다.
- 영향: `NumberContext.fiscalPeriod`와 `answer.ts` 배선, `validate.ts`는 컨텍스트를 그대로 전달한다. 테스트: `tests/unit/qa/numbers.test.ts`(P1~P10, N1~N13, F1a·F1b, R2-F1·R2-F2, 잔여 고정 사례), `validate.test.ts`, `tests/integration/qa/answer-pipeline.test.ts`(`fiscalPeriod` 배선: "12월 31일" `number_warning=false`, "12월 30일" `true`). 평가 `b04`, `b10`류의 거짓 경고가 줄어든다. 새 잔여는 위 두 목록이며 [프로젝트 현황](PROJECT_STATUS.md)에 기록한다.

## ADR-084: Q&A는 `LLM_TIMEOUT_MS` 기본 300초를 요약과 공유한다 (이슈 #75, P2-M5 이월)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: P2-M5 평가에서 답변 지연이 평가 환경의 `LLM_TIMEOUT_MS` 120초에 가까웠다(`b12` 115초, `b06` 104초). 1회차의 시간 초과 4건은 이 120초 값을 평가에서 덮어쓴 것과 테스트 스위트 동시 실행 부하(load average 11~29)가 겹친 결과였다. 제품 기본값은 300,000이며(`src/core/config/env.ts`) 워커가 요약과 Q&A 양쪽에 같은 값을 넘긴다(`src/worker/main.ts`, `src/core/qa/answer.ts`).
- 결정: 별도 `QA_TIMEOUT_MS`를 만들지 않고 공유 `LLM_TIMEOUT_MS`(기본 300,000 ms)를 유지한다. 120초는 평가용 덮어쓰기였을 뿐 제품 기본이 아니다. `.env.example`의 주석을 "요약과 사업보고서 Q&A가 공유하며 시간 초과는 그 공시 또는 질문의 영구 실패(재시도 없음), 로컬 8B 모델의 Q&A 답변은 조용한 호스트에서 약 60~115초이므로 로컬 모델은 180,000 이상을 권장"으로 고쳤다. 값과 코드는 바뀌지 않는다.
- 검토한 대안: 별도 `QA_TIMEOUT_MS` 환경 변수(env·워커·answer·README·테스트를 건드리는데 구체적인 필요가 없음), 기본값 하향(조용한 호스트 최악 115초 대비 여유 감소), 값 인상(근거 없음).
- 선택 이유: 조용한 호스트의 최악 답변 115초 대비 300초는 2.6배 여유다. 하트비트가 5분 임대를 갱신하므로 임대가 생성 시간을 제한하지 않는다. 프롬프트는 `QA_CONTEXT_MAX_CHARS` 12,000자와 `LLM_MAX_OUTPUT_TOKENS` 2000으로 제한되어 질문 길이가 거의 영향을 주지 않는다. 관찰된 시간 초과는 모두 120초 덮어쓰기와 부하에서 나왔다.
- 영향: 코드 변경 없음(`tests/unit/config/env.test.ts`의 기본값 300000 단언이 그대로 통과). 로컬 모델에서 시간 초과가 나면 먼저 호스트 부하를 확인하고 값을 180,000 이상으로 둔다. 평가 문서는 120초가 평가 덮어쓰기였음을 밝힌다([평가 결과](research/2026-12-14-p2-m5-qa-eval.md)).

## ADR-085: 지연 테스트는 블록 최대 3회 중 최선의 p95로 판정하고 한도는 그대로 둔다 (이슈 #75, P2-M5 이월)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: `tests/integration/qa/retrieval-plan.test.ts`의 50k 블록(벡터·키워드 레그 각 30회, p95 < 200 ms)과 현실형 블록(예열 3 + 20회)은 호스트 부하에서 실패했다(조용한 호스트 p95 약 77 ms, 부하 12~29에서 299~345 ms). 제품 결함이 아니라 환경 노이즈였다([테스트 전략](TESTING.md)의 "불안정 테스트").
- 결정: 같은 측정 블록을 **최대 3번** 반복하고 어느 한 블록의 p95가 한도 미만이면 그 레그를 통과로 본다(`measureBlocks`, `MAX_BLOCKS = 3`). 조용한 호스트에서는 첫 블록이 통과해 추가 실행이 없다. 50k 블록은 벡터 레그와 키워드 레그를 각각 독립 판정하고, 정확성 단언(순위·길이·범위·결정성)은 **모든 블록**에서 확인한다. 실패 메시지에는 모든 블록의 p95와 `loadavg`를 담는다. `P95_LIMIT_MS = 200`, 표본 수(`SAMPLES` 30, `REAL_RUNS` 20, 예열 3), p95 정의, 측정 대상 함수(`vectorLeg`, `keywordLeg`, 벽시계 시간), 실행 계획 단언(PK만, 순차 스캔 없음, `not.toContain(TRGM_INDEX)`)은 바꾸지 않았다.
- 검토한 대안: `EXPLAIN (ANALYZE)` 실행 시간(드라이버·프로토콜을 제외하고 계측 비용이 붙으며 같은 호스트의 CPU 경쟁도 못 없앰), 예열만 늘리기(부하 급증은 못 막음), loadavg가 높으면 건너뛰기(커버리지를 조용히 잃음), 한도 상향(약화).
- 선택 이유: 호스트 경쟁은 지연을 한쪽으로만 늘리고 쿼리의 고유 비용보다 빠르게 만들 수 없다. 따라서 한 블록이라도 p95 200 ms 미만이면 그 호스트에서 제품 쿼리가 목표를 만족한다는 직접 증거다. 실제 회귀(예: 트라이그램 스캔 재도입 0.7~0.9초, 순차 스캔)는 체계적이라 모든 블록을 올려 계속 실패한다. 바뀐 것은 일시적 노이즈에 주는 시도 횟수(최대 3)뿐이다.
- 영향: 간헐 회귀가 일부 블록에만 나타나면 가려질 수 있으나 결정적 SQL 계획에서는 가능성이 낮고 계획 단언이 구조적 원인을 막는다. 모든 블록의 p95를 출력해 추세를 볼 수 있다. 0010 이후 `<%` 선택도 사전 점검은 GIN 없이 5만 행을 훑어 수 초가 늘지만 기존 300초 시간 초과 안이다(데이터 전제 조건이라 유지).

## ADR-086: Phase 3 회사 간 재무 비교 제품 결정 D1–D12

- 날짜: 2026-12-15
- 상태: 유효
- 배경: Phase 3(회사 간 재무 비교, 이슈 #78) 계획 전에 product-analyst가 사용자 결정이 필요한 항목 D1–D12를 선택지와 권장안으로 제시했다. 사용자가 12개 모두 권장안으로 승인했다. [ADR-028](#adr-028-phase-3-경쟁사-재무-비교-계획-대량-로드--필요-시-전체)을 구체화한다.
- 결정:
  - D1(A): 사업보고서(`reprt_code` 11011)만, 최근 5개 회계연도(초기 약 205회 호출). 스키마는 `reprt_code`를 유지해 분기는 설정으로 나중에 켠다.
  - D2(B): 원 주요계정 + 코드로 계산한 비율(영업이익률, 순이익률, 부채비율, 유동비율, 자기자본비율, ROE(기말 자본 기준)) + 매출액·영업이익·당기순이익 YoY. 산식을 UI에 표시한다.
  - D3(A+B): 회사별 연결 우선, 없으면 별도로 대체하고 배지와 "기준이 다름" 안내를 표시. 엄격 기준 토글을 추가로 제공한다.
  - D4(A+B): Python 없음. 비교는 `fnlttMultiAcnt`의 고정 주요계정 집합을 TS enum에 매핑하고 전체 재무제표는 `fnlttSinglAcntAll`의 표준 `account_id`를 TS 매핑 표로 정렬한다.
  - D5(A): 전체 상장사 적재. "상장"의 기본 정의는 `corp.stock_code IS NOT NULL`(스파이크로 확정).
  - D6(A): 주 1회 당해·직전 회계연도 갱신 + 관리자 "지금 갱신"(큐 등록만).
  - D7(B): 관심 회사는 전체 재무제표를 자동 선적재, 그 외는 관리자 버튼으로 조회. 방문자는 외부 호출을 일으키지 않는다.
  - D8(B): 표 + 인라인 SVG 추세 차트 1개(새 의존성 없음), 기본 단위 억원과 단위 선택기.
  - D9(A): 데이터가 적재된 상장사 두 곳이면 무엇이든 비교하며 관심 회사는 빠른 선택 칩.
  - D10(B): CSV(UTF-8 BOM, 수식 주입 이스케이프, 원 단위 원화).
  - D11(A): LLM 사용 안 함. D12(A): 저장된 비교 없음, URL이 상태.
  - 안전 가정: 비교 페이지는 공개 읽기 전용이고 모든 변경은 관리자 전용·큐 등록만이다. 결과는 `ResultDialog`, 빈 상태는 인라인, 대기 갱신은 `router.refresh()` 폴링. 기간별 출처 링크와 "출처: 금융감독원 DART"를 표시한다.
- 검토한 대안: D1-B/C/D(분기 포함, 2015년 이후 전부, 3년), D2-A/C/D(원 계정만, OpenDART 재무지표 API, 사용자 정의 산식), D3-C(연결만), D4-C/D(Python 퍼지/ML 매핑, LLM 매핑), D5-B/C(관심 회사만, 최신 연도만), D6-B/C/D(공시 시즌 일간, 이벤트 기반, 수동), D7-A/C/D(관리자 버튼만, 방문자 트리거는 ADR-005/AC27 위반, 연기), D8-A/C(표만, 차트 라이브러리), D9-B/C(한 곳 이상 관심 회사, 둘 다 관심 회사), D10-A/C(없음, XLSX 새 의존성), D11-B/C(AI 해설, 보고서 간 질문), D12-B(워크스페이스별 저장 쌍).
- 선택 이유: 호출 비용이 작고(초기 약 205회, 주간 약 82회, 일일 소프트 상한 10,000 대비) 임의의 두 회사를 비교할 수 있다. 연간·연결 우선 기준이 가장 비교 가능하다. 결정적인 TS 비율은 테스트할 수 있고 LLM의 환각 위험을 피한다. 새 런타임·의존성 없이 신뢰 경계(방문자는 외부 호출 불가, ADR-005)를 지키고 관심 회사는 항상 전체 재무제표를 가진다.
- 영향: 기능 기록 [Phase 3](features/2026-12-15-phase3-peer-comparison.md)의 인수 기준 P3-1~25와 마일스톤 P3-M0~M4의 근거다. 다음은 P3-M0 스파이크(호출 ≤150회)이며 결과로 "상장" 정의, 정정 이력, 비표준 계정 비중(D4 재검토 여부)을 확정한다. 새 마이그레이션은 사용자 승인이 필요하다. Python이 필요해지면 새 ADR이 필요하다.

> 보완 (2026-12-15, P3-M0 스파이크, 이슈 #81): ADR-086의 D1–D12는 바뀌지 않았다. 스파이크 결과로 D4는 비표준 `account_id` 비중 10.8%(기준 20% 미만)로 확정([ADR-090](#adr-090-d4-확정-python-없음과-재무지표-api의-교차-검증-전용-사용-이슈-81-p3-m0)), D5의 "상장" 정의는 [ADR-088](#adr-088-phase-3-상장-모집단-정의-stock_code-전체-요청-비교-선택기는-데이터-있는-회사만-이슈-81-p3-m0)로 구체화했고, D1의 호출 수는 41배치 기준 약 205회로 확인했다. 결과는 [스파이크 문서](research/2026-12-15-p3-m0-spike.md).

## ADR-087: `fnlttMultiAcnt` 일괄 적재 계약과 실패 처리 (이슈 #81, P3-M0)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: P3-M0 스파이크가 실제 호출 99회로 `fnlttMultiAcnt`를 측정했다([결과](research/2026-12-15-p3-m0-spike.md)). 호출 형태는 가설대로였고 세 가지 특이점이 나왔다: 한 응답에 연결(CFS)과 별도(OFS)가 모두 온다, 회사 101개는 `021`, 모든 응답이 HTTP 200이다. 그리고 2025/11011의 상장 코드 100개 배치(배치 29)가 HTTP 200 + `text/html` 오류 페이지로 **결정적으로** 실패했다(JSON·DART 상태 없음). 이분 탐색에서 100개를 반으로 나눈 요청은 모두 정상이었다(원인 미상).
- 결정:
  - 호출: `fnlttMultiAcnt.json`, `corp_code` 쉼표 목록 **최대 100**, `bsns_year`, `reprt_code`. 배치는 정렬된 코드 100개씩이다.
  - 상태 처리: `013` → 해당 배치·기간 `no_data`(실패 아님, 다음 배치 계속, P3-4). `021` → `request_error`이며 100 초과 방지가 우선이다. 호출 중단 코드(020/800/010~012/901)는 기존 가드 규칙을 따른다.
  - **HTTP 200이지만 JSON이 아니거나 DART 상태가 없는 응답은 실패로 본다**(`no_data` 아님). 같은 배치를 **절반(50개씩)으로 나누어 다시 요청**하고, 시도마다 `api_call_ledger` 행을 하나씩 쓴다. 분할 재시도도 실패하면 그 배치를 실패로 기록하고 다음 배치를 계속한다.
  - 한 응답의 CFS와 OFS 행을 모두 저장한다. 행 키는 `corp_code`, `bsns_year`, `reprt_code`, `fs_div`, `(sj_div, account_nm)`이며 `당기순이익(손실)`은 `ord`가 둘이라 `ord`를 키에 포함하거나 선택 규칙을 P3-M1에서 정한다.
  - 저장 출처 필드(P3-5): `rcept_no`, `bsns_year`, `reprt_code`, `fs_div`, `currency`, `thstrm_dt`(기간), `corp_code`, `stock_code`. 금액 문자열은 쉼표·`-`(없음)·음수를 해석한다.
  - 응답 크기는 100개 배치 약 1 MB(최대 1.24 MB)로 10 MiB 상한의 12% 이하이므로 배치 크기와 [ADR-037](#adr-037-opendart-기준-url은-https-또는-loopback-응답-본문zip-상한)의 상한은 바꾸지 않는다.
- 검토한 대안: 배치 50 고정(호출 약 2배, 100이 이미 안전한 크기), HTML 응답을 `no_data`로 처리(데이터 누락을 조용히 숨김), 항상 단일 회사 호출(약 4,000회/기간, ADR-028 위반), `fnlttCmpnyIndx` 재무지표 API로 대체([ADR-090](#adr-090-d4-확정-python-없음과-재무지표-api의-교차-검증-전용-사용-이슈-81-p3-m0)).
- 선택 이유: 측정된 응답 크기와 상태 코드에 맞고 호출 수를 최소로 유지한다(기간당 41회). HTML-200은 `013`과 달리 데이터 없음이 아니므로 구분하지 않으면 한 배치의 최대 100개 회사가 조용히 누락된다(이 중 데이터가 있는 곳의 수는 측정하지 못했다). 분할 재시도는 이분 탐색에서 실제로 우회됨을 확인했다.
- 영향: P3-3(중단·재개), P3-4(`013`), P3-5(출처 필드), P3-1(원장)이 이 계약에 맞는다. 인수 기준에 HTML-200 분할 재시도를 추가한다([기능 기록](features/2026-12-15-phase3-peer-comparison.md)). 원인이 미상이므로 P3-M1에서 모의 서버에 같은 실패를 재현해 테스트한다. 기간당 호출 수와 `SOFT_CAP_PURPOSES` 영향은 ADR-086과 같다.

## ADR-088: Phase 3 "상장" 모집단 정의: `stock_code` 전체 요청, 비교 선택기는 데이터 있는 회사만 (이슈 #81, P3-M0)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: D5는 "상장"의 기본 정의를 `corp.stock_code IS NOT NULL`로 두고 스파이크로 확정하기로 했다. 측정 결과 `corpCode.xml` 120,279건 중 `stock_code`가 있는 곳은 4,025곳이다. 2025 응답에 행이 있는 회사는 2,715곳뿐이며, 실패한 배치 29의 100곳을 뺀 실측 분모 3,925곳 기준 69.2%(요청 기준 67.5%)다. 측정된 곳 중 데이터가 없는 곳은 1,210곳이다. 행이 없는 회사 중 `company.json`으로 확인한 표본 10곳의 8곳은 `corp_cls`=`E`(KOSPI·KOSDAQ·KONEX가 아님, 상장폐지 포함)였다. `corpCode.xml`에는 `corp_cls`가 없다.
- 결정:
  - 일괄 적재는 `corp.stock_code IS NOT NULL`인 **모든 코드를 배치로 요청**한다(기간당 41회). 상장폐지 회사도 요청하되 비용이 작아 걸러내지 않는다(`corp_cls`는 회사마다 `company.json` 약 4,000회가 필요).
  - **비교 선택기와 회사 검색 결과는 재무 데이터가 있는 회사만** 보여준다(데이터 없는 상장 코드는 선택할 수 없다). URL로 직접 접근한 데이터 없는 회사는 인라인 빈 상태(P3-11, S10)다.
  - `corp_cls`로 코넥스 등을 제외하는 규칙은 지금 만들지 않는다. 필요해지면 `list.json` 시장 수집(약 25~30회)으로 `corp_cls`를 채우는 후속 작업으로 둔다.
- 검토한 대안: `corp_cls IN ('Y','K')`(회사별 `company.json` 약 4,000회 또는 `list.json` 수집 필요, 이번 예산에서 측정하지 않음), 모든 상장 코드를 선택기에 노출(약 69%만 데이터가 있어 빈 비교 유발), 데이터가 없는 코드를 요청에서 제외(신규 보고 등 변화를 놓침).
- 선택 이유: 호출은 41회로 사소해 요청 대상을 줄이는 이득이 없다. 사용자에게는 선택 가능한 회사만 보여 주는 편이 빈 비교를 막는다. 상장폐지·스팩·리츠는 데이터 유무가 자연스러운 필터가 된다.
- 영향: `/status`의 "데이터 있는 회사 수"는 요청 수(약 4,025)와 다르다(P3-18 문구 확인). 회사 검색 확장이 필요하다. N은 4,023이 아니라 4,025(2026-12-15 `corpCode.xml` 기준)이며 코드가 바뀌면 `ceil(N/100)`로 다시 계산한다.

## ADR-089: 정정은 최신 `rcept_no`만 유지하고 값은 해당 연도 보고서에서만 읽는다 (이슈 #81, P3-M0)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: 기능 기록의 열린 질문 "정정으로 대체된 값의 이력 보존 여부". LG화학 `00356361`에서 2024.12와 2022.12가 `[기재정정]` 보고서를 가지며, `fnlttMultiAcnt`와 `fnlttSinglAcntAll`은 **최신 정정본의 `rcept_no`만** 반환하고 원본 `rcept_no`는 반환하지 않았다(2024 `20250731000339`, 2022 `20230324001178`, 원본은 `list.json`에만 있음). 2025 응답의 전기 값과 2024 응답의 당기 값은 표본에서 94.6% 일치하고 5.4%(364건)는 달랐다. 2025 응답의 전전기 값과 2023 응답의 당기 값도 일치 6,253, 불일치 390(5.9%), 기준 없음 314였다(첫 실행의 이 항목은 필드명 오류로 무효였고 0회 호출 재분석으로 바로잡았다).
- 결정: 같은 회사·연도·보고서·기준의 최신 `rcept_no`와 값으로 덮어쓰고(P3-6) 값의 이력 행은 만들지 않는다. **각 연도의 값은 그 연도의 `bsns_year` 호출에서만 읽는다**(전기·전전기 열은 보조이며 연도별 값을 대체하지 않는다). 원본 응답 저장(`fin_raw_statement`)은 이력의 보조 수단으로만 쓴다.
- 검토한 대안: 값 이력 테이블(복잡도 증가, 비교 UI가 쓰지 않음), 한 번의 호출로 전기·전전기까지 채우기(전기 5.4%, 전전기 5.9% 불일치로 값이 어긋남), 원본 `rcept_no` 우선(API가 주지 않음).
- 선택 이유: 비교는 항상 최신 공시 값을 쓰고 출처 링크는 최신 `rcept_no`다. 이력은 `list.json`과 저장 응답으로 필요할 때 복원할 수 있다.
- 영향: P3-6 테스트는 모의 서버에서 같은 키의 응답에 다른 `rcept_no`를 줘서 덮어쓰기를 검증한다. 주 1회 갱신(D6)이 당해·직전 연도 정정을 반영한다. 정정 시점의 원본 값은 저장 응답에만 남는다.

## ADR-090: D4 확정(Python 없음)과 재무지표 API의 교차 검증 전용 사용 (이슈 #81, P3-M0)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: D4는 비표준 `account_id` 비중이 크면 재검토하기로 했다. 사전 기준은 주요 재무제표(BS·IS·CIS·CF) 행의 20%이다. `fnlttSinglAcntAll` 6개 응답 1,053행에서 `account_id`는 `ifrs-full_` 65.4%, `dart_` 23.4%, 비표준(`-표준계정코드 미사용-` 계열) 11.2%였다. 주요 재무제표 678행의 비표준은 73행 **10.8%**였다(CF 17.6%가 가장 높음). `fnlttMultiAcnt`는 `account_id`가 없지만 고정 주요계정 64개 항목을 계정명으로 준다. 삼성전자의 표준 `account_id`는 2025와 2020의 Jaccard가 0.429였다. 재무지표 API `fnlttCmpnyIndx.json`/`fnlttSinglIndx.json`은 존재하고 2025는 `000`, 2022는 `013`이었다.
- 결정: **D4를 확정한다(Python 없음).** 비교는 `(sj_div, account_nm)`을 TS enum에 매핑하고 전체 재무제표는 표준 `account_id`를 TS 매핑 표로 정렬하며 비표준 행은 회사별 비정렬로 나열한다(P3-16). 연도 간 정렬이 아니라 같은 연도의 두 회사 정렬만 한다. 재무지표 API는 D2-C대로 **교차 검증용으로만** 쓰고 제품 소스로 쓰지 않는다. D2(코드로 계산한 비율)는 바뀌지 않는다.
- 검토한 대안: Python 퍼지/ML 매핑과 LLM 매핑(비표준 비중이 낮고 두 번째 런타임이 필요), 재무지표 API를 소스로 사용(연도 범위 불명확, 2022 `013`, 값 산식이 불투명, D2 위반), 20% 기준을 10%로 낮춤(10.8%는 그 경우 재검토가 필요했을 수 있으나 사용자 승인 기준은 20%).
- 선택 이유: 측정된 비표준 비중이 기준 미만이고 P3-16이 이미 비표준 행을 비정렬로 두는 설계라 허용 범위다. TS 매핑은 결정적이고 테스트 가능하다.
- 영향: 표본이 6개 응답(대형사 위주)이라 소규모·금융업의 비표준 비중은 P3-M3의 `fnlttSinglAcntAll` 적재 때 다시 측정한다(20% 초과 시 새 ADR). 재무지표 API를 쓰는 교차 검증은 필요할 때 로컬 점검(P3-24)으로 한다.
- 보완 (2026-12-16, P3-M3 병합 후 재측정, 이슈 #90, [연구 문서](research/2026-12-16-p3-m3-full-statement-remeasure.md)): 20% 기준은 **주요 재무제표(BS+IS+CIS+CF) 집계 비중**으로 판단한다는 사용자 결정(스파이크의 `d4ReReview` 계산과 같은 방식). 소형주 6곳·금융업 4곳(2025, 10개 응답)의 집계는 77/1,123 = **6.9%**로 기준 미만이라 새 ADR을 열지 않고 D4(TS 매핑, Python 없음)를 유지한다. 회사별 최댓값은 아센디오 21.3%(CF 34.6%, 회사별 항목)이며 기록만 하고 새 ADR의 근거로 쓰지 않는다. 위 "20% 초과 시 새 ADR"의 해소: 집계 기준 초과 없음.

## ADR-091: 재무 일괄 적재의 회계연도 창과 갱신·재시도 규칙 (이슈 #84, P3-M1)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: P3-M1은 `fnlttMultiAcnt`로 전체 상장사 주요계정을 적재한다. 어느 연도를 언제 다시 읽을지, 수동 실행과 실패한 배치를 어떻게 다룰지 정해야 했다. 사용자가 권장안을 모두 채택했다.
- 결정:
  - 최신 대상 회계연도 `L` = KST 연도 − 1. 첫 적재는 `L … L−4`(`FIN_BULK_YEARS` 기본 5), 현재 KST 연도는 포함하지 않는다. `reprt_code`는 `FIN_BULK_REPRT_CODES = ['11011']`만 쓴다.
  - 주간 갱신 집합은 `{L, L−1}`이며 `FIN_BULK_REFRESH_DAYS`(기본 7)가 지나면 대상이 된다.
  - `planFinPeriods` 순서: 재개(`status ≠ completed`, 스케줄러는 마지막 시도 후 30분 간격) → 첫 적재(최신 연도부터) → 갱신 → `retry`.
  - `retry`: 갱신 집합 밖의 완료된 기간에 `batches_failed > 0`이면 `refreshDays` 후 다시 대상이 된다. 한 번의 재시도는 해당 연도 전체를 다시 도는 새 패스(약 41회 호출)다.
  - 수동 실행(`reason: 'manual'`)은 갱신 집합을 나이와 무관하게 한 번 강제한다. 잡 payload의 `requestedAt`(선택, ISO)보다 늦게 완료된 기간은 강제 대상에서 뺀다. 그래서 `YIELD_JOB` 이후 다시 잡혀도 이미 끝낸 기간을 되풀이하지 않는다. `requestedAt`이 없는 이전 형식 payload는 기존 강제 동작을 유지한다.
  - 스케줄러는 `corp_master_sync` 성공과 상장사 1곳 이상을 요구하고, 중단·소프트 상한 게이트 안에서만 등록한다(`FIN_BULK_ENABLED`, 기본 true).
- 검토한 대안: 현재 연도 포함(1~3월에는 대부분 비어 있음), 수동 실행마다 무조건 전체 재강제(양보 후 중복 호출), 실패 배치만 다시 호출(커서·상태 복잡도 증가, 후속으로 보류).
- 선택 이유: 사업보고서 제출 시기와 정정 사례(ADR-089)를 `{L, L−1}`이 포괄하고, 호출은 5개 기간 × 약 41회로 소프트 상한 안에 든다.
- 영향: 비12월 결산 약 50곳은 해가 바뀐 뒤에야 나타난다(최대 약 9개월 지연). 영구 실패 배치가 있는 연도는 주 1회 약 41회 호출이 반복된다(수용, 후속 작업에 기록).

## ADR-092: `fnlttMultiAcnt` HTML-200 분할 재시도의 한도 (이슈 #84, P3-M1)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: [ADR-087](DECISIONS.md)에서 특정 100개 배치가 HTTP 200 + HTML을 결정적으로 반환했고 반으로 나누면 정상이었다.
- 결정: 응답을 파싱할 수 없으면(`DartUnparseableResponseError`) 배치를 반으로 나눠 다시 호출한다. 최소 분할 크기는 25(`FIN_BULK_MIN_SPLIT`), 원래 배치 하나당 호출은 최대 7회(100 → 50+50 → 25×4)다. 25까지 내려가도 실패하면 그 조각은 실패로 기록하고 **패스는 계속 진행해 완료**한다. 실패는 원래 배치당 1건(`failures` 항목 1개, `batches_failed` +1)으로 집계하며 `failures`는 최근 50건만 유지한다. 크기 초과(10 MiB)는 일반 `DartInvalidResponseError`로 분할하지 않는다. DART 오류가 아닌 예외(DB 오류, 파라미터 `TypeError`)는 배치 실패로 숨기지 않고 `failed/internal_error`로 기록한 뒤 다시 던진다.
- 검토한 대안: 분할 없이 배치 실패 처리(한 배치 100곳을 영구 누락), 1곳까지 분할(호출 폭증), 실패 시 패스 중단(한 배치가 전체 적재를 막음).
- 선택 이유: 호출 상한(≤7회)이 닫혀 있고, 25곳 단위로 원인을 좁히면서도 나머지 데이터는 적재된다.
- 영향: 영구 실패 배치는 `/status`의 관리자 실패 목록에 corp_code 범위·크기·오류 라벨로 남는다. 원인 미상 문제는 [미해결 질문](features/2026-12-15-phase3-peer-comparison.md#미해결-질문)에 유지한다.

## ADR-093: 주요계정 저장 모델 (이슈 #84, P3-M1, 마이그레이션 `0011`)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: `fin_key_account`(값)와 `fin_load_period`(기간별 상태)를 만든다. 마이그레이션은 사용자가 승인했다.
- 결정:
  - 금액은 `bigint`로 `thstrm`(당기)만 저장한다. 전기·전전기 열은 저장하지 않는다([ADR-089](DECISIONS.md)). `-`·빈 값·int64 범위 밖은 `0`이 아니라 `NULL`이며 `Number`를 거치지 않는다.
  - `account_key`는 TS 열거형(33개)이다. 스파이크의 32개 계정명 `(sj_div, account_nm)`을 매핑하고, `당기순이익(손실)` 두 행은 `ord` 순서대로 `net_income`, `net_income_secondary`로 가른다. 매핑에 없는 계정명은 저장하지 않고 개수만 센다(`unknownAccounts`).
  - 같은 `(corp, fs_div, 키)` 중복은 가장 낮은 `ord`를 유지한다. 회사별 최신 `rcept_no`만 쓰고 `IS DISTINCT FROM` upsert로 같은 응답을 다시 넣으면 변경 0행이다.
  - 오래된 계정 삭제(stale delete)는 응답에 **매핑된 행이 1개 이상 있는 `(corp_code, fs_div)`**에만 적용한다. 13(데이터 없음)·실패·전부 미매핑 회사는 삭제하지 않는다. 형식 오류지만 아는 계정명 행의 키는 보존 집합에 넣는다.
  - FK와 보조 인덱스는 만들지 않는다(PK만). 보조 인덱스는 P3-M2의 읽기 쿼리가 정해질 때 추가한다.
- 검토한 대안: `numeric`/`double precision`(정밀도·변환 위험), 전기·전전기 열 저장(연도별 값이 어긋남, ADR-089), 미매핑 계정 저장(P3-M2가 쓰지 않음), 선제적 인덱스(쓰기 비용만 증가).
- 선택 이유: 연도별 단일 소스와 재실행 안전성을 우선했고, 쓰기 경로를 단순하게 유지했다.
- 영향: `net_income` 두 행 중 하나가 형식 오류이면 `ord` 순위가 어긋날 수 있다(DB 리뷰 2라운드 F1, 수용·이월). 롤백 SQL은 [DATA_MODEL.md](DATA_MODEL.md)의 `rollback-0011` 블록에 있다.

## ADR-094: P3-M1은 원본 응답을 저장하지 않는다 (이슈 #84, P3-M1)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: 기능 기록의 열린 질문 "원본 응답 보존 정책"(연도당 약 41 MB, 5개 연도 약 200 MB 추정, [ADR-007](DECISIONS.md)).
- 결정: P3-M1에서는 `fin_raw_statement`를 만들지 않고 응답 본문을 저장하지 않는다. 로그와 `fin_load_period.failures`에는 코드·개수·오류 분류만 남기고 계정명·본문·URL은 남기지 않는다. 원본 저장은 전체 재무제표를 다루는 P3-M3에서 다시 결정한다.
- 검토한 대안: 배치 응답 전체 저장(저장 비용 약 200 MB, 현재 쓰는 곳 없음), 압축 저장(복잡도).
- 선택 이유: 값과 `rcept_no`로 출처를 이미 추적할 수 있고, 정정 이력은 `list.json`으로 복원할 수 있다([ADR-089](DECISIONS.md)).
- 영향: 정정 시점의 원본 값은 어디에도 남지 않는다(ADR-089의 "저장 응답에만 남는다"는 P3-M3 이후에 적용된다).
- 해소 (2026-12-16, [ADR-103](DECISIONS.md)): P3-M3에서 `fin_raw_statement`를 `rcept_no`별 jsonb로 무기한 저장하기로 결정했다. 주요계정 일괄 적재(`fin_bulk`) 응답은 여전히 저장하지 않는다.

## ADR-095: 관리자 재무 갱신 라우트는 423과 감사 행이 없다 (이슈 #84, P3-M1)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: `POST /api/admin/financials/refresh`를 기존 관리자 즉시 폴링 등과 어떻게 맞출지 정해야 했다.
- 결정: 순서는 401 → 403 → 429(`requireAdmin`) → 412 `master_empty`(상장사 없음) → 409 `already_running`(디듀프 키 `fin.bulk_load` 적중) → 202 `{ jobId }`다. 중단(halt) 상태의 423과 `admin_audit_log` 행은 만들지 않는다. 잡 payload는 `{ reason: 'manual', requestedAt }`이고 큐 `fin.bulk_load`는 dart 레인, `maxAttempts` 1, 우선순위 −10이다. `FIN_BULK_ENABLED=false`는 스케줄 등록만 끄며 핸들러는 항상 등록되어 버튼은 동작한다.
- 검토한 대안: 423 반환(중단 중에는 잡이 대기만 하다가 워커가 게이트로 양보하므로 불필요), 감사 행 기록(값을 바꾸지 않는 작업 등록뿐이며 재시도가 안전).
- 선택 이유: 이미 대기·실행 중인 잡이 부분 유니크 인덱스로 단 하나만 존재하도록 보장되어 동시 요청에도 안전하다.
- 영향: 감사 행이 필요해지면 후속으로 추가한다. 상세 계약은 [API.md](API.md).

## ADR-096: `/compare`의 상태는 URL이며 정규화 리다이렉트 없이 잘못된 입력을 인라인으로 알린다 (이슈 #87, P3-M2)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: D12(저장된 비교 없음)에 따라 URL이 공유 가능한 상태다. 사용자가 손으로 고친 URL, 옵션 폼의 기본값이 섞인 URL, 형식이 틀린 코드를 어떻게 다룰지 정해야 했다.
- 결정:
  - 쿼리는 `a`, `b`(8자리 숫자 `corp_code`), `unit`(`eok`·`mil`·`won`, 기본 `eok`), `basis`(`auto`·`cfs`·`ofs`, 기본 `auto`)다. 알 수 없는 `unit`/`basis`는 조용히 기본값으로 돌아간다.
  - 잘못된 `a`/`b`(`invalid_format`, 입력 원문은 20자까지만 노출), 같은 회사 두 번(`same_company`), 없는 회사(`unknown_company`), 데이터 없는 회사(`no_data`)는 던지지 않고 HTTP 200과 슬롯별 인라인 안내로 보인다. 500·`ResultDialog`·리다이렉트는 없다([ADR-029](DECISIONS.md)).
  - 정규 URL로 리다이렉트하지 않는다. 앱이 만드는 링크(선택기, 빠른 선택, 바꾸기, 지우기)는 `compareHref`로 정규 형태를 유지하며, JS 없는 옵션 폼은 기본값(`unit=eok&basis=auto`)을 URL에 남길 수 있다.
  - `a`를 지우면 `?b=…`가 되어도 파서가 받아들인다.
- 검토한 대안: 정규 URL로 리다이렉트(RSC 재요청과 북마크 변형 처리 추가, 인라인 안내를 숨김), 잘못된 입력에 400/404(S10과 [ADR-029](DECISIONS.md)에 어긋남).
- 선택 이유: 새로고침·공유·뒤로 가기가 항상 같은 화면을 복원하고, 잘못된 입력도 사용자가 고칠 수 있게 보인다.
- 영향: 같은 화면에 URL 변형이 여러 개 있을 수 있다(캐시·분석에서 구분 필요 시 후속). XSS는 입력 원문을 React 텍스트 노드로만 렌더링해 막는다.

## ADR-097: 비교 엔진은 순수 BigInt이며 RSC 경계에는 문자열만 넘긴다, 지표·반올림 규칙 (이슈 #87, P3-M2)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: 금액은 `bigint`로 저장되며(ADR-093) 부동소수점이나 `NaN`/`Infinity`/`-0`이 화면에 나오면 안 된다. 사용자 결정 U1–U4가 지표와 표시 규칙을 정했다.
- 결정:
  - `src/lib/compare-*`는 서버·워커 모듈을 임포트하지 않는 순수 함수이며 모든 산술은 `BigInt`로 한다(`Number` 변환 없음, 정적 테스트가 강제). RSC 경계를 넘는 것은 문자열·불리언·`null`뿐이다.
  - 당기순이익은 `net_income`만 쓴다(`net_income_secondary`는 실측 22,952쌍에서 100% 동일). 영업이익은 `operating_income_loss`에 금액이 있으면 그것, 없으면 `operating_income`, 둘 다 없을 때만 손실 행을 쓰고 손실 행을 쓴 회사·연도는 각주로 알린다.
  - 핵심 행은 21개 고정 순서: 매출액·영업이익·당기순이익, 재무상태 9, 증감률 3, 비율 6(영업이익률, 순이익률, 부채비율, 유동비율, 자기자본비율, ROE(기말 자본)). 산식은 화면에 표시한다.
  - 표시: `eok`은 소수 첫째 자리, `mil`은 정수, `won`은 정확값. 반올림은 0에서 먼 쪽(half away from zero), 결과가 0이면 부호를 붙이지 않는다(`-0` 없음). 음수는 ASCII `-`이며 색에만 의존하지 않는다. 비율은 천분율 단위 정수로 한 번만 반올림한다.
  - YoY는 이전·당기가 모두 양수일 때만 %를 보인다. 영업이익·당기순이익은 부호 변화에 따라 흑자전환/적자전환/적자지속, 0이 끼거나 매출액의 부호 변화는 "비교 불가". 판정 순서: 결측 → 통화 변경 → 기준 변경 → 부호 규칙.
  - 비율 분모 규칙: 0이면 "분모 0", 부채비율·ROE에서 자본이 음수이면 "자본잠식", 그 밖의 음수 분모는 "분모 음수", 분자·분모 결측은 "데이터 없음". 모든 "—" 칸은 보이는 짧은 사유와 스크린 리더용 전체 사유를 가진다.
- 검토한 대안: `Number`/`Decimal` 라이브러리(정밀도 또는 새 의존성), 서버에서 DTO를 `bigint`로 넘기기(RSC 직렬화 불가), 두 가지 영업이익 이름을 별도 행으로 노출(비교 불가능한 행이 생김).
- 선택 이유: 큰 금액에서도 정확하고 결정적이며, 단위 테스트로 모든 부호 조합을 고정할 수 있다.
- 영향: 비율 차이 열은 반올림하지 않은 값의 차이를 한 번 반올림하므로 표시된 두 비율의 차이와 0.1%p 다를 수 있다. 억원 환산에서 `-30,000,000원`은 `-0.3`, `-400,000원`은 `0.0`이다(계획 문서의 `-3.0` 예시는 산술 오류였다).

## ADR-098: 기준(`basis`)은 회사·연도 열마다 정하고 차이 열은 최근 연도에만 둔다 (이슈 #87, P3-M2)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: D3(연결 우선, 별도 대체, 엄격 토글)을 열 단위로 구체화해야 했다. 사용자 결정 U5·U6.
- 결정:
  - `auto`: 회사·연도 열마다 연결(CFS) 행이 있으면 연결, 없으면 별도(OFS)를 쓰고 열마다 "연결/별도" 배지를 보인다. 열에 두 기준이 섞이면 경고 안내를 보이고 기준이 바뀐 구간의 증감률은 "—"(기준 변경)이다.
  - `cfs`/`ofs`: 모든 열이 그 기준만 쓴다. 없는 열은 "—"(데이터 없음)이며 해당 회사·연도를 알리는 안내를 보인다.
  - 레이아웃은 연도 우선: 연도 묶음 머리글 아래에 회사 열, 열마다 결산일(비12월 결산은 강조)과 통화 배지.
  - "차이 (A − B)" 열은 가장 최근 연도의 두 회사 열 바로 뒤에만 두고, 두 회사가 모두 보일 때만 나온다. 금액 차이는 정확한 원 단위 차이를 선택 단위로 변환한다.
  - 열 머리글의 연도는 "{연도}년 사업연도"로 읽히고 마지막 행 "출처 공시"에 열마다 출처 링크를 둔다.
- 검토한 대안: 회사 단위로 기준 하나 고정(연도별로 연결이 생기거나 사라지는 회사에서 값이 빠짐), 연도마다 차이 열(열 수가 두 배가 되어 375px에서 읽기 어려움), 회사 우선 레이아웃(연도 비교가 멀어짐).
- 선택 이유: 자회사가 없는 회사도 비교에서 빠지지 않으면서 기준 차이는 항상 눈에 보인다.
- 영향: 최근 연도 밖의 차이는 사용자가 직접 읽는다. CSV와 차트(P3-M4)는 같은 열 정의를 따라야 한다.

## ADR-099: 비교 읽기는 `REPEATABLE READ READ ONLY` 스냅샷 한 번에서 한다 (이슈 #87, P3-M2)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: 보는 동안 일괄 적재가 `fin_key_account`를 다시 쓸 수 있고(upsert, stale delete) 한 화면 안에서 값과 기간 메타데이터가 어긋나면 안 된다([ADR-051](DECISIONS.md) 패턴).
- 결정: `getCompare`가 한 트랜잭션(`REPEATABLE READ`, `READ ONLY`)에서 SELECT 4개를 실행한다: 연도 창(`fin_load_period`에서 `bsns_year`, `status`만, 최대 5개), 회사와 데이터 보유 여부, 사실값(기본키 앞부분으로 최대 약 312행), 관심 회사 빠른 선택. `fin_load_period.failures`·`batches_failed`·`stop_reason`은 읽지 않는다([ADR-047](DECISIONS.md)). 금액은 `::text`로 읽어 정확성을 보존한다. 쓰기·외부 호출·작업 생성은 없다.
- 검토한 대안: 문장별 자동 커밋 읽기(연도 창과 사실값이 어긋날 수 있음), 연도마다 별도 쿼리(N+1).
- 선택 이유: 한 스냅샷이라 `has_data`와 값이 모순되지 않고 잠금은 `ACCESS SHARE`뿐이다. 개발 DB 계획상 읽기 약 0.57 ms, 테스트 p95 13.4 ms(한도 200 ms).
- 영향: 같은 `(회사, 연도, fs_div)` 안에서 `rcept_no`가 섞이면 첫 행의 메타데이터를 쓴다(DB 리뷰 F2, 수용·이월).

## ADR-100: 공개 같은 출처 회사 검색 라우트는 재무 데이터가 있는 회사로 한정하고 요청 제한은 프록시에 맡긴다 (이슈 #87, P3-M2)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: 방문자도 `/compare`에서 회사를 골라야 하지만 기존 검색 라우트는 관리자 전용이다. 데이터 없는 회사를 고르게 하면 빈 비교만 나온다([ADR-088](DECISIONS.md)).
- 결정: `GET /api/compare/companies/search?q=&limit=`를 세션 없이 연다. `assertSameOrigin(req)`로 교차 출처 브라우저 요청은 403이고 `q` 1–50자(trim), `limit` 1–20(기본 20), 검증 실패는 관리자 라우트와 같은 400 `invalid_input` 메시지다. `searchCompanies(..., { requireFinancials: true })`가 `reprt_code='11011'`인 `fin_key_account` 행이 있는 회사만 `EXISTS`로 남긴다(기본 호출은 변하지 않음). 읽기 전용이며 응답은 기존 `CompanySearchResponse`(`isWatched`는 관심 회사 목록이 이미 공개라 포함). 정적 테스트는 `api/compare/**`만 `requireAdmin` 없이 `assertSameOrigin(req)`를 요구하는 허용 목록으로 두고 GET만 허용한다(라우트 파일 23 → 24개).
- 요청 제한: 앱 수준 제한은 두지 않는다(기존 이월 Q5, 다른 공개 페이지와 같다). `Origin`/`Sec-Fetch-Site`가 없는 비브라우저 클라이언트는 통과하므로 `assertSameOrigin`은 남용 방지가 아니다. 프록시/WAF 제한을 배포 점검표에서 권장한다.
- 검토한 대안: 관리자 라우트 재사용(방문자 불가), 서버 컴포넌트에서만 검색(실시간 콤보박스 불가), 앱 수준 토큰 버킷(공개 페이지 전반을 다루는 Q5와 함께 결정), 최소 길이 3자(트라이그램 사용, UX 저하).
- 선택 이유: 기존 검색과 같은 계약으로 비용이 작고, 데이터 없는 회사를 골라 막다른 화면에 이르는 일이 없다.
- 영향: 이 라우트는 첫 공개 JSON 데이터 API다. 1~2자 검색은 `corp` 순차 스캔이다(개발 DB 측정 1자 34~50 ms, 2자 47~84 ms, 3자 0.3~3 ms). 요청 제한과 최소 길이는 Q5와 함께 다시 본다.

## ADR-101: 차이 열의 통화 차단은 가장 최근 연도의 A·B 열 기준이다 (이슈 #87, P3-M2)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: 인수 기준 P3-12는 "어느 회사든 통화가 KRW가 아니면" 차이·비율 열을 "—"로 하라고 했다. 차이 열은 가장 최근 연도에만 있으므로 "표시된 열"을 어떻게 읽을지 정해야 했다.
- 결정: 차이 열은 (a) 가장 최근 연도의 A 또는 B 열에 데이터가 없으면 행별 "데이터 없음", (b) 두 열 중 하나라도 통화가 KRW가 아니면 YoY 행을 뺀 모든 행에서 `currency_mismatch`, (c) 기준이 다르면 `basis_mismatch`, (d) YoY 행은 항상 해당 없음 순으로 막는다. 더 오래된 연도의 통화는 차이 열에 영향이 없다. 각 열은 자신의 통화 배지와 "억 USD" 같은 단위 라벨을 가진다.
- 검토한 대안: 보이는 열 중 하나라도 비KRW면 차단(계획 문구의 문자적 해석, 가장 최근 연도 차이가 KRW끼리라 계산 가능한데도 막음), 환율 환산(범위 밖).
- 선택 이유: 차이 열이 비교하는 값은 가장 최근 연도의 두 열뿐이고 KRW 대 KRW 차이는 산술적으로 타당하다. 실제 통화 변경 회사 3곳은 모두 USD로 끝나 현재 데이터에는 영향이 없다.
- 영향: 코드 리뷰 F4: `non_krw` 안내 문구("통화가 다른 회사는 차이를 계산하지 않습니다")가 이 좁은 규칙보다 넓게 읽힌다. 안내를 `currency_mismatch`일 때만 보이도록 다듬는 일은 후속으로 이월한다.

## ADR-102: P3-M2는 마이그레이션과 보조 인덱스를 만들지 않는다 (이슈 #87, P3-M2)

- 날짜: 2026-12-15
- 상태: 유효
- 배경: [ADR-093](DECISIONS.md)은 보조 인덱스를 P3-M2의 읽기 쿼리가 정해질 때 추가하기로 미뤘다.
- 결정: 새 테이블·열·인덱스를 만들지 않는다. 모든 새 접근 경로는 `fin_key_account_pk`의 앞부분 탐색이다. 통합 테스트(`compare-perf.test.ts`)가 약 544k행 시드에서 실제로 캡처한 SQL의 `EXPLAIN`을 확인한다: `fin_key_account`에 `Seq Scan` 없음, 쓰는 인덱스는 `fin_key_account_pk`뿐이고 테이블 인덱스는 정확히 1개, `getCompare` p95 13.4 ms(한도 200 ms), 3자 검색 p95 8.0 ms. 만약 실패하면 `fin_key_account (corp_code, reprt_code, bsns_year)` 인덱스를 별도 마이그레이션 `0012`(사용자 승인, `pg_dump`, DB 리뷰, 롤백 SQL)로 추가한다. 지금은 계획하지 않는다.
- 검토한 대안: 선제적 인덱스(쓰기 비용과 저장만 늘어남), 1~2자 검색용 별도 인덱스(앞쪽 와일드카드 `ILIKE`에는 도움이 되지 않음).
- 선택 이유: 측정값이 한도(200 ms)보다 훨씬 작고 [ADR-093](DECISIONS.md)의 "필요할 때 추가" 원칙과 맞는다.
- 영향: 롤백은 코드 되돌리기뿐이며 업그레이드에 DB 작업이 없다. 데이터가 크게 늘면(분기 보고서 추가 등) P3-22 측정을 다시 한다.

## ADR-103: 전체 재무제표는 스냅숏 행 + jsonb로, 원본 응답은 `fin_raw_statement`에 무기한 저장한다 (이슈 #90, P3-M3)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: `fnlttSinglAcntAll` 응답은 회사·연도·보고서·기준당 120–230행이다. 실측 캐시에서 `ord`는 BS/IS/CIS/CF에서는 `sj_div`별로 유일하지만 SCE에서는 재사용되고, `(sj_div, account_id, account_detail)`도 비표준 행과 SCE에서 중복된다. 그래서 행 단위 기본키를 안전하게 정할 수 없다. [ADR-094](DECISIONS.md)는 원본 저장을 P3-M3로 미뤘고, [ADR-089](DECISIONS.md)는 정정 시점의 원본이 저장 응답에만 남는다고 했다.
- 결정(사용자 결정 U1–U3, 모두 권장안):
  - 마이그레이션 `0012_p3_fin_full_statement`(create-only, 사용자 승인, 개발 DB는 `pg_dump` 뒤 적용)가 테이블 2개를 만든다. FK와 보조 인덱스는 없다(PK만, [ADR-093](DECISIONS.md)·[ADR-102](DECISIONS.md) 관례).
  - `fin_full_statement`: `(corp_code, bsns_year, reprt_code, fs_div)`당 스냅숏 한 행. `status`(`ok`/`no_data`/`failed`), `rcept_no`, `currency`, 정규화한 행 배열 `rows`(jsonb), 개수 열(`row_count`, `main_row_count`, `nonstandard_count`, `rejected_count`), 시도·실패 메타(`fetched_at`, `attempted_at`, `consecutive_failures`, `last_error_class`, `last_dart_status`)를 가진다.
  - 저장 행 모양은 `{ sj, id, nm, detail, ord, amt, cur? }`이며 `amt`는 십진 정수 **문자열** 또는 `null`이다(JSON 숫자 금지: `pg` 드라이버의 `JSON.parse`가 2^53 초과 값을 잃는다). `thstrm`만 저장한다([ADR-093](DECISIONS.md)). 자본변동표(SCE)도 저장하되 화면에는 보이지 않는다(U8).
  - 같은 `(회사, 연도, 기준)`에 새 `rcept_no`가 오면 스냅숏을 덮어쓴다([ADR-089](DECISIONS.md)). 쓰기는 내용 열에 대한 `IS DISTINCT FROM` upsert와 별도 시도 시각 UPDATE라서, 같은 응답을 다시 받아도 `rows`·`rcept_no`·`updated_at`은 바뀌지 않는다.
  - `fin_raw_statement`: 파싱한 응답 객체 전체(`body` jsonb, `body_bytes`)를 `rcept_no`별로 한 버전씩 저장하며 정정은 새 버전을 더한다. **무기한 보존**하고 어떤 라우트·화면도 읽지 않는다(웹 코드는 이 테이블을 선택하지 않으며 정적 테스트가 고정한다). 앱 수준 gzip은 하지 않는다(jsonb는 TOAST가 압축한다). 유효 행이 하나도 없는 응답은 `rcept_no`를 정할 수 없어 원본을 저장하지 않는다.
  - 롤백은 코드 되돌리기와 [DATA_MODEL.md](DATA_MODEL.md)의 `rollback-0012` 블록(`jobs`의 `fin.fetch_full` 행과 두 테이블 삭제, 원장 `fin_full` 행은 유지)이다.
- 검토한 대안: 원본 저장 없음(ADR-094 유지, 정정 시점 원본 소실), 최신 버전만 저장(정정 이력 없음), `bytea` gzip + `fflate`(읽기 코드 필요, 질의 불가, TOAST가 이미 압축), 정규화한 행 단위 테이블(합성 `line_no` 키와 stale delete가 필요하고 현재 행 단위 SQL 소비자가 없음).
- 선택 이유: 스냅숏 한 행은 SCE `ord` 재사용 같은 키 위험이 없고 교체가 원자적이며 읽기가 기본키 조회뿐이다. 원본은 정정 시점 값을 되살릴 유일한 출처이고 크기가 작다(관심 회사 11곳 기준 약 11 MB 비압축 추정).
- 영향:
  - **[ADR-007](DECISIONS.md)의 "`fin_raw_statement` 저장 후 `fin.normalize`를 enqueue하고 Python 워커가 정규화" 부분은 [ADR-090](DECISIONS.md)(Python 없음)에 이어 이 결정으로 대체된다.** TS 워커가 같은 트랜잭션에서 정규화하고 `fin_raw_statement`는 보관용이다. 키·원장·예산·중단의 단일 소유자라는 ADR-007의 나머지는 유효하다.
  - [ADR-094](DECISIONS.md)의 "원본 저장은 P3-M3에서 다시 결정"은 이 결정으로 해소되었다. 원본 증가는 병합 후 첫 적재 뒤 크기를 측정해 기록하고(`fin_raw_statement` 크기 점검 쿼리, 후속 작업), 보존 작업은 지금 두지 않는다.

## ADR-104: `fin.fetch_full` 조회 범위와 D7 트리거 (이슈 #90, P3-M3)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: D7(관심 회사는 전체 재무제표 자동 선적재, 그 외는 관리자 버튼, 방문자는 외부 호출 없음)을 구체화해야 했다. 사용자 결정 U4·U5.
- 결정:
  - 범위: 회사당 최근 5개 회계연도(`targetFinPeriods`, `FIN_BULK_YEARS`와 같은 창 정의 `L…L−4`) × 보고서 `11011` 한 종류 × 기준 `CFS`·`OFS` 두 가지, 즉 최대 **10개 항목**이다. 항목마다 HTTP 시도 1회이고(클라이언트 내부 5xx·네트워크 재시도는 원장 행을 더한다) 응답에 데이터가 없으면 `013`을 `no_data`로 기록한다. 원장 목적은 새 `fin_full`이며 `SOFT_CAP_PURPOSES`에 있다(DDL 없음, [ADR-010](DECISIONS.md)·[ADR-019](DECISIONS.md)). 최초 적재는 관심 회사 11곳 기준 최대 110회, 주간 갱신은 최대 44회로 소프트 상한 10,000에 비해 작다.
  - 큐 `fin.fetch_full`: dart 레인, `maxAttempts` 1, 임대 10분, 우선순위 −10, 디듀프 키 `fin.fetch_full:<corpCode>`, payload `{corpCode, reason: 'scheduled'|'manual', requestedAt?}`. 핸들러는 항상 등록되어 `FIN_FULL_ENABLED=false`에서도 관리자 버튼이 동작한다. 폴링 작업이 대기 중이면 항목 사이에서 `YIELD_JOB`으로 양보한다.
  - 트리거는 **스케줄러 스윕 하나**다: `enqueueDueFinFullFetches`가 중단·소프트 상한 게이트 안에서 `enqueueDueFinBulkLoad` 뒤에 돌며, 활성 관심 회사 중 상장사(`stock_code IS NOT NULL`)로 처리 대상 항목이 있는 곳마다 `scheduled` 작업을 등록한다(새 관심 회사는 한 tick, 약 30초 안). 관심 회사 추가 트랜잭션에는 훅을 넣지 않는다. 스윕은 마스터 동기화 성공 뒤에만 돌고, 마지막 `fin.fetch_full` 작업이 15분 안에 `failed`/`dead`로 끝난 회사는 건너뛴다. `FIN_FULL_ENABLED`(기본 true)는 자동 등록만 끈다.
  - 대상 항목 규칙(`full-plan.ts`, 순수): 행이 없는 항목, 갱신 집합 `{L, L−1}`에서 `fetched_at`이 `FIN_BULK_REFRESH_DAYS`(7일)보다 오래된 항목, `consecutive_failures > 0`이고 쿨다운이 지난 항목. 실패 쿨다운은 연속 실패 1회 15분 → 2회 1시간 → 3회 6시간 → 4회 이상 24시간이다. 실패가 있는 항목은 주간 갱신 규칙 대신 쿨다운만 적용한다. `{L, L−1}` 밖의 `ok`/`no_data` 항목은 자동으로 다시 받지 않는다([ADR-091](DECISIONS.md)). `manual` 작업은 열 항목 모두를 대상으로 하되 `attempted_at >= requestedAt`인 항목은 건너뛴다(양보 후 재획득해도 같은 항목을 되풀이하지 않음).
  - 소프트 상한·중단(가드 오류)은 실패를 기록하지 않고 작업을 정상 종료하며 게이트가 풀린 뒤 스윕이 다시 등록한다. 관심 회사가 아닌 회사의 수동 조회는 같은 상황에서 자동 재등록되지 않는다(수용, 버튼은 계속 사용 가능).
  - 관심 회사에서 제거하면 갱신만 멈추고 저장 데이터는 유지된다(D12 "저장 값은 무기한 유지"). 화면은 5개 연도 창(`L…L−4`)을 항상 보이므로 `FIN_BULK_YEARS`가 5보다 크면 더 오래된 연도는 저장되지만 보이지 않는다(README·`.env.example`에 문서화).
- 검토한 대안: 관심 회사 추가 트랜잭션 안에서 즉시 등록(중단·소프트 상한 중에도 등록되고 워크스페이스 서비스를 건드림), 제거 시 데이터 삭제(이력 소실), `fin_key_account`로 없는 기준을 건너뛰기(약 90회, 적재 시점에 결합), CFS 우선·OFS 대체(엄격 `ofs` 보기가 비게 됨), 연도 수 축소(3년 66회).
- 선택 이유: 스윕은 중단·소프트 상한 게이트를 이미 따르고 기존 `fin.bulk_load`·백필 재개 패턴과 같다. 항상 두 기준을 받아야 엄격 `cfs`/`ofs` 토글이 모든 회사에서 의미를 가진다.
- 영향: 개발 DB의 관심 회사가 0곳이라 개발에서는 관리자 버튼 없이는 자동 적재가 관찰되지 않는다. 병합 후 실호출 재측정(U12)은 사용자가 승인했다(약 20회, 병합 후 예정).

## ADR-105: 관리자 전체 재무제표 조회 라우트는 회사별이며 423과 감사 행이 없다 (이슈 #90, P3-M3)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: D7의 "그 외 회사는 관리자 버튼"을 라우트로 만들어야 했다. 사용자 결정 U6.
- 결정:
  - `POST /api/admin/financials/full-statements`, 본문 `{ "corpCode": "<8자리>" }`(엄격 `corpCodeBodySchema`). 판정 순서는 401 → 403 → 429(`requireAdmin`) → 400 `invalid_input` → 404 `corp_not_found`(`corp`에 해당 코드가 없거나 `stock_code`가 없음) → 409 `already_running`(디듀프 키 `fin.fetch_full:<corpCode>` 적중) → 202 `{ jobId }`.
  - payload는 `{ corpCode, reason: 'manual', requestedAt }`이고 그 회사의 5년 창 전체(최대 10회)를 다시 받는다. 관심 회사 여부와 무관하다. 423과 `admin_audit_log` 행은 만들지 않는다([ADR-095](DECISIONS.md)와 같은 이유: 큐 등록만 하고 멱등이며 부분 유니크 인덱스가 활성 작업 하나를 보장).
  - 버튼은 `/compare/statements`의 회사별 카드에 있고 서버 세션이 관리자일 때만 렌더된다(방문자 HTML·RSC에 컨트롤·경로 문자열·`full-fetch` 테스트 id가 없다). 대기 중이면 버튼은 "불러오는 중"으로 비활성화되고 클라이언트 폴러가 5초마다 `router.refresh()`로 갱신한다([ADR-072](DECISIONS.md)).
- 검토한 대안: 표시 연도만 조회(2회, 연도마다 다시 눌러야 함), 두 회사를 한 요청으로(작업 두 개라 409 의미가 복잡), `/status`에 버튼(맥락과 멀다).
- 선택 이유: 회사당 디듀프 키 하나로 409 의미가 단순하고 P3-M1 갱신 버튼과 같은 계약이다.
- 영향: 라우트 파일 수 24 → 25. README 라우트 표와 `no-outbound-static.test.ts`가 함께 갱신되었다. 실패 상세(`last_error_class`, `last_dart_status`)는 관리자에게만 보인다([ADR-047](DECISIONS.md)).

## ADR-106: `/compare/statements` 보기의 URL 상태와 정렬 규칙 (이슈 #90, P3-M3)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: 인수 기준 P3-16(재무제표 유형별 묶음, 같은 표준 `account_id`만 정렬, 비표준 행은 회사별 비정렬)을 구현하며 IS와 CIS 표시가 회사마다 다르다는 실측(삼성전자·LG화학은 IS+CIS, 일부 회사는 CIS만)을 반영해야 했다. 사용자 결정 U7–U11.
- 결정:
  - 새 공개 페이지 `GET /compare/statements?a&b&year&sj&unit&basis`(방문자 허용). `/compare`에 "전체 재무제표 보기" 링크를 두고 새 내비게이션 항목은 없다. 입력 해석은 던지지 않으며(`parseFullStatementQuery`) 잘못된 `a`/`b`·같은 회사·없는 회사는 인라인 안내이고 `year`·`sj`·`unit`·`basis` 오류는 조용히 기본값으로 돌아간다. 항상 200이고 리다이렉트는 없다([ADR-096](DECISIONS.md) 관례).
  - 탭 `sj` = `bs`(재무상태표) / `pl`(BS가 아닌 IS 다음 CIS를 **합친** 손익계산서(포괄손익 포함)) / `cf`(현금흐름표). SCE는 화면에서 숨긴다. 기본 연도는 선택한 회사 중 하나라도 유효 기준에서 `ok` 스냅숏이 있는 가장 최근 창 연도, 없으면 `L`이다. 기준(`basis`)은 [ADR-098](DECISIONS.md)과 같은 `auto`/`cfs`/`ofs` 규칙을 한 연도에 적용한다.
  - 정렬: 한 그룹에서 `id`가 `ifrs-full_`·`dart_`로 시작하면 표준이고, 회사별로 첫 번째 출현만 정렬 기준(앵커)이 된다. 중복(예: IS와 CIS에 모두 있는 `ProfitLoss`)과 비표준 행은 그 회사의 비정렬 행이라 값이 숨겨지지 않는다. 정렬 본문은 A의 앵커 순서로 시작해 B에만 있는 앵커를 "앵커 병합"(B의 앞선 앵커 중 이미 병합된 가장 가까운 위치 바로 뒤, 없으면 맨 위)으로 끼워 넣어 두 회사의 상대 순서를 유지한다. 그다음 회사별 "표준 계정 코드 없음" 본문(A, B 순)이 온다. 행 라벨은 A의 계정명이고 B의 이름이 다르면 둘째 줄에 "(B 회사명: B 계정명)"을 보인다.
  - 값만 보인다: 차이 열과 비율이 없다(100–230행 상세 계정에는 가치가 작음). 회사마다 자기 통화·단위 라벨("억 USD")을 쓰고 통화가 다르면 "통화가 달라 값을 그대로 비교할 수 없습니다" 안내를 보인다. 금액 포맷은 `compare-format`의 BigInt 규칙을 재사용한다. 결산일은 `fin_key_account.period_end`에서 가져오며(전체 응답에는 날짜가 없음) 없으면 "결산일 정보 없음"이다. 열마다 출처 링크(저장된 공시는 `/filings/{rceptNo}`, 아니면 DART 뷰어 새 창)와 "출처: 금융감독원 DART"를 둔다.
  - 읽기 모델 `getFullStatements`는 `REPEATABLE READ READ ONLY` 스냅숏 한 번에서 선택한 연도·기준의 `rows`만 읽고(최대 4행), 관리자 전용 열(`last_error_class` 등)은 방문자에게는 SQL에서 NULL로 만든다. 웹은 `fin_raw_statement`를 읽지 않고 `core/financials`·`opendart`를 임포트하지 않는다. 한 보기 안에서는 스냅숏 교체가 일관되게 보인다.
  - 화면 구성: 회사별 상태 카드(`ok`/`none`/`no_data`/`failed`/`other_basis_only`와 대기 표시, 방문자에게는 관리자 오류 라벨 없음), 단위·기준 GET 폼, 탭·연도 링크(JS 없이 동작), 라벨 있는 포커스 가능한 스크롤 영역 안의 표 하나(`<caption>`, `<th scope>`). 관심 회사이면서 `none`이면 "관심 회사는 자동으로 불러옵니다", 아니면 "관심 회사로 추가하면 자동으로 불러옵니다"를 보인다.
- 검토한 대안: `/compare` 안의 탭(한 페이지가 무거워지고 P3-M2 테스트와 얽힘), IS와 CIS를 별도 탭(회사 간 매출 정렬이 거의 안 됨), SCE 표시(구성 요소 행렬이라 정렬 기준이 불안정), 차이 열(통화·기준 차단 규칙이 필요한데 상세 항목에는 가치가 작음), 교차 분류 매핑(범위 밖, [ADR-090](DECISIONS.md)).
- 선택 이유: 첫 출현 앵커 규칙은 결정적이고 값을 숨기지 않으며 단위 테스트 픽스처로 고정된다.
- 영향: 대체됨 (2026-12-16, ADR-119): ~~이 페이지에는 회사 선택기가 없고(`CompareSelector`가 `/compare`로만 이동) 옵션 폼은 `/compare`의 것과 중복이다. 프런트엔드 소유 범위 밖이라 이월했다.~~ 이슈 #108에서 선택기와 옵션 폼을 공유하도록 해결했다.

## ADR-107: 전체 재무제표 항목 실패 분류와 기존 행 보존 (이슈 #90, P3-M3)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: DB 리뷰 1라운드 MEDIUM(`000`이지만 모든 행이 거부되면 기존 `ok` 스냅숏을 `no_data`로 덮어씀)과 코드 리뷰 F2(응답 안의 `\u0000`이 `jsonb` 저장에서 데이터 예외를 일으켜 같은 호출이 15분마다 반복됨)를 수정 사이클 1에서 처리했다.
- 결정:
  - `013`과 `000` + 빈 `list`(키 없음 포함)는 `no_data`로 기록한다(실패 아님, `fetched_at` 갱신, `rows` 비움).
  - `000`이고 행이 있으나 저장 가능한 행이 없거나 `rcept_no`를 정할 수 없으면 `all_rows_rejected` 항목 실패다. 5,000행 초과는 `too_many_rows`다.
  - 저장 중 SQLSTATE `22P05`·`22P02`·`22021`은 `unstorable_response` 항목 실패로 분류하고 작업은 다음 항목으로 계속한다(트랜잭션이 롤백되어 부분 쓰기 없음). 그 밖의 DB·프로그래밍 오류는 작업을 실패시킨다([ADR-092](DECISIONS.md) 방침).
  - 항목 실패는 기존 `status`·`rows`·`rcept_no`·`fetched_at`·`updated_at`을 건드리지 않고 `consecutive_failures`, `last_error_class`(`^[a-z0-9_]{1,40}$`), `last_dart_status`(`^[0-9]{3}$`), `attempted_at`만 갱신한다. 처음부터 행이 없는 항목은 `failed`가 된다. 항목 쿨다운은 [ADR-104](DECISIONS.md)를 따른다. 응답 본문·계정명은 로그와 `jobs.last_error`에 남기지 않는다. `all_rows_rejected`는 `rcept_no`가 없어 원본도 저장하지 않는다(진단은 경고 로그의 개수와 `last_error_class`).
  - 관리자 화면에서만 라벨로 보인다: "응답 행을 모두 해석하지 못함 (형식 변경 가능성)", "응답을 저장할 수 없음 (허용되지 않는 문자)".
- 검토한 대안: 모든 행 거부를 `no_data`로 유지(기존 데이터 소실), 작업 전체 실패(재시도가 15분 주기 호출을 반복), `\u0000` 제거 후 저장(원본 변조).
- 선택 이유: 한 번의 이상 응답이 정상 데이터를 지우지 않고, 호출 비용이 항목당 하루 1회 이하로 제한된다.
- 영향(수용한 한계):
  - 대체됨 (2026-12-16, [ADR-111](DECISIONS.md)): ~~DB 2라운드 LOW 1: `000`이지만 `list` 키가 없는 응답은 클라이언트가 `[]`로 파싱해 `no_data`가 되어 기존 `ok` 스냅숏을 덮어쓸 수 있다.~~ 이제 `list` 키가 없으면 항목 실패다.
  - DB 2라운드 LOW 2: 행이 아닌 본문 필드(예: `message`)의 `\u0000`도 항목 전체를 `unstorable_response`로 실패시킨다(유효 행은 저장하지 못함).
  - `22P02`를 `saveFullOk` 전체에서 넓게 잡는다. 입력은 모두 정규화·검증되어 있어 응답 내용만이 원인일 수 있다고 판단했다.

## ADR-108: 비교 CSV 내보내기는 긴 형식·정확한 값·공개 같은 출처 GET 라우트다 (이슈 #96, P3-M4)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: 인수 기준 P3-20(DB만 읽음, UTF-8 BOM, 화면과 같은 정확한 원 단위 값, 수식 접두 문자 방어)과 시나리오 S12(한글이 엑셀에서 깨지지 않음). 사용자 결정 1–5(2026-12-16, 추천안 승인).
- 결정:
  - 라우트: `GET /api/compare/export?a=&b=&basis=`. 공개(방문자 허용), GET만, `runRoute` → `assertSameOrigin(req)` → `parseCompareQuery` → `getCompare`([ADR-099](DECISIONS.md)의 `REPEATABLE READ READ ONLY` 스냅샷) → `buildCompareTable` → `buildCompareCsv`. `unit`과 `metric`은 받지만 무시한다. 쓰기·잡·원장·LLM 행과 외부 호출이 없다. 요청 제한은 두지 않고 프록시/WAF에 맡긴다([ADR-100](DECISIONS.md), Q5와 같은 판단: 비용이 `/compare` 한 번 렌더와 같다).
  - 범위: `/compare`만. `/compare/statements`의 CSV는 하지 않는다.
  - 형식: 긴 형식(값 하나가 한 줄). 헤더 12열 `사업연도,구분,회사,기준,결산일,통화,지표 그룹,지표,값,단위,비고,출처`. 줄 순서는 `COMPARE_ROWS` 21개 고정 순서, 각 행 안에서는 표의 열 순서(최근 연도부터, 회사 A, 회사 B, 마지막으로 최근 연도의 `차이 (A − B)`). BOM(`EF BB BF`) + UTF-8 + CRLF(마지막 줄 뒤에도) + RFC 4180 따옴표.
  - 값: 금액은 보고 통화의 정확한 정수(원, 외화는 그 통화 단위)이며 화면의 선택 단위와 무관하다. `formatAmountBig(exact, unit)`이 화면 셀 텍스트와 같다. 비율·증감률은 화면의 반올림된 소수 첫째 자리(`12.3`, `-4.0`, `%`·`+`·천단위 구분 없음)이고 단위 열이 `%`, 차이 열은 `%p`다. 전환(흑자전환 등)과 빈 셀은 값을 비우고 비고에 사유를 쓴다. 출처는 `dartViewerUrl(env.DART_VIEWER_URL_TEMPLATE, rceptNo)`의 절대 URL이다(`/filings/...` 아님). `corp_code`와 `rcept_no` 열은 두지 않는다(엑셀이 앞자리 0을 지우고 14자리 숫자를 지수로 바꿈).
  - 이를 위해 `CompareCell`의 값 셀에 `exact: string`과 `measure: 'amount' | 'percent' | 'percent_point'`를 추가해 화면·CSV·차트가 같은 `Result`를 쓴다(`text`는 그대로).
  - 수식 방어(P3-20 그대로): 텍스트 셀의 **첫 글자**가 `=`, `+`, `-`, `@`, U+0009(탭), U+000D(CR)이면 `'`를 앞에 붙인 뒤 RFC 4180 따옴표를 적용한다. 숫자 셀은 `^-?(0|[1-9][0-9]*)(\.[0-9]+)?$`를 만족할 때만 접두 없이 그대로 쓰고(음수 포함), 만족하지 않으면 텍스트로 낮춰 같은 방어를 적용한다. 전각 `＝＋－＠`와 선행 LF·공백은 접두하지 않는다(보안 리뷰: 추가 필요 없음, 회사 이름은 OpenDART 회사 마스터 출처).
  - 응답: `200` `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="compare-{a}[-{b}]-{basis}.csv"`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. 파일 이름은 ASCII이며 8자리 코드와 `basis` 열거값으로만 만든다(헤더 주입 불가). `400 invalid_input`: 회사 코드 형식 오류, 같은 회사 두 번, 내려받을 표 없음(`!view.showTable`). 교차 출처는 `403 forbidden`. `Sec-Fetch-Site: none`(주소창 직접 입력·앵커 다운로드)의 GET은 기존 규칙대로 허용된다.
  - UI: `/compare`의 비교 표 구역 머리글에 `<a href download>` "CSV 내려받기 (정확한 금액)"(`compareExportHref(query)`, `showTable`일 때만).
- 검토한 대안: 화면과 같은 넓은 표 복사(한 행·열에 단위와 통화가 섞임), 화면 선택 단위로 반올림한 값(정밀도 손실, D10의 "원 단위 그대로"와 충돌), `/compare/statements`까지 포함(S12에 불필요), 한글 파일 이름 + RFC 5987(정제·인코딩 위험), 앱 수준 요청 제한(새 버킷·환경 변수·ADR-100이 피한 인스턴스 간 설계 필요).
- 선택 이유: 긴 형식은 필터·피벗이 쉽고 단위가 모호하지 않다. 정확한 값은 화면과 테스트로 대조된다. 같은 출처·읽기 전용·비밀 없음이라 기존 공개 검색 라우트와 같은 보호로 충분하다.
- 영향:
  - 엑셀에서 수식 방어용 `'`가 그대로 보인다(P3-20의 예상된 부작용). 긴 숫자는 지수로 보일 수 있어 코드 열을 내보내지 않는다.
  - 외화 보고 회사의 금액은 그 통화 정수이며 `통화` 열과 `단위` 열에 적힌다. 통화가 다르면 차이 열은 계산하지 않는다([ADR-101](DECISIONS.md)).
  - 공개 라우트가 25개에서 26개가 되었다(`no-outbound-static` 허용 목록과 README "Admin API" 표에 한 행씩).

## ADR-109: 추세 차트는 서버 렌더 SVG이며 `metric` URL 상태와 BigInt 좌표를 쓴다 (이슈 #96, P3-M4)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: 제품 결정 D8(추세 차트), 인수 기준 P3-21(접근성·375px·텍스트 대안), 시나리오 S13(키보드). 사용자 결정 6(2026-12-16, 추천안 승인).
- 결정:
  - URL 매개변수 `metric`: 허용값 18개(금액 12 + 비율 6, 증감률·전환 행 제외), 기본 `revenue`(직렬화에서 생략), 알 수 없는 값은 조용히 기본값(ADR-096·H8 관례). 직렬화 순서 `a, b, unit, basis, metric`. `compare-query.ts`에 문자열 리터럴로 두어 `compare-metrics`를 임포트하지 않는다. `/compare/statements`로 이동하면 `metric`은 버려진다(`serializeFullStatementQuery`는 무시).
  - 서버 컴포넌트(`CompareChart.tsx`)와 순수 뷰 모델(`compare-chart.ts`의 `buildCompareChart`). 클라이언트 JS가 없다. 차트는 표와 같은 행(`row.key === query.metric`)의 회사 열만 읽으므로 기준 해석·빈 셀 사유가 표와 같다. 표 구역 뒤, 지표 산식 앞에 놓고 `view.showTable`일 때만 그린다.
  - 좌표는 전부 BigInt 고정소수(SVG 단위의 10분의 1): `y = 200 − roundDivHalfAwayFromZero((v − min) × 1700, range)`, x는 40~360 사이 균등(연도 하나면 가운데). `Number(`·`parseFloat`·`parseInt`·`toFixed`·`Math.round` 등은 금지(`compare-static` 정적 테스트의 Number 금지 목록에 포함). 2^53을 넘는 금액도 정확하다.
  - 값 규칙: 빈 셀은 점이 없고 선이 끊긴다(`desc`에 사유). 영역은 항상 0을 포함하고(`[min(0,minV), max(0,maxV)]`) 0선을 강조한다(범위가 0이면 1). y 눈금은 0, 최대, 최소 순으로 고르되 14 SVG 단위 안에 있는 겹치는 눈금은 버린다(0은 항상 유지). 금액 지표에서 그려지는 값의 통화가 둘 이상이면 차트를 그리지 않고 "보고 통화가 달라 금액 추세를 그리지 않습니다 (환산 없음). 비율 지표를 선택하세요."를 안내(`info`)로 보인다. 비율은 통화와 무관하게 그린다. 값이 없으면 "선택한 지표의 값이 없습니다."
  - 색에만 의존하지 않는다: 회사 A는 실선 + 원형 표식(`brand-700`, #1e40af), 회사 B는 점선(`stroke-dasharray="6 4"`) + 사각형 표식(`amber-700`, #b45309). 둘 다 그래픽 3:1 이상. 범례는 HTML `<ul>`에 글자로 "실선·원형 표식"/"점선·사각형 표식"을 쓴다. `<figure>` + `<svg role="img" aria-labelledby>` + `<title>`(지표·단위) + `<desc>`(모든 값을 글자로) + `<figcaption>`("정확한 값은 위 비교 표에 있습니다"). 표가 정확한 접근 가능 대안이다.
  - CSP: `style=` 속성을 쓰지 않고 표현 속성과 Tailwind `stroke-*`/`fill-*` 클래스만 쓴다(정적 테스트가 `CompareChart.tsx`의 `style=`을 금지). 회사 이름은 React 텍스트 노드로만 들어간다.
  - 지표 선택: 차트 구역 안의 JS 없는 GET 폼(`<label>` + `<select name="metric">`, `금액`/`재무비율` `<optgroup>`, "보기" 버튼, 숨은 `a`/`b`와 기본이 아닌 `unit`/`basis`). `CompareOptions`는 기본이 아닌 `metric`을 숨은 입력으로, `CompareSelector`는 `metric` 속성을 `compareHref`에 넘겨 상태를 유지한다.
- 검토한 대안: 금액만 또는 비율만 선택 가능(비율만이면 통화 문제는 없으나 매출 추세를 못 봄), 기본 영업이익률(금융업 매출 부재엔 유리하나 덜 직관적), 클라이언트 차트 라이브러리(새 의존성·CSP·번들 증가), 통화 환산(환율 출처 없음, [ADR-101](DECISIONS.md)).
- 선택 이유: 서버 렌더 SVG는 의존성이 없고 CSP와 접근성 규칙을 정적 테스트로 고정할 수 있다. BigInt 좌표는 `compare-metrics`의 정확성 규칙(ADR-097)을 그대로 따른다.
- 영향:
  - 눈금 간격 제거 때문에 최소·최대 라벨이 0 눈금 근처에서 생략될 수 있다(`<desc>`와 표에는 모든 값이 있음). QA 관찰 LOW로 이월했다.
  - 옵션·차트 GET 폼은 기본값도 `metric=revenue`, `unit=eok&basis=auto`처럼 제출해 정규형이 아닌 URL을 만든다(서버 동작·화면은 같음). 이월했다.

## ADR-110: 재무 수치 골든 평가(P3-24)의 방법과 개발 DB 읽기 전용 접근 (이슈 #96, P3-M4)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: 인수 기준 P3-24는 3개 이상 회사 × 2개 연도의 저장 수치가 공시 문서와 문서의 반올림 단위 안에서 일치함을 `docs/research/`에 기록하라고 요구한다. 개발 DB의 `filing`·`document_paragraph`·`report_chunk`·`report`는 0행이라 사업보고서 문서가 오프라인에 없다. 사용자 결정 7–9(2026-12-16, 추천안 승인).
- 결정:
  - 정답 출처: 실제 사업보고서 `document.xml`. 호출은 **상한 10회**(실제 8회)이고 `fin_key_account`에 저장된 `rcept_no`와 같은 공시 버전을 쓴다. 캐시는 저장소 밖(0700/0600), 재실행은 0회다. 보조로 0회 크로스체크(`fin_key_account` vs `fin_raw_statement`)를 붙이되 같은 DART 데이터 계열이라 독립 출처가 아님을 문서에 명시한다.
  - 블라인드 라벨링: DB 접근이 없는 별도 호출이 `extract` 결과만 읽고 인쇄된 값·표 단위·부호·`absent`를 `docs/research/data/p3-m4-fin-golden-truth.json`에 옮긴다. 파일 sha256을 `compare` 전에 고정하고 `parseTruth`가 `--expect-sha256`과 다르면 실행을 거부한다(P2-25 선례).
  - 대상: 삼성전자·현대해상(보험, 매출액 행 없음)·써니전자(별도 전용)·코오롱티슈진(USD) × 2024·2025 × 6계정 = 48쌍.
  - 허용 오차(실행 전 고정): `2|s − g·m| ≤ m`(m = 표 단위 배수)이면 PASS. 양쪽 부재 `n/a`, 한쪽만 있으면 FAIL, 게이트는 비교 가능한 쌍 100% PASS(FAIL은 원인을 진단해 기록, 조용히 허용하지 않음).
  - 개발 DB 접근: `compare`·`crosscheck`(와 `fetch`의 대상 조회)는 개발 DB `dart_api`를 읽기 전용으로 읽는다. 새 가드 `finGoldenReadUrl`은 `localhost`/`127.0.0.1`:54339, DB 이름 정확히 `dart_api`, 쿼리 매개변수는 `sslmode`·`application_name`만 허용한다(수정 1회차: `pg-connection-string`이 `host`·`port` 쿼리 매개변수로 URL을 덮어쓰는 우회를 막으려고 `options`만 막던 규칙을 허용 목록으로 바꾸고 기존 `evalDbUrls`에도 같은 규칙을 적용). 세션 `default_transaction_read_only=on`, `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`, 접속 후 `current_database()`·`transaction_read_only` 재확인, `assertSelectOnly`, `ROLLBACK` 종료. `fetch`의 호출·원장은 기존 `evalDbUrls`의 `dart_api_eval`을 쓴다. 연결 문자열은 마스킹한다.
  - CI 제외: package 스크립트 `eval:fin`은 `eval:qa`와 함께 평가를 부르는 유일한 스크립트이며 `eval-not-in-ci` 테스트가 CI·playwright·연쇄 호출을 금지한다. `eval:fin`은 `server-only`를 쓰지 않아 `--conditions=react-server`가 없다.
- 검토한 대안: 0회 크로스체크만(이미 일치하나 같은 데이터 계열이라 P3-24를 약하게만 충족), 사용자가 DART 사이트에서 직접 옮겨 적기(시간 소요), `pg_dump`/`pg_restore`로 `dart_api_eval`에 복사 후 비교(P2의 "평가는 `dart_api`를 건드리지 않는다" 규칙 유지, 단계·디스크 증가).
- 선택 이유: 실제 공시 문서가 독립 출처이고, 블라인드·sha256 고정이 라벨링 편향을 막는다. 읽기 전용 다중 방어로 개발 DB를 안전하게 직접 읽을 수 있다.
- 영향:
  - 결과(2026-12-16): 48쌍 중 비교 가능 46쌍 모두 PASS, 차이 0, `n/a` 2(현대해상 `revenue`), 크로스체크 92/92. 자세한 내용은 [연구 문서](research/2026-12-16-p3-m4-fin-golden.md).
  - `assertSelectOnly`는 보조 장치이며 `SELECT ... INTO`와 `set_config(...)`를 거부하지 않는다(실제 방어는 읽기 전용 세션·트랜잭션). 이월.
  - 추출 휴리스틱(`N. (연결)재무제표` 제목 기준)은 4개 회사·2개 연도에서만 검증됐다.
  - 개발 DB `dart_api`에 새로 읽는 경로가 생겼으므로 P2의 "eval은 `dart_api`를 건드리지 않는다" 규칙은 `eval:fin`에 한해 "읽기 전용으로만 읽는다"로 바뀐다.

## ADR-111: `fnlttSinglAcntAll`의 `000` + `list` 키 없음은 항목 실패이며 기존 스냅숏을 덮어쓰지 않는다 (이슈 #96, P3-M4, H3)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: [ADR-107](DECISIONS.md)이 수용한 한계(DB 2라운드 LOW 1). 클라이언트의 `fullStatementResponseSchema.list`가 `.optional().default([])`여서 상태 `000`에 `list` 키가 없으면 빈 목록이 되어 `fetch-full`이 `saveFullNoData`로 기존 `ok` 스냅숏을 덮어썼다. 사용자 결정 10(2026-12-16).
- 결정:
  - `src/core/opendart/client.ts`: `fnlttSinglAcntAll`에서 상태 `000`인데 `list` 키가 없거나 배열이 아니면 `DartInvalidResponseError`(`fnlttSinglAcntAll.json 응답 형식이 올바르지 않습니다.`)를 던진다. `013`은 스키마 해석 전에 처리되므로 영향이 없다. `list: []`는 그대로 `kind:'ok', rows: []`이고 `no_data`가 된다.
  - `fetch-full.ts`는 `DartError`를 항목 실패(`invalid_response`, `recordFullFailure`)로 처리한다. 기존 `ok`/`no_data` 스냅숏의 `status`·`rows`·`rcept_no`·`fetched_at`과 `fin_raw_statement`는 바뀌지 않고 `consecutive_failures`·`last_error_class`·`last_dart_status`·`attempted_at`만 갱신되며 쿨다운(15분 → 24시간)이 적용된다.
  - 벌크 경로(`fnlttMultiAcnt`)는 바꾸지 않는다. `persist.ts`의 오래된 행 삭제는 매핑된 행이 있는 (회사, 기준) 쌍으로 범위가 좁혀져 빈 목록이 아무것도 지우지 않는다(검증됨).
- 검토한 대안: 현행 유지(데이터 소실), `list` 누락을 `no_data`로 두되 기존 `ok`를 덮어쓰지 않기(상태가 모호해짐).
- 선택 이유: 형식이 틀린 200 응답은 "데이터 없음"이 아니라 이상 응답이며, 정상 데이터를 지우지 않고 쿨다운이 호출 횟수를 제한한다.
- 영향: 형식 오류가 반복되면 `consecutive_failures`가 쌓이고 관리자 화면에 `invalid_response`로 보인다. 기존 통합 테스트의 "`000` 인데 `list` 가 없으면 빈 목록이다"는 의도적으로 뒤집혔다.

## ADR-112: 외화 보고 회사의 저장하지 않은 금액 안내는 `rejected_count` 근사이며 H19 문구를 ADR-101에 맞춘다 (이슈 #96, P3-M4, H7·H19)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: P3-M3 재측정에서 USD 보고 회사(코오롱티슈진)의 EPS 같은 소수 금액이 `amt = null`로 저장되어 화면에 값 없이 보인다. 스키마를 바꾸려면 마이그레이션·승인·DB 리뷰가 필요하다. 사용자 결정 10(2026-12-16).
- 결정:
  - H7(표시만): `fin_full_statement.rejected_count`를 방문자 읽기 쿼리에서도 선택해 `FullStatementSnapshotDTO.rejectedCount`로 노출한다(관리자 전용 열이 아님, [ADR-047](DECISIONS.md)). 표시 중인 `ok` 스냅숏이 **원화가 아니고** `rejectedCount > 0`이면 `fraction_rejected` 안내(`info`, `field: null`)를 보인다: "저장하지 않은 금액·행이 있습니다(예: 소수 단위 주당이익). 해당 값은 표에 없거나 '—'로 표시됩니다 (USD)." 통화는 정렬해 쉼표로 잇는다. `/compare/statements`의 일반 안내 반복문이 그려서 페이지 변경은 없다.
  - 근사: `rejected_count`는 소수·범위 밖 금액뿐 아니라 다른 회사·알 수 없는 `sj_div`·빈 계정명·형식 오류로 버려진 행도 센다. 그래서 안내가 사유를 과대 보고할 수 있고 문구를 두 경우 모두를 포함하도록 "금액·행"으로 썼다(코드 리뷰 LOW 1, DB 리뷰 LOW 2). 소수 금액을 저장하는 스키마 변경(bigint → numeric)은 하지 않는다.
  - H19: `non_krw` 안내를 [ADR-101](DECISIONS.md)에 맞춰 다시 썼다. 기본 문장 "원화가 아닌 통화로 보고한 열이 있습니다 (환산 없음)."에 차이 열이 막히면 "가장 최근 연도의 두 회사 중 원화가 아닌 열이 있어 차이 (A − B) 열은 계산하지 않습니다.", 차이 열이 있고 막히지 않으면 "차이 (A − B) 열은 가장 최근 연도의 두 회사가 모두 원화일 때만 계산합니다."를 덧붙인다. `환산 없음`은 유지한다.
- 검토한 대안: 소수 금액 저장(`bigint` → `numeric`, 마이그레이션·`pg_dump`·승인·DB 리뷰 필요, 지금은 비추천), 안내 없음(화면의 `—`가 설명 없이 남음), 사유별 개수 열 추가(스키마 변경).
- 선택 이유: 스키마 변경 없이 사용자가 `—`의 이유를 알 수 있다. 과대 보고 위험은 문구로 흡수한다.
- 영향: 원화 열에는 이 안내가 나오지 않는다. 사유별 개수는 구분할 수 없다(뷰 모델 테스트는 문구만 검증).

## ADR-113: 하드닝 범위 — 수용한 항목과 E2E 연도 도우미 (이슈 #96, P3-M4)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: P3-M2·M3 이월 항목 중 P3-M4에서 무엇을 하고 무엇을 수용·보류할지. 사용자 결정 5, 10, 11(2026-12-16).
- 결정:
  - H1(E2E 연도 하드코딩): `tests/e2e/support/years.ts`에 `latestFullYear`를 옮기고 `compare-data.ts`의 `YEARS`를 `[L−4..L]`로, `compare.spec.ts`의 2021–2025 리터럴을 `Y0..Y4`로 바꿨다. 단위 테스트 `e2e-years.test.ts`가 하드코딩 재발을 막는다. **`/compare`가 2027-01-01 KST에 깨진다는 원래 가설은 재현되지 않았다**(`/compare`의 연도는 시계가 아니라 `fin_load_period`에서 오고 시드가 이를 고정함). 리팩터는 그대로 적용했고 시드 시계를 1년 늦춘 실행(`E2E_FAKE_NOW=2027-01-05T00:00:00Z`)도 통과했다.
  - H17: `retrieval-plan.test.ts`의 `measureBlocks` 호출 3곳에 `P95_LIMIT_MS`를 명시적으로 넘기고 정적 테스트(`retrieval-plan-limit.test.ts`)로 고정한다.
  - H8(수용): `/compare/statements`의 잘못된 `year`·`sj`·`unit`은 조용히 기본값으로 돌아가는 현재 동작을 유지한다([ADR-096](DECISIONS.md)과 일관, 인라인 안내를 추가하지 않음).
  - H2/Q5(요청 제한): 앱에 두지 않고 프록시/WAF에 맡긴다는 [ADR-100](DECISIONS.md) 판단을 새 `GET /api/compare/export`에도 적용한다([ADR-108](DECISIONS.md)).
  - H9(수용): [ADR-097](DECISIONS.md) U4 반올림을 유지한다. 정확한 값은 `won` 단위와 CSV에서 본다.
  - 보류: H4, H5, H6, H10–H16, H18, H20–H23(현재 가치가 낮음. H6은 raw PK에 `rcept_no`가 필요해 스키마 변경). H24는 예상된 동작이다.
- 검토한 대안: H7을 소수 금액 저장으로 해결([ADR-112](DECISIONS.md)), H8에 인라인 안내 추가(`/compare`와 달라짐), 앱 수준 요청 제한([ADR-108](DECISIONS.md)).
- 선택 이유: 데이터 소실·시한폭탄성 항목([ADR-111](DECISIONS.md), H1)을 먼저 처리하고 가치가 낮거나 스키마 변경이 필요한 항목은 미룬다.
- 영향: H8·H9는 알려진 동작으로 남는다. 보류 항목은 [프로젝트 현황](PROJECT_STATUS.md)의 이월 목록에 있다.

## ADR-114: 차트 y 눈금은 최대·최소 라벨을 우선하고, 관심 회사 안내는 상장 코드가 있을 때만 보인다 (이슈 #99, Phase 3 이월 정리)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: P3-M4 이월 항목 정리. 0 근처의 최솟값·최댓값 라벨이 눈금 중복 제거로 사라졌고([ADR-109](DECISIONS.md)), 전체 재무제표의 관심 회사 안내가 상장폐지 회사에도 보일 수 있었다.
- 결정:
  - y 눈금 라벨 우선순위: `[max, min, 0]` 순으로 고르고 14 SVG 단위 안에서 겹치면 뒤의 눈금은 라벨을 버린다. 0 눈금은 라벨이 없어도 `label: null`인 눈금선으로 남겨 0 기준선을 항상 그린다.
  - 안내 조건: `src/lib/full-statement-view.ts`의 관심·미관심 안내(예: "자동으로 불러옵니다")는 `stockCode !== null`일 때만 보인다. 이는 `listFullSweepCorps`의 대상 조건과 맞춘 것이다.
  - 같은 변경에서 `fin_raw_statement.body`의 `list` 밖 필드를 저장 전에 정리한다(`sanitizeFullBodyEnvelope`). 행 안의 `\u0000`은 그대로 `unstorable_response`다.
- 검토한 대안: 눈금 라벨 기준 0 우선 유지(extreme 라벨이 사라지는 문제 그대로), 0 라벨을 최소·최대로 대체(0 기준선 의미가 흐려짐), 상장폐지 판별(`corp.stock_code`가 폐지 때 비워지는지 코드로 증명할 수 없어 제외), `FIN_FULL_ENABLED` 노출(웹에 새 설정 표면이 필요).
- 선택 이유: 극값 라벨은 값 해석에 필수이고 0선은 라벨 없이도 읽힌다. 상장 코드 유무는 이미 선택된 값으로 증명 가능한 가장 값싼 근사다.
- 영향: `CompareChartTick.label`은 `string | null`이다. 상장폐지된 관심 회사와 `FIN_FULL_ENABLED=false`에서의 안내는 수용된 한계로 남는다([프로젝트 현황](PROJECT_STATUS.md)).

## ADR-115: Phase 4 지분/주주 변동 추적 제품 결정 D1–D11 (이슈 #102)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: Phase 4(지분/주주 변동 추적, 이슈 #102) 계획 전에 product-analyst가 사용자 결정이 필요한 항목 D1–D11을 선택지와 권장안으로 제시했다. 사용자가 11개 모두 권장안으로 승인했다. [ADR-086](#adr-086-phase-3-회사-간-재무-비교-제품-결정-d1d12)과 같은 형식이다.
- 결정:
  - D1(A): 활성 관심 회사만. 관심 회사에서 빼도 데이터는 유지하고 갱신만 멈춘다.
  - D2(C): `majorstock`, `hyslrSttus`, `hyslrChgSttus`, `stockTotqySttus`. 임원·주요주주 소유보고, 자기주식, 소액주주는 제외한다. 스파이크에서 쓸 수 없다고 확인된 출처는 뺀다.
  - D3(A): 정기보고서는 최근 5개 사업연도의 사업보고서(`reprt_code` 11011), 대량보유는 응답이 주는 전체 이력. 스키마에 보고서 코드를 보관해 반기·분기로 확장할 여지를 둔다. 대체됨 (2026-12-16, [ADR-116](#adr-116-p4-m0-스파이크-결과와-d3-조정--대량보유는-약-2년-창--이전은-공시-목록만-이슈-105)): "대량보유는 응답이 주는 전체 이력" 부분. 5개 사업연도 부분은 그대로 유효하다.
  - D4(B): 공백·전각/반각·'(주)'↔'주식회사'만 결정적으로 정규화한다. 다른 이름을 같은 주주로 합치지 않고 원래 이름을 항상 보여 준다.
  - D5(C, 차트 1개 포함): 개요 `/ownership`, 회사별 상세 `/ownership/{corpCode}`(표 + 최대주주 지분율 SVG 추세 차트 1개).
  - D6(A): 분류·대량보유 토글·Slack은 바꾸지 않는다. 공시 상세와 알림에서 지분 화면으로 링크만 추가한다.
  - D7(B): 매주 갱신, 관리자 '지금 갱신'(큐 등록만), 새 대량보유·정기보고서 공시를 감지하면 다음 주기에 한 번 갱신한다. 폴링 트랜잭션에는 훅을 넣지 않는다(ADR-104 방식).
  - D8(A): LLM을 사용하지 않는다.
  - D9(B): 회사별 CSV(ADR-108 규칙 재사용).
  - D10(A): DART와 같이 모든 주주 이름을 공개 화면에 표시한다.
  - D11: (a) `/compare/statements` 회사 선택기는 Phase 4 UI 전에 별도의 작은 이슈로 처리, (b) `rcept_no` 스키마 변경(H6)은 보류, (c) 워커 루프 스모크 테스트는 P4-M1에서 공용으로 만든다.
  - 안전 가정: 공개 읽기 전용, 변경은 관리자 전용·큐 등록만, 서로 다른 출처·기준의 지분율은 하나의 계열로 그리거나 합산하지 않는다.
- 검토한 대안: D1-B/C(임의 상장사 관리자 조회, 전체 상장사 일괄 약 64,000회), D2-A/B/D(DS004만, DS002만, `elestock` 등 추가), D3-B/C/D(반기·분기 추가, 2015년 이후, 3년), D4-A/C/D(정확 문자열, 별칭 표, LLM), D5-A/D(표만, 회사 간 비교), D6-B/C/D(공시 상세에 구조화 5% 데이터, 새 알림 범주·임계값, 별도 토글), D7-A/C/D(주 1회 + 수동, 일간, 수동만), D8-B/C(AI 해설, Q&A), D9-A/C(없음, XLSX 새 의존성), D10-B(개인 이름은 관리자만), D11 각 항목의 포함·연기 대안.
- 선택 이유: 활성 관심 회사 11곳 기준 초기 약 176회·주간 약 77회로 호출 비용이 소프트 상한 10,000에 비해 작고 알림 모델(ADR-033)과 일치한다. 정체성을 만들어 내지 않는 결정적 정규화와 LLM 미사용이 정확성을 지킨다. 알림 의미를 바꾸지 않아 회귀 범위가 작다. 이벤트 감지를 스윕에서 하면 Phase 1 영속화를 건드리지 않는다.
- 영향: 기능 기록 [Phase 4](features/2026-12-16-phase4-ownership.md)의 인수 기준 P4-1~28과 마일스톤 P4-M0~M3의 근거다. 다음은 P4-M0 스파이크(호출 ≤100회)이며 결과로 D2 출처 집합, 호출 공식, DS004 정정 규칙, 응답 크기 가능 여부를 확정한다. 새 마이그레이션은 사용자 승인과 `pg_dump` 백업이 필요하다. 호출 수는 스파이크 전 추정이다.

## ADR-116: P4-M0 스파이크 결과와 D3 조정 — 대량보유는 약 2년 창 + 이전은 공시 목록만 (이슈 #105)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: P4-M0 스파이크(OpenDART 68/100회, [결과](research/2026-12-16-p4-m0-spike.md))에서 `majorstock`(DS004)이 전체 이력이 아니라 접수일 2024-12-20 이후의 약 2년만 준다는 것을 확인했다. 모든 회사에서 같다. `list.json` D001에는 2015~2021년부터의 더 오래된 5% 보고가 있지만 `majorstock`에는 없다. 한 번의 실행으로는 이동 창인지 고정 시작점인지 구별할 수 없다. ADR-115의 D3 "대량보유는 응답이 주는 전체 이력"이 성립하지 않아 사용자 결정이 필요했다.
- 결정(사용자, 2026-12-16): D2는 그대로(네 엔드포인트 모두 사용 가능). D3를 "2년 + 이전은 공시 목록만"으로 바꾼다.
  - `majorstock` 행(수치 포함)은 약 2년 창만큼 저장하고, 창이 이동해도 지우지 않고 계속 쌓는다.
  - 2년보다 오래된 5% 보고는 `list.json` D001 메타데이터(접수일, 제출인, 보고서 형식, 출처 링크)만 보이고 수치는 보이지 않는다.
  - 장기 추세는 DS002 `hyslrSttus` 연말 값(5개 사업연도, 11011)으로 본다. DS002 깊이는 12년 이상이다.
- 검토한 대안: (b) 공시 문서를 파싱해 오래된 수치를 얻는다(범위 밖, 비용 큼). (a) 2년 깊이만 받아들이고 오래된 이력은 없음으로 둔다. (c) DS002 연말 이력만 쓰고 DS004는 최근 사건에만 쓴다(채택안에 포함).
- 선택 이유: 추가 호출이 거의 없고(회사당 `list.json` D001 쪽 호출) 이력을 잃지 않으며(계속 쌓기) 수치가 없는 오래된 보고도 출처로 갈 수 있다. 수치를 만들어 내지 않아 정확성 규칙(P4-15)과 맞다.
- 영향: [기능 기록](features/2026-12-16-phase4-ownership.md)의 P4-5·P4-6·P4-7·P4-11·P4-12·P4-26 조정. 오래된 보고를 위한 메타데이터 저장 형태는 P4-M1 계획에서 정한다. 2년 창을 지나면 행이 사라지므로 첫 적재와 주간 갱신이 중단 없이 이어져야 한다. 이동 창 여부는 후속 실행에서 확인한다.

## ADR-117: P4-M0 호출 공식과 정정·분모 결과 (이슈 #105)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: ADR-115는 회사당 최초 16회, 주간 7회로 추정했다. 스파이크가 호출 수를 줄이는 근거와 정정·조인 동작을 실측했다.
- 결정:
  - 회사당 최초 적재 = `majorstock` 1 + `hyslrSttus` 3(Y, Y−2, Y−4) + `hyslrChgSttus` 5 + `stockTotqySttus` 5 = 14회(11곳 154회), 여기에 오래된 5% 보고 메타데이터용 `list.json` D001 쪽 호출이 더해진다. `hyslrSttus` 한 응답이 연초(`bsis_*`)와 연말(`trmend_*`)을 담고 연초가 전년 연말과 28/28 일치하기 때문이다. 단, 한 해에만 있는 행(전년만 2, 올해만 3)은 모두 보유 수량 0이었고 표본은 2개 회사뿐이다. P4-M1이 다른 회사에서 0이 아닌 보유자가 해 사이에 빠지는지 반드시 확인한다.
  - 정상 상태: 회사당 주 1회 `majorstock`(한 응답이 창 전체) + 새 정기보고서가 `list.json`에 보일 때만 회사당 3회(DS002).
  - 정정: DS004는 `latest-only`(원본은 빠지고 [기재정정]이 나옴, 정정 쌍 1개 근거). DS002는 한 응답이 하나의 `rcept_no`를 가지며 최신 `rcept_no`로 대체한다(ADR-089 패턴).
  - 출처 링크: `majorstock` 행의 `rcept_no`는 발행사 `corp_code` 아래 `list.json` D001에 있다(창 안 48/48). `filing` 테이블 조인은 개발 DB가 비어 측정하지 못했다.
  - `majorstock`은 발행사 기준으로만 조회된다. 보유자 코드로는 그 보유자의 다른 회사 보고를 찾을 수 없다.
  - 지분율 기준: DS004(보고자별, 보고 시점)와 DS002(사업연도 말 표)는 따로 라벨을 달고 맞추지 않는다(P4-15 확정).
- 검토한 대안: 연도마다 3개 엔드포인트를 모두 호출(회사당 16회), DS002를 매주 호출(7회/주).
- 선택 이유: 같은 정보를 더 적은 호출로 얻고 `list.json` 감지가 DS002 호출을 새 정기보고서에만 한정한다.
- 영향: P4-7·P4-26의 상한을 위 공식으로 쓴다. 첫 `filing` 조인과 관심 회사 규모는 개발 DB에 데이터가 생긴 뒤 캐시로 0회 호출 재측정한다.
- 갱신 (2026-12-17, [ADR-122](DECISIONS.md)): 위 "P4-M1이 다른 회사에서 ... 반드시 확인한다"는 사용자 결정으로 P4-M3 골든 평가로 미뤘다.
- 대체됨 (2026-12-17, [ADR-128](DECISIONS.md)): ~~회사당 최초 적재 = `majorstock` 1 + `hyslrSttus` 3(Y, Y−2, Y−4) + `hyslrChgSttus` 5 + `stockTotqySttus` 5 = 14회(11곳 154회)~~ P4-M3 골든 평가의 연도 간격 점검이 FAIL(4개 회사 중 1곳 통과)이어서 사용자가 `hyslrSttus`를 5개 연도 모두 받기로 결정했다. 최초 적재는 `majorstock` 1 + `hyslrSttus` 5 + `hyslrChgSttus` 5 + `stockTotqySttus` 5 = 16회(11곳 176회)에 D001 페이지가 더해진다. "연초가 전년 연말과 28/28 일치"하는 것은 같은 보유자·종류가 두 보고에 모두 있을 때뿐이고, 다음 보고의 기초에서 빠지는 전기 보유자가 있어 연도 건너뛰기는 안전하지 않다. 정상 상태 주간 공식은 바뀌지 않는다.

## ADR-118: OpenDART 오류 처리 사실 — 결정적 503, `013`, 형식 변이 (이슈 #105, P4-M1 입력)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: P4-M1 클라이언트는 `src/core/opendart/status-codes.ts`와 ADR-107/ADR-111 패턴으로 오류를 처리한다. 스파이크가 새 사실을 확인했다.
- 결정(구현 입력):
  - 잘못된 `reprt_code`(예: 11010)는 HTTP 503과 `resultCode`/`resultMsg`/`type`의 표준이 아닌 본문(DB ERROR)을 결정적으로 돌려준다. `reprt_code`는 허용 목록(11011/11012/11013/11014)으로 호출 전에 검증하고 503을 항상 일시 장애로 보지 않는다.
  - 존재하지 않는 `corp_code`와 데이터 없음은 HTTP 200 + `013` + `list` 키 없음이다(`100`, `021` 아님). `no_data`로 저장하고 기존 `ok` 데이터를 덮어쓰지 않는다.
  - `majorstock`은 `page_no`, `page_count`를 무시한다. 페이지 나누기를 구현하지 않는다.
  - 파싱은 형식 변이를 받아야 한다: 쉼표 유무의 정수, `-`, 앞의 `-` 음수, `NN.NN%`, 각주 표시가 섞인 숫자 열, 날짜 `YYYY-MM-DD`·`YYYYMMDD`·`YYYY년 MM월 DD일`. `relate`·`stock_knd`는 공백·줄바꿈을 정규화한다. 이들을 0으로 바꾸지 않는다(P4-5).
  - 상장 전·상장폐지 회사에도 DS002 데이터가 있으므로 "상장폐지 → DS002 `013`"을 가정하지 않는다.
- 검토한 대안: 모든 5xx 재시도(결정적 503을 무한 재시도), 응답 본문으로 일반 처리.
- 선택 이유: 호출 낭비와 예산 소모를 막고 잘못된 0 저장을 피한다.
- 영향: P4-1·P4-3·P4-5 테스트 픽스처. 스파이크 스크립트도 같은 규칙(반복되는 같은 5xx는 실패로 캐시)을 쓴다.

## ADR-119: /compare/statements 선택기·옵션 폼 공유와 연도·안내 규칙 (이슈 #108)

- 날짜: 2026-12-16
- 상태: 유효
- 배경: D11-a(ADR-115)에 따라 Phase 4 UI 전에 P3-M3 편차(ADR-106)를 해소한다. `/compare/statements`에는 회사 선택기가 없었고 단위·기준 폼이 `CompareOptions`와 중복이었다. 회사를 바꿀 때 연도를 어떻게 다룰지와 슬롯 안내 위치는 열린 결정이었다.
- 결정:
  - D1-a: 선택·바꾸기·지우기 링크는 URL에 명시한 창 안 연도만 유지한다. 명시하지 않았거나 창 밖인 연도는 새 회사 쌍에 맞게 다시 정한다. 옵션 폼은 표(열)가 보일 때만 표시 연도를 보낸다. `sj`·`unit`·`basis`는 항상 유지한다.
  - D2: 슬롯에 묶인 안내는 선택기 아래 인라인(`compare-slot-problem-a|b`)으로 보이고 페이지 안내 목록에는 `field === null`만 남는다.
  - 구조: 선택기는 문자열 `target`(`{path, preserved}`)만 받고 `compare-query`만 임포트한다(zod가 클라이언트 번들에 들어가지 않음). 옵션 폼은 서버 컴포넌트 하나가 `kind`로 두 화면을 처리한다.
- 검토한 대안: 보이는 연도를 항상 고정(회사가 바뀌어도 연도 유지, 새 회사에 데이터가 없을 수 있음), 안내를 페이지 목록에 유지, 선택기가 `fullStatementsHref`를 직접 임포트(zod 번들), 함수 prop(서버→클라이언트 직렬화 불가).
- 선택 이유: 사용자가 보지 않은 연도가 URL에 굳는 일을 막고, 두 화면의 URL 상태를 같은 규칙으로 유지하며, `/compare` 출력은 바꾸지 않는다(ADR-096과 일관: URL이 상태, 리다이렉트 없음, 입력 오류는 200 + 인라인).
- 영향: `CompareSelector`·`CompareOptions` props 변경, `FullStatementView.selection`·`links` 추가, `full-select-companies-link`와 슬롯 안내의 페이지 목록 항목 제거. 옵션 폼은 기본 `sj=bs`를 보내지 않는다. 기록은 [Phase 3 기능 기록](features/2026-12-15-phase3-peer-comparison.md).

## ADR-120: 지분 정정은 "응답에 없는 행에 대체 표시" 규칙이며 완전성 보호 장치를 둔다 (이슈 #111, P4-M1)

- 날짜: 2026-12-17
- 상태: 유효
- 배경: ADR-117은 DS004 정정이 `latest-only`(원본이 빠지고 [기재정정]이 나옴)임을 확인했다. P4-M1은 이 규칙을 저장 쪽에서 구현해야 한다. 응답이 일부만 읽히거나 창 밖으로 밀려난 행을 정정으로 오판하면 유효한 5% 보고가 타임라인에서 사라진다(P4-6).
- 결정:
  - `own_major_holding`·`own_filing_meta`는 행을 지우지 않는다. 응답이 덮는 기간 안(`rcept_dt >= 응답의 최소 rcept_dt`)에 저장돼 있는데 응답에 없는 행에만 `superseded_at`을 찍고, 응답에 다시 나타나면 `NULL`로 되돌린다. 기간 밖으로 밀려난 행은 건드리지 않는다.
  - DS002(`own_holder`·`own_holder_change`·`own_share_total`)는 같은 (회사, 출처, 연도, 보고서) 키에 다른 `rcept_no`가 오면 머리(`own_period_report`)와 행을 새 응답으로 통째로 바꾼다. 머리(상태·`rcept_no`·`stlm_dt`·개수·`content_sha256`)가 같으면 행 테이블을 건드리지 않는다.
  - 표시를 건너뛰는 완전성 보호 장치: (a) 유효한 행이 0개, (b) 이 회사의 행인데 읽지 못한 것이 있음(접수번호 형식 오류, 접수번호는 맞는데 `rcept_dt`를 해석하지 못함, D001의 빈 `report_nm`; 중복 접수번호는 첫 사본이 남으므로 해당 없음, 플래그 `hadUnreadableOwnRow`), (c) D001은 모든 페이지를 받았고(`PartialListError`·잘림·다시 읽기 없음) 마지막 상태가 `000`이며 `rcept_no`가 문자열이 아니라 버려진 항목이 0일 때만(`droppedNoRceptNo === 0`) 표시한다.
  - D001에서 부분 실패가 나면 받은 항목은 표시 없이 업서트하고 상태 도장은 찍지 않는다. 뒤 페이지가 `013`이어도 앞 페이지 항목은 버리지 않는다(`items.length === 0`일 때만 `no_data`).
  - `no_data`는 이미 `ok`인 상태를 덮지 않는다. 저장 상태가 `no_data`인 연도 L DS002 항목은 `OWNERSHIP_REFRESH_DAYS`마다 다시 확인한다(공시 직후 DART가 아직 자료를 내지 않은 경우 이벤트 트리거가 소진되어 한 해 자료가 빠지는 것을 막는다).
- 검토한 대안: 응답에 없으면 지우기(되돌릴 수 없고 부분 응답에 취약), 보호 장치 없이 표시(읽지 못한 행이 사라진 것으로 오판). 정정 쌍 보관은 ADR-117에서 `latest-only`로 확인되어 택하지 않았다.
- 선택 이유: 표시는 되돌릴 수 있고 데이터를 잃지 않으며, "없음의 증명"이 되는 경우에만 표시해 거짓 대체를 막는다. 코드 리뷰 지적 #1·#3·#4와 DB 리뷰 LOW 2(2회차)에서 보호 장치를 보강했다.
- 영향: P4-M2 읽기 모델은 `superseded_at IS NULL`인 행만 타임라인에 쓴다. 대체 표시가 현재 오탐일 수 있는 경우는 모두 다음 완전 응답에서 자동으로 회복된다.

## ADR-121: 지분 숫자 저장 규약 — 정확 정수·정확 소수·`raw`·`NULL` (이슈 #111, P4-M1)

- 날짜: 2026-12-17
- 상태: 유효
- 배경: 지분 응답은 쉼표 숫자, `-`, 빈 문자열, `NN.NN%`, 각주 표시, 음수, 세 가지 날짜 형식이 섞여 있다(ADR-118). 부동소수점이나 0 대체는 지분율을 틀리게 만든다(P4-5).
- 결정:
  - 주식 수는 `bigint`, 지분율·증감은 자릿수 제한 없는 `numeric`(보고된 소수 자릿수 유지, 문자열로 다룬다). 부동소수점 열과 `Number()` 변환을 쓰지 않는다. `9007199254740993`이 정확히 왕복한다(테스트).
  - 해석할 수 없는 값(`-`, 빈 값, 이해 못 하는 문자)은 `NULL`이며 절대 0이 아니다. 해석하지 못한 값은 `rejected_count`(또는 `rejected_fields`)에 센다. 접수번호가 잘못된 행은 거부한다. 전부 거부되면 `all_rows_rejected` 실패로 기존 데이터를 보존한다.
  - 원래 행은 `raw jsonb`(문자열 값만, 저장 불가 문자 NUL 제거·외톨이 서로게이트 정리)에 남긴다. 같은 숫자의 표기만 다른 응답(`12.34` → `12.340`)은 `raw`가 달라 내용 변경으로 본다.
  - 이름 비교 키 `holderNameKey`(D4)는 `주식회사 가나` → `(주)가나`처럼 정규화하며 원문은 `repror`·`nm`에 그대로 둔다.
  - 빈 `repror`·빈 `se`는 행을 버리지 않고 빈 문자열로 저장한다. `corp_code` 필드가 없는 행은 요청한 회사의 행으로 본다.
- 검토한 대안: `double precision`(정밀도 손실), `numeric(p,s)` 고정(응답 자릿수가 달라 잘림 위험), 빈 값을 0으로 저장(P4-5 위반). 첫 두 대안은 구현 단계 선택 근거이며 별도 사용자 결정은 없다.
- 선택 이유: 감사 가능성과 정확성이 우선이며 화면이 `NULL`을 "정보 없음"으로 보일 수 있다.
- 영향: P4-M2 화면은 문자열 `numeric`을 그대로 표시·계산해야 하며 `NULL`을 0으로 합산하지 않는다.

## ADR-122: 지분 D001 조회 범위·`hyslr` 연도 간격·호출 공식 (이슈 #111, P4-M1)

- 날짜: 2026-12-17
- 상태: 유효
- 배경: 이전 5% 보고 메타데이터는 `list.json` D001로 받는데 시작일과 호출 비용을 정해야 했다. `hyslrSttus` 연도 간격은 ADR-117이 28/28 일치로 정했으나 한 해에만 있는 행의 표본이 2개 회사뿐이다.
- 결정(사용자 결정 2026-12-17):
  - D001 조회는 `bgn_de=20150101`부터 오늘(KST)까지 고정, `last_reprt_at=Y`, `page_count=100`, 최대 10페이지. 자동 재조회는 하지 않는다(최초·수동·재시도만). 새 5% 보고는 `majorstock` 갱신이 덮는다.
  - 대체됨 (2026-12-17, [ADR-128](DECISIONS.md)): ~~`hyslr`은 연도 {L, L−2, L−4}(ADR-117 간격)로 받는다. 다른 회사에서 해 사이에 0이 아닌 보유자가 빠지는지의 검증은 P4-M3 골든 평가로 미룬다.~~ `hyslr`도 L…L−4 모두 받는다(골든 평가의 연도 간격 점검 FAIL, 사용자 결정). `hyslr_chg`·`stock_tot`은 L…L−4다. L = `latestFiscalYear(now)`이며 KST 새해에 L이 바뀌면 새 항목이 `initial`로 나타난다(회사당 약 5회, 이전 연도 행은 보관).
  - 호출 공식: 최초 적재 ~~`14 + P`~~(대체됨 2026-12-17, [ADR-128](DECISIONS.md): `16 + P`)(P = D001 페이지 수, 최소 1, 도중에 총건수가 바뀌어 다시 읽으면 +1). 정상 상태 주간 상한 `W ≤ ceil(7 / OWNERSHIP_REFRESH_DAYS) · (1 + N_nd) + E_5% + 3 · E_annual`(`N_nd` 0–3 = 저장 상태가 `no_data`인 연도 L DS002 항목 수). 기본값·새 공시 없음이면 회사당 주 1–4회(11곳 11–44회). 실패 항목은 15분 → 1시간 → 6시간 → 24시간 사다리로만 재시도한다. 수동 요청이 보류됐다가 이어져도 호출이 늘지 않는다(받지 않은 항목만 받는다).
  - 이벤트 감지(D7-B)는 `origin='list'`, 새 `large_holding`(→ `majorstock`) 또는 `사업보고서%`(→ 연도 L DS002), `first_seen_at > fetched_at`, `rcept_dt >= KST(fetched_at) − 1일`일 때만 등록한다. 90일 백필이 최초 조회 뒤에 끝나도 헛조회를 일으키지 않는다.
  - `OWNERSHIP_ENABLED` 기본값은 `true`(자동 갱신 켜짐), `OWNERSHIP_REFRESH_DAYS` 기본 7(범위 1–365).
- 검토한 대안(계획서 열린 결정 2·3·5): D001 시작일을 DS002 창(L−4, 약 2021년)에 맞추기(페이지 적고 이력 짧음) 또는 1999-01-01(전체 이력, 장기 상장사는 페이지 많음), `hyslr` 5개 연도 전부 받기(회사당 16회로 ADR-117의 14회 공식을 깸), P4-M1 병합 직후 일회성 검증, `OWNERSHIP_ENABLED` 기본 `false`(마이그레이션 뒤 운영자가 켬).
- 선택 이유: 시작일 2015-01-01은 스파이크와 같고 약 12년이며 삼성전자 기준 2페이지, 호출 차이는 회사당 몇 페이지로 한 번뿐이다. 간격 검증은 22회 안팎의 `hyslrSttus` 호출을 골든 평가에 얹는 것이 가장 싸고, M1이 `bsis_*`·`trmend_*`를 모두 저장하므로 검증이 실패해도 계획기만 바꾸면 된다(마이그레이션 없음). `OWNERSHIP_ENABLED` 기본값은 `FIN_FULL_ENABLED`와 같아 비용이 미미하다.
- 영향: P4-7·P4-26 테스트가 이 공식을 쓴다. `majorstock`이 5% 공시 뒤에 늦게 반영되는 지연은 주간 갱신이 메운다. D001 메타데이터는 다시 받지 않으므로 오래된 5% 보고 정정은 수동 갱신으로만 따라온다.
- 갱신 (2026-12-17, [ADR-128](DECISIONS.md)): P4-M3 골든 평가가 이 연도 간격 가정을 검증했고 FAIL이어서 `hyslr`을 5개 연도 모두 받는다. 항목은 회사당 최대 17개(`majorstock`, `d001_list`, 연도 5 × 3)이고 최초 적재는 `16 + P`다. 배포 뒤 첫 스윕에서 기존 회사는 `hyslr|L−1`·`hyslr|L−3` 두 항목이 `initial`로 나타난다(회사당 2회, 일회성). 위 "검토한 대안"의 "`hyslr` 5개 연도 전부 받기"가 채택됐다. 정상 상태 주간 상한 공식과 이벤트 감지 규칙은 그대로다.

## ADR-123: 지분 수동 갱신 라우트는 409 `already_running`이며 보류된 수동 요청은 자동 재개하고 기록은 원자적으로 쓴다 (이슈 #111, P4-M1)

- 날짜: 2026-12-17
- 상태: 유효
- 배경: 인수 기준 P4-8은 409 `already_active`로 적었으나 재무 갱신 라우트(ADR-095)는 `already_running`이다. 또 관리자가 중단·소프트 상한 중에 누른 수동 요청이 보류만 되고 이어지지 않으면 UI가 말하는 "자동 재개"가 거짓이 된다(코드 리뷰 지적 #2, 중간).
- 결정:
  - 라우트 오류 코드는 409 `already_running`이다(대체됨 (2026-12-17): ~~`already_active`~~, 인수 기준 P4-8 문구도 고쳤다). 판정 순서 401 → 403 → 429 → 400 → 404 `not_watched` → 409, 성공 202 `{jobId}`, 423·감사 행 없음.
  - 수동 실행이 `aborted` 외 사유로 보류되면 `system_state['ownership_run'].pendingManual[corp] = requestedAt`을 기록한다. 스윕(중단·소프트 상한 게이트 안)이 해제 뒤 같은 `requestedAt`·같은 dedupe 키로 `reason: 'manual'` 작업을 다시 등록해 받지 않은 항목만 받는다. 수동 실행이 `completed`·`noop`이면 그 회사 항목을 지운다. 예약 실행은 건드리지 않는다. `aborted`(종료·임대 상실)는 기록하지 않는다. `OWNERSHIP_ENABLED=false`여도 같은 게이트 안에서 다시 등록한다.
  - `ownership_run` 쓰기는 한 트랜잭션에서 `SELECT … FOR UPDATE` 뒤 갱신해(행이 없으면 `INSERT … ON CONFLICT DO NOTHING` 뒤 다시 잠금) 서로 다른 회사의 동시 쓰기가 항목을 잃지 않는다(DB 리뷰 2회차 LOW 1, 단일 작업자 가정 제거). 읽기만 하는 `/status`와 스윕은 막히지 않는다.
  - 비표준 503은 DS002 세 엔드포인트에서만 `dart_db_error`로 분류해 재시도하지 않는다(ADR-118 구현. 사용자 승인 결정이며 대안은 호출 전 `reprt_code` 검증만 두고 5xx를 계속 재시도하는 것이었다. 다른 엔드포인트의 5xx는 기존 재시도).
- 검토한 대안: `ApiErrorCode`에 `already_active` 추가(인수 기준 문구와 일치하지만 같은 상황의 재무 라우트와 코드가 갈림), 보류된 수동 요청을 다시 등록하지 않고 UI 문구만 고치기(코드 리뷰가 제시한 선택지 b), 단일 작업자 가정 하의 읽기-수정-쓰기(DB 리뷰가 지적).
- 선택 이유: 기존 관례와 일치하고 마이그레이션 없이 기존 키 하나에 담으며 잠금 구간이 짧다.
- 영향: 회사가 관심 목록에서 빠지면 그 회사 `pendingManual`은 다시 추가되거나 수동·`noop` 실행이 지울 때까지 남지만 스윕은 활성 회사만 처리하므로 무해하다. DART 아닌 오류가 이어지면 표시가 남아 15분 쿨다운마다 한 번씩 재시도한다. `OWNERSHIP_ENABLED=false`여도 보류된 수동 요청은 다시 등록되며 `.env.example` 설명에 이 예외를 적었다(최종 코드 리뷰 반영).

## ADR-124: 지분 화면 읽기 규칙 — 합계 행만 쓰는 그룹 지분율, 최근 365일 5% 건수, 200 인라인 안내 (이슈 #114, P4-M2)

- 날짜: 2026-12-17
- 상태: 유효
- 배경: P4-M2 화면은 값을 DART가 보고한 그대로 보여야 한다. 스파이크는 합계(`계`) 행이 40개 그룹 중 4곳에서 보유자 행의 합과 다르고 8곳에는 없음을 보였고(ADR-121), 두 출처의 지분율은 기준이 달라 중앙값 3.46%p 차이가 난다(P4-15). 5% 보고 건수 기간은 계획 단계에 정하기로 남아 있었다(P4-11).
- 결정(메인 세션 결정 2026-12-17, 계획 권장안):
  - 5% 보고 건수는 최근 365일(KST, 오늘 포함, `rcept_dt > 오늘 − 365일`)의 대체되지 않은 `majorstock` 행이며 "최근 5% 보고일"을 함께 보인다. `majorstock` 상태가 `ok`·`no_data`일 때만 숫자(0 포함)이고 아니면 `—`와 "데이터 없음".
  - 최대주주 그룹 지분율은 최신 `ok` `hyslr` 보고(11011)의 보고된 합계 행만 쓴다(기말). 보통주 합계가 하나면 그것, 아니면 합계 행이 하나일 때 그것(주식 종류 표기), 아니면 `—`와 화면에 보이는 사유("합계 행 없음" / "합계 행이 여러 개")다. 보유자 행을 합산하지 않는다.
  - 잘못되거나 알 수 없거나 관심 회사가 아니면서 데이터가 없는 `corpCode`는 HTTP 200과 인라인 안내이며 `notFound()`·5xx·`ResultDialog`가 없다(ADR-096 패턴). `isCorpCode` 실패는 쿼리 없이 처리한다.
  - `hyslr`은 저장된 모든 보고를 쌓아 보고된 기초·기말 그대로 보인다. `?year=` 파라미터와 파생 연말 계열은 없다(ADR-122의 `bsis_*` = 전기 말 가정은 P4-M3 전까지 미검증).
  - "최대주주 변동 내역"(`hyslr_chg`)을 포함하고, 내비게이션 라벨은 "지분 현황"이다.
  - 읽기 모델은 DB만 읽는 `REPEATABLE READ READ ONLY` 스냅샷 한 개이며 관리자 진단 열·`raw`·`content_sha256`을 조회하지 않는다. 숫자는 문자열·`bigint`로만 다룬다. 메타데이터(D001) 행은 `own_major_holding`에 있는 `rcept_no`(대체 여부 무관)를 제외해 대체된 원본이 되살아나지 않게 한다. 타임라인은 300건 상한(각 출처 `LIMIT 301`)과 안내, 대체된 보고는 숨기고 건수를 안내한다.
  - 지분율 기준 라벨은 구획마다 따로 달고(`RATE_LABEL_MAJOR`, 5% 구획 `RATE_LABEL_LARGE`, 보유자 표 `RATE_LABEL_HOLDERS`, 변동 내역 `RATE_LABEL_CHANGE`) 일반화한 `RATE_BASIS_NOTE`로 비교·합산하지 않음을 알린다.
- 검토한 대안: 5% 건수를 90일(백필 기간과 맞지만 자주 0) 또는 약 2년 전체(최근 변화 신호가 약함)로 하기, 합계 행이 없을 때 같은 주식 종류의 보유자 행을 합산하기(보고서에 없는 숫자를 만들고 합계 불일치 4/40·ADR-121과 충돌), 잘못된 코드에 `notFound()`(P4-14가 허용하지만 이유를 설명하지 못하는 일반 404), `?year=` 연도 선택기(URL 검증 추가), 변동 내역을 P4-M3로 미루기, 내비게이션 라벨 "지분".
- 선택 이유: 화면이 보고된 값만 보이고 계산값을 만들지 않으며(ADR-121), 합계를 고를 수 없는 이유가 눈에 보인다. 365일은 "최근 변화"를 나타내고 KST 날짜 경계가 테스트로 고정된다. 인라인 안내는 기존 `/compare` 패턴과 같다.
- 영향: 합계 행이 없는 회사(스파이크 8/40)는 그룹 지분율이 `—`다. P4-M3의 골든 평가(P4-24)가 같은 합계 행 규칙을 실제 보고서와 대조한다. 깨진 퍼센트 인코딩 경로의 500은 Next.js 기존 동작이라 이 규칙 밖이다(`/filings`·`/qa`도 동일). 스키마·API 변경은 없다.
- 갱신 (2026-12-17, [ADR-128](DECISIONS.md)): 골든 평가가 합계 행 라벨 `의결권 있는 보통주`(신한지주)를 보여 주어 `isCommonStockKind`가 NFKC·공백 제거 뒤 `의결권있는보통주`도 보통주로 보고, 새 `isPreferredStockKind`가 `우선주`·`우선주식`·`의결권없는우선주`를 우선주로 본다(사용자 결정 9). 다른 라벨은 바꾸지 않았다. 표시되는 `stockKindLabel`은 보고된 문자열 그대로다.
- 대체됨 (2026-12-17, [ADR-128](DECISIONS.md)): ~~`hyslr`은 저장된 모든 보고를 쌓아 ... ADR-122의 `bsis_*` = 전기 말 가정은 P4-M3 전까지 미검증~~ 가정은 골든 평가에서 FAIL이었고 파생 연말 계열은 여전히 만들지 않는다. 대신 `hyslr`을 모든 연도 받으므로 차트가 보고된 모든 연말 값을 쓴다([ADR-125](DECISIONS.md)).

## ADR-125: 지분 추세 차트는 보고된 기말 값만 한 계열로 그리고 x축은 연도에 비례한다 (이슈 #117, P4-M3, P4-17)

- 날짜: 2026-12-17
- 상태: 유효
- 배경: P4-17은 최대주주 그룹 지분율 한 계열의 서버 렌더 SVG를 요구한다. 서로 다른 출처·기준의 지분율은 한 계열로 합치지 않는다(P4-15). 합계 행을 고를 수 없거나 보통주가 아닌 합계가 섞이는 연도가 있고, 저장하지 않은 연도가 있을 수 있다. 파생 연말 계열(`bsis_*` = 전기 말)은 ADR-124가 미뤘다.
- 결정(메인 세션 결정 3, 계획 권장안):
  - 점은 저장된 `ok` `hyslr` 보고의 보고된 기말(`trmend`) 합계 지분율만 쓴다. `bsis`로 만든 점은 없다. 점 하나는 요약 표의 같은 연도 셀과 같은 `pickGroupTotal` 결과에서 만들며, 점 레이블·`<desc>`는 요약 표 셀과 같은 `formatRate` 문자열(`rateText`)이다.
  - 한 계열이다. 보통주 합계가 아닌 합계(예: 우선주만 있는 해)가 섞이면 모든 점이 같은 주식 종류 라벨일 때만 그리고, 아니면 그 연도는 `보통주 합계 행 아님 ({라벨})`이라는 사유와 함께 점 없는 틈이 된다. 합계 행 없음·여러 개·값 없음도 사유가 있는 틈이다. 두 번째 계열은 만들지 않는다.
  - x축은 연도에 비례하며(`innerLeft + roundDiv((Y−minY)·innerW, maxY−minY)`), 한 해뿐이면 가운데다. 선은 값 있는 연속 점 사이만 잇고 틈(보고는 있으나 값 없음)에서 끊긴다. 저장하지 않은 연도는 간격으로 보이며 선이 그 사이를 잇는다(캡션이 "수집하지 않은 사업연도는 점이 없습니다"를 알린다). y 영역은 `[min(0,최소), max(0,최대)]`이고 눈금은 최대 → 최소 → 0 순이다.
  - 계산은 BigInt 고정소수점뿐이다(`Number(`, `parseFloat`, `toFixed`, `Math.*` 없음). 좌표는 0 이상으로 자르므로 `-0`이 나올 수 없다. 서버 컴포넌트이고 `style=` 속성이 없다(CSP).
  - 접근성: `<figure>` 안의 `<svg role="img" aria-labelledby>`, `<title>` "최대주주 그룹 지분율 추세 (%)", `<desc>`는 모든 보고 연도의 값 또는 사유, `<figcaption>`은 정확한 값이 위 표에 있음을 알린다. 차트는 최대주주 요약 표 바로 뒤에 있다. 그릴 점이 없으면 `data-state="no_points"`와 안내 문구만 보인다.
- 검토한 대안: 기초(`bsis`)로 점 추가(5점이 되지만 ADR-124가 미룬 파생 계열이고 골든 평가 결과에 묶인다), 출처가 다른 지분율을 이중 축으로 함께 그리기(P4-15 위반), x축을 보고 순서 간격으로 하기(수집하지 않은 해가 가려짐), 차트 라이브러리(P3 선례처럼 의존성 없음), 틈을 0으로 그리기.
- 선택 이유: 화면이 보고된 값만 보이고 계산값을 만들지 않으며(ADR-121) 요약 표와 차트가 같은 숫자를 쓴다. 연도에 비례한 x는 수집 공백을 숨기지 않는다. P3-M4의 `CompareChart` 규칙과 같다([ADR-109](DECISIONS.md), [ADR-114](DECISIONS.md)).
- 영향: 결정 8로 5개 연도를 모두 받으므로(ADR-128) 저장 공백이 드물어 선이 연도를 건너뛰는 경우는 적다(QA L2). 375px에서 라벨이 약 9.5px로 작고(QA L3) 0%에서 시작하는 y 영역이 값을 위쪽에 모아 두며(QA L4) 둘 다 수용했다. 모든 정확한 값은 표와 `<desc>`에 있다.

## ADR-126: 지분 CSV는 회사 한 곳의 긴 형식 13열이며 데이터가 없으면 404다 (이슈 #117, P4-M3, P4-27)

- 날짜: 2026-12-17
- 상태: 유효
- 배경: P4-27(D9-B)은 DB만 읽는 CSV를 요구한다. 지분 화면은 단위가 다른 네 구획(최대주주 현황·변동, 5% 보고, 주식 수)이라 한 표로 합치면 단위가 섞인다. 기존 `/api/compare/export`(ADR-108)의 BOM·CRLF·수식 방어 규칙이 이미 있다.
- 결정(메인 세션 결정 4, 계획 권장안):
  - `GET /api/ownership/export?corpCode={8자리}`는 공개 GET 라우트다. 사슬은 `runRoute` → `assertSameOrigin` → `isCorpCode` → `getOwnershipDetail`(`REPEATABLE READ READ ONLY` 스냅숏 한 개) → `buildOwnershipDetailView(dto, {isAdmin:false})` → `ownershipCsvRecords` → `buildOwnershipCsv`다. 쓰기·작업·원장 행·외부 호출이 없고 방문자와 관리자의 본문이 같다.
  - 형식은 긴 형식이며 한 줄에 값 하나다. 머리글 13열: `구획,사업연도,결산 기준일,보고·변동일,이름·구분,관계,주식 종류,보고 구분,항목,값,단위,비고,출처`. 구획 순서는 `최대주주 현황` → `최대주주 변동` → `5% 대량보유` → `주식 수`이며 각 구획은 화면과 같은 순서·같은 300건 상한(5% 구획)을 쓴다. 상한을 넘어 잘리면 5% 구획 끝에 `비고`만 채운 안내 한 줄("가장 최근 300건만 표시합니다")을 붙인다(코드 리뷰 LOW 1). 안내 줄만으로 빈 내보내기가 비어 있지 않게 되지는 않는다.
  - 값은 저장된 정확한 문자열(`bigint::text`/`numeric::text`)을 숫자 셀로 쓰고 `Number()` 변환이 없다. `NULL`·빈 값은 빈 값과 빈 단위이며 0이 아니다. 형식이 틀린 값은 텍스트로 낮춰 이스케이프한다. 화면의 `formatShares`·`formatRate` 등을 값 열에 적용하면 화면 셀 문구와 같아야 한다.
  - UTF-8 BOM, CRLF(마지막 줄 포함), RFC 4180 따옴표, 수식 방어는 ADR-108의 `csvLine`·`escapeCsvText`를 그대로 재사용한다(`= + - @`, 탭, CR로 시작하는 텍스트 셀 앞에 `'`). 출처 열은 항상 DART 뷰어 절대 URL(`/filings/…`가 아님)이고 `corp_code`·`rcept_no` 열은 없다. 파일 이름은 `ownership-{corpCode}-{YYYYMMDD}.csv`(기준일은 KST 날짜, ASCII)다.
  - 응답: `200 text/csv; charset=utf-8` + `Content-Disposition: attachment` + `Cache-Control: no-store` + `X-Content-Type-Options: nosniff`. 잘못된 `corpCode`는 400 `invalid_input`, 알 수 없는 회사·화면이 `ok`가 아닌 회사·내보낼 행이 0인 경우는 404 `not_found`, 다른 사이트 요청은 403이다.
  - 상세 화면의 "CSV 내려받기" 링크는 `ownershipCsvRecords(...).length > 0`일 때만 보여 라우트가 200일 때만 링크가 있다(죽은 링크 없음, 프런트 수정 1회차).
- 검토한 대안: 구획별 CSV 여러 개(매개변수·라우트가 늘어남), 구획을 가로로 합친 넓은 표(단위가 섞임), 데이터가 없을 때 머리글만 있는 200(링크 없이도 빈 파일을 내려받음), ADR-108의 수식 방어를 전각·공백·LF로 확장(보류), 관리자 전용 CSV.
- 선택 이유: 기존 CSV 규칙과 코드를 그대로 재사용해 수식 주입 방어를 새로 만들지 않는다. 긴 형식은 단위가 다른 구획을 한 파일에 정확히 담는다.
- 영향: 보안 리뷰는 이 라우트의 수식 방어 규칙을 승인했다. 보고된 `-` 한 글자 비고는 `'-`로 나온다(QA L1, 수용: 안전한 쪽). 공개 CSV의 호출 제한은 프록시·WAF에 맡긴다(ADR-100·108). 방문자가 CSV를 내려받아도 `jobs`·`api_call_ledger`·`llm_call` 행이 늘지 않는다.

## ADR-127: 공시 상세·알림 행의 지분 화면 링크 범위는 상세 화면의 `ok` 조건과 같다 (이슈 #117, P4-M3, P4-28)

- 날짜: 2026-12-17
- 상태: 유효
- 배경: P4-28(D6-A)은 링크만 더하고 알림 분류·전송·읽음은 바꾸지 않는다. 링크가 "지분 화면이 있는 관심 회사"에만 보여야 하며 죽은 링크가 없어야 한다.
- 결정(사용자 승인, 메인 세션 결정 5):
  - 링크 대상은 활성 관심 회사와 데이터가 있는 이전 관심 회사이며, 공시·알림의 종류와 무관하다(`large_holding`이 아니어도 나타난다). 조건은 `/ownership/{corpCode}` 상세 화면이 `ok`로 열리는 조건과 같다: `corp` 행이 있고 (활성 회원이거나, `own_source_state` 행이 있거나, `own_period_report` 11011 행이 있다).
  - 이 조건은 SQL 술어 `ownershipAvailableSql(corpExpr, corpPresentExpr?)` 하나이며 알림 행 쿼리와 공시 상세 행 쿼리의 열로 인라인된다(문장 수 불변, 알림 페이지는 여전히 4문장, `a0` 계획 고정 유지). `corp`와 이미 조인하는 호출자는 `c.corp_code IS NOT NULL`을 넘겨 `corp` EXISTS 탐사를 없앤다(DB 리뷰 LOW 1, `corp_code`가 PK라 결과가 같다).
  - DTO: `AlertDTO.ownershipHref: string | null`, `FilingDetailDTO.ownershipHref: string | null`(최상위, `FeedItemDTO`는 그대로). 값은 `ownershipHref(corpCode)`(`/ownership/{corpCode}`, 8자리가 아니면 `null`)다.
  - 알림 행은 "지분 현황" 링크(`alert-ownership-link`), 공시 상세는 "회사" 행 다음의 "지분 현황 / 지분 현황 보기" 행(`filing-ownership-link`)이다. 둘 다 평범한 `next/link` 이동이며 `onClick`·읽음 표시·분류·전송 변화가 없다.
  - P4-20 회귀: 5% 공시에 대해 토글 켜짐이면 알림이 오고 꺼짐이면 오지 않으며, 지분 작업(스윕·이벤트 감지·적재)은 `alert`·`notification_delivery` 행을 0건 만든다(`alert-regression.test.ts`).
- 검토한 대안: 활성 관심 회사에만 링크(이전 관심 회사의 남은 데이터로 갈 길이 없어짐), `large_holding` 공시에만 링크(지분 화면은 회사 단위), 링크마다 별도 존재 조회(알림 N+1), 읽음 표시와 함께 이동.
- 선택 이유: 상세 화면의 `ok` 조건과 하나의 술어를 공유해 링크와 화면이 어긋나지 않는다. 쿼리 수가 늘지 않는다.
- 영향: 활성이지만 데이터가 아직 없는 회사에도 링크가 있고 화면이 "데이터 없음" 안내를 보인다(결정 5). 상세 화면이 `ok`가 아닌 회사(이전 관심 회사 + 데이터 없음, 관심 목록 밖)에는 링크가 없다. QA는 알림 행 링크를 눌러도 읽음 상태가 바뀌지 않음을 확인했다. 공시 페이지를 열면 관리자에게 읽음 표시가 되는 것과, 한 번도 관심 회사였던 적 없는 회사 알림 행에 "이전 관심 회사" 배지가 붙는 것은 기존 동작이다(이월).

## ADR-128: 지분 골든 평가 결과와 연도 간격 점검 FAIL — `hyslr` 5개 연도 수집과 주식 종류 라벨 확장 (이슈 #117, P4-M3, P4-24)

- 날짜: 2026-12-17
- 상태: 유효
- 배경: P4-24는 실제 회사 3곳 이상 × 2개 기간에서 저장된 그룹 지분율과 발행 주식 총수를 사업보고서와 대조하도록 요구한다. [ADR-122](DECISIONS.md)는 `hyslr`을 {L, L−2, L−4}로 받는 가정의 검증을 P4-M3로 미뤘다. 사용자가 회사 4곳(삼성전자, LG화학, 신한지주, LG씨엔에스) × FY2025·FY2023, 예상 77회·상한 100회를 승인했다. 방법과 수치는 [연구 기록](research/2026-12-17-p4-m3-own-golden.md).
- 결정:
  - 골든 게이트는 통과로 기록한다: 28/28쌍 PASS, 4개 회사 모두 비교 가능(기준 3곳). 호출 77/100회. 정답은 블라인드 라벨러가 추출 파일만 보고 작성했고 sha256으로 고정했다.
  - 연도 간격 점검(ADR-122)은 FAIL로 기록한다(4개 회사 중 1곳 통과). 원인: (1) 전기 보유자가 다음 보고 기초에서 빠지고 기초 합계가 재작성됨(LG화학, LG씨엔에스), (2) 보고 사이 주식 종류 라벨이 흔들림(신한지주), (3) 삼성전자 FY2023 소스의 보통주/우선주 라벨 교환으로 보임. 같은 보유자·같은 종류의 값이 두 보고에서 다른 경우는 (3) 말고 없었다.
  - **결정 8(사용자): `hyslrSttus`를 연도 L…L−4 모두 받는다.** 계획기 `targetOwnershipItems`만 바꾸고 마이그레이션은 없다. 항목은 회사당 17개(`majorstock`, `d001_list`, 5 × 3)이고 최초 적재는 `16 + P`회다. 정상 상태 주간 공식과 이벤트 감지는 그대로다. 배포 뒤 첫 정기 스윕에서 기존 회사의 `hyslr|L−1`, `hyslr|L−3`이 `initial`이 되어 회사당 2회, 일회성으로 늘어난다(소프트 상한 안, 테스트로 고정). 차트는 보고된 모든 연말 값을 쓴다([ADR-125](DECISIONS.md)). 평가 도구의 적재 예상은 `4 × 16 + D001(2+1+1+1) = 69`로 바뀌었고 상한은 그대로다(이미 77회를 써서 같은 상한으로 재적재는 불가능하다).
  - **결정 9(사용자): 주식 종류 정규화 확장.** NFKC·공백 제거 뒤 `의결권있는보통주`는 보통주, `의결권없는우선주`는 우선주다(제품 `isCommonStockKind`·새 `isPreferredStockKind`와 평가 라이브러리의 `normalizeShareKind`·`stockKindKey`). 다른 라벨은 바꾸지 않았다. [ADR-124](DECISIONS.md) 갱신.
  - 결정 6 해소: 평가가 `의결권 있는 보통주` 합계 행(신한지주)을 보여 주었으므로 결정 6의 조건이 충족됐고 라벨을 확장했다.
  - 결정 7: 깨진 퍼센트 인코딩 경로(`/ownership/%E0%A4%A`)의 500은 Next.js 기존 동작(`/filings`·`/qa`도 동일)이라 전역 처리로 미루고 수용한다. 대체됨 (2026-12-17, [ADR-129](DECISIONS.md)): ~~전역 처리로 미루고 수용~~ 이슈 #120에서 프록시가 400을 돌려주도록 고쳤다. 내보내기 라우트는 같은 입력에 깨끗한 400을 준다.
  - 평가 도구는 로컬 전용이다(`pnpm eval:own`, 단계 7개, CI 아님). 정답·결과·간격 JSON은 `docs/research/data/`에 두고 정답 파일은 수정하지 않는다.
- 검토한 대안: stride 점검을 건너뛰고 ADR-122를 미검증으로 남기기(8회 절약), 점검 규칙을 완화(전기만 있는 소량 보유자를 허용), 격년 수집을 유지하고 한계를 문서화, `bsis`를 전기 말로 쓰는 파생 연말 계열 추가, 개발 DB로 평가(읽기 전용 가드만으로는 쓰기 경로를 만들 수 없음).
- 선택 이유: 격년 수집은 홀수 해에 이탈한 보유자를 잃고 합계가 재작성된 값을 만나는 실제 근거(회사 3곳)가 나왔다. 5개 연도 수집은 회사당 호출이 2회 늘 뿐이고 마이그레이션이 없으며 계획기만 바뀐다. 라벨 확장은 실제 회사의 합계 행을 고를 수 없게 되는 문제를 고치며, 비교 규칙은 사전에 고정했고 변경은 결과에 `note`로 남았다.
- 영향: P4-7·P4-26의 호출 공식은 `16 + P`다. 신한지주 PASS는 결정 9에 의존한다(연구 기록의 한계). 결정 8 이후의 연도별 `hyslr` 적재는 실제 회사로 다시 검증하지 않았다(호출 예산 소진, 단위·통합 테스트로 덮음). 평가 DB는 필요하면 `pnpm eval:own --phase=drop`으로 지운다.

## ADR-129: 로컬 Docker 배포는 개발 DB 볼륨을 재사용하고 마이그레이션은 보호 모드로만 자동 적용한다 (이슈 #120)

- 날짜: 2026-12-17
- 상태: 유효
- 배경: 이슈 #120은 로컬 머신에서 `docker compose up` 한 번으로 DB, 마이그레이션, 웹, 워커를 띄우길 요구한다. 개발 DB 컨테이너(`dart-api-db-1`)와 볼륨 `dart_api_pgdata`에는 이미 수집한 데이터가 있고, 프로젝트 규칙(CLAUDE.md)은 스키마 마이그레이션 전 `pg_dump` 백업과 사용자 승인을 요구한다.
- 결정:
  - **D1(사용자): 배포도 `dart_api_pgdata`를 재사용한다.** `db` 서비스 정의는 바이트 단위로 그대로 두어 `up`이 개발 컨테이너를 재생성하지 않는다. 개발 서버(`pnpm dev`, `pnpm dev:worker`)와 배포 스택은 한 번에 하나만 실행한다(웹 포트 3000과 워커 중복 스케줄링 때문). `docker compose down -v`는 금지한다(볼륨 삭제).
  - **D2(사용자): 보호된 마이그레이션.** `migrate` 서비스가 `node dist/migrate.js --guard`를 실행한다. 빈 DB(기록 테이블이 없거나 행이 0개이고 `public`에 테이블도 없음)는 모두 적용하고, 최신이면 무동작이며, 데이터가 있는 DB에 미적용 마이그레이션이 있으면 거부(종료 코드 3)하고 `pg_dump` 뒤 명시 적용 방법을 안내한다. 웹과 워커는 `migrate` 성공 뒤에만 시작한다. 보호 없이 적용하려면 `docker compose run --rm migrate node dist/migrate.js`(또는 `pnpm db:migrate`)를 쓴다. 자동 백업 서비스는 두지 않는다.
  - **리뷰에서 추가한 보호 규칙**: ① DB가 이미지 저널보다 앞서 있으면(`db-ahead`, 마지막 기록이 저널 최대 `when`보다 큼) 보호 모드에서 종료 코드 3으로 거부하고 이미지를 맞는 커밋으로 다시 빌드하라고 안내한다(보호 없는 실행은 무동작). ② 점검과 적용을 한 세션에서 advisory lock `hashtext('dart-api-migrate')`로 직렬화하고 `lock_timeout` 30초를 둔다. ③ `public`에 테이블이 하나라도 있으면 기록이 없어도 fresh로 보지 않는다. ④ 연결 제한 시간 5초와 최대 10회 재시도(첫 볼륨 초기화 중 `pg_isready`가 먼저 통과하는 경우 대비). ⑤ 마이그레이션은 forward-only이며 되돌림은 덤프 복원이다(README 복원 절차).
  - **D4(권장안): 웹은 `127.0.0.1:${DART_WEB_PORT:-3000}`에만 게시한다.** `APP_BASE_URL`은 `http://127.0.0.1:${DART_WEB_PORT:-3000}`로 compose가 고정해 웹·워커·마이그레이션에 같게 준다. 같은 출처 검사 때문에 `localhost`로 접속하면 로그인이 403이다(README에 정확한 주소로 열라고 문서화).
  - 비밀 값은 이미지에 넣지 않는다(`ARG` 없음, `.env*`는 `.dockerignore`로 제외). 컨테이너는 실행 시 `env_file`(`${DART_ENV_FILE:-.env}`, 필수)을 읽는다. 앱 서비스는 비루트, `no-new-privileges`, `cap_drop: [ALL]`로 실행한다. `node` 기반 이미지는 다이제스트로 고정하고, pgvector `db` 이미지는 개발 컨테이너 재생성을 피하려고 고정하지 않는다(수용).
  - **D5(권장안): 깨진 퍼센트 인코딩 경로는 프록시가 400을 돌려준다.** `src/proxy.ts`가 경로 각 세그먼트를 `decodeURIComponent`로 검사해 `URIError`이면 `400 text/plain; charset=utf-8`(본문 `잘못된 주소입니다.`, `Cache-Control: no-store`, 보안 헤더 동일)을 낸다. 쿼리 문자열은 검사하지 않는다(라우트가 처리). 프로덕션 빌드에서 E2E로 가드가 500보다 먼저 동작함을 확인했다([ADR-128](DECISIONS.md) 결정 7의 "수용"을 대체).
  - 활동성 확인용으로 공개 `GET /api/health`(DB·env 접근 없음)와 워커 하트비트 파일(`WORKER_HEARTBEAT_FILE`, 각 정상 tick 뒤 최선 노력 기록, 컨테이너 헬스체크용)을 추가한다. 크래시 복구는 `restart: unless-stopped`가 맡는다.
- 검토한 대안: 별도 배포 볼륨·프로젝트(마스터·재무·시장 데이터를 처음부터 다시 받아야 해 OpenDART 호출 약 1,000회 이상, DB 컨테이너 2개), 항상 자동 적용(실데이터에서 백업·승인 규칙 우회), 수동 적용만(깨끗한 클론에서 단계가 늘어남), 마이그레이션 직전 자동 `pg_dump` 서비스(서비스·이미지 결합·디스크 증가), 깨진 경로를 앱의 not-found 페이지로 재작성(재작성 동작 미검증), 3000 대신 3300 포트(`pnpm dev`와의 충돌은 피하지만 관례와 다름).
- 선택 이유: 기존 수집 데이터를 보존하고 데이터 원천을 하나로 유지하며, 프로젝트 백업·승인 규칙을 컨테이너에서도 지킨다. 보호 모드는 빈 DB 첫 실행의 편의와 실데이터 보호를 함께 얻는다. 프록시의 평문 400은 Next.js 자체의 `DecodeError` → 400과 일치하고 구현이 단순하다.
- 영향: 배포 구조는 [아키텍처](ARCHITECTURE.md)의 "배포 구조". 새 의존성, 스키마·마이그레이션 변경은 없다. 라우트 파일 28 → 29개([API](API.md)). 이미지 태그는 `DART_IMAGE_TAG`(기본 `local`)로 나눠 스모크 테스트가 개발 이미지를 건드리지 않는다. 병합 후 첫 `up -d --build`는 실제 OpenDART 호출을 시작하므로 D3 승인 범위(첫날 300회)에서만 진행한다([기능 기록](features/2026-12-17-local-docker-deploy.md)). 컨테이너 스모크는 로컬 전용이다([테스트 전략](TESTING.md)).

## ADR-130: "이전 관심 회사" 배지는 구성원 이력이 있고 현재 관심 회사가 아닐 때만 붙인다 (이슈 #120, D6)

- 날짜: 2026-12-17
- 상태: 유효
- 배경: 알림·공시 상세의 `isFormer`가 `is_active !== true`로 계산되어, 구성원 이력이 한 번도 없는 회사(조인 결과 `member_id`가 NULL)에도 "이전 관심 회사" 배지가 붙었다(#117 QA 낮음 L5, P4-M2 이월). 피드 목록은 `mem.is_active IS TRUE` 또는 `mem.member_id IS NOT NULL`로 먼저 거르므로 영향이 없었고, `ownership-view.ts`는 이미 `!isWatched && wasWatched`를 쓴다.
- 결정(권장안 수락): `FEED_ITEM_BASE_COLUMNS`에 `(mem.member_id IS NOT NULL) AS has_member`를 추가하고 `isFormer: r.has_member === true && r.is_active !== true`로 계산한다. 필드 모양과 `contracts.ts` 문서 주석 외 계약은 그대로이며, 알림 행과 공시 상세에서 한 번도 관심 회사였던 적 없는 회사의 배지가 사라진다. 이전에 이 동작을 고정했던 `alert-dto-pin` 통합 테스트(구성원 이력 없는 3번 회사)를 `false`로 바꿨다.
- 검토한 대안: 기존 동작을 수용된 한계로 유지.
- 선택 이유: 라벨 의미("이전에 관심 회사였음")와 지분 화면 규칙을 맞춘다. 피드 결과는 구성 상 변하지 않는다(회귀 테스트로 고정).
- 영향: `qa.ts:284`의 `isFormer`는 예전 규칙을 그대로 쓴다(범위 밖, Q&A는 관심 회사 보고서만 다룸). 맞추려면 구성원 이력 `EXISTS` 열이 추가로 필요하다. [ADR-124](DECISIONS.md)의 라벨 규칙과 일치한다.
