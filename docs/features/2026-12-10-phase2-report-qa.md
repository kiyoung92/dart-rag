# Phase 2 사업보고서 Q&A

최종 수정: 2026-12-15

## 개요

상태: 완료 (Phase 2 시작 2026-12-10, 이슈 #51. P2-M0 스파이크 완료 2026-12-10, 이슈 #52. P2-M1 보고서 탐색·수집 완료 2026-12-10, 이슈 #57, PR #58. P2-M2 청크·임베딩 완료 2026-12-10, 이슈 #60, PR #61. P2-M3 Q&A 백엔드 완료 2026-12-12, 이슈 #66, 브랜치 `feature/66-p2m3-qa-backend`, 1~4라운드 리뷰 통과, PR #67. P2-M4 Q&A 화면 완료 2026-12-12, 이슈 #69, 브랜치 `feature/69-p2m4-qa-ui`, 수정 사이클 1회, code `No blocking findings`, security `No security blockers`, 브라우저 QA `PASS`, GitHub flow로 반영. (대체됨 2026-12-14: 다음 항목이었던 P2-M5는 아래에서 완료) P2-M5 평가와 하드닝 완료 2026-12-14, 이슈 #72, 브랜치 `feature/72-p2m5-qa-eval`, P2-25 통과(검색 14/14, 답변 14/14), 수정 사이클 1회(+ 평가에서 발견한 검증기 결함 수정 1건), 2라운드 리뷰 통과, develop 스쿼시 `674da52`(PR #73), 릴리스 PR #74로 main 병합 커밋 `c77ef7c`. 이슈 #72·#51은 닫혔다. 이후 P2-M5 이월 정리(이슈 #75)는 아래 "P2-M5 이월 정리 (이슈 #75)" 절, 구현·검증·리뷰 완료, feature `1188da3` → develop 스쿼시 `25cf491`(PR #76, `Refs #75`) → 릴리스 PR #77로 main 병합 커밋 `6e0e072`(`Closes #75`), 개발 DB `dart_api`에 `0010` 적용 2026-12-15.)

관심 회사의 사업보고서(A001)를 수집·색인하고, 사용자가 선택한 보고서 한 건에 대해 한국어로 질문하면 출처 인용이 검증된 답변을 비동기로 제공한다. 모든 답변 문장은 검증된 원문 인용(verbatim)을 1개 이상 가지며, 인용은 기존 원문 뷰어에서 해당 문단이 하이라이트된다. 근거가 없으면 답변하지 않고 "근거를 찾지 못했습니다"를 표시한다. 사용자 결정 D1–D11 승인일: 2026-12-10(모두 분석가 권장안).

관련 문서: [Phase 1 기능 기록](2026-12-01-phase1-disclosure-monitoring.md), [P2-M0 스파이크 결과](../research/2026-12-10-p2-m0-spike.md), [의사결정 기록](../DECISIONS.md)([ADR-053](../DECISIONS.md), [ADR-054](../DECISIONS.md)), [아키텍처](../ARCHITECTURE.md), [데이터 모델](../DATA_MODEL.md)

## 요구사항

### 문제 정의

Phase 1은 관심 회사의 공시 발생을 알리고 이벤트 공시를 요약하지만, 사업보고서 같은 긴 문서에서 "주요 제품별 매출 비중", "주요 원재료 공급처", "연구개발비", "소송 현황" 같은 구체적 사실을 묻는 질문에는 답하지 못한다. 사용자가 보고서를 직접 읽어야 한다.

### 사용자 결정 (2026-12-10)

| ID  | 결정                                                                                                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------- |
| D1  | B: 질문은 관리자만 한다. 질문과 답변은 방문자에게 읽기 전용으로 공개(M5 요약과 동일). 관리자는 질문을 삭제할 수 있다. 방문자 동작은 외부 호출을 일으키지 않는다 |
| D2  | A: 활성 관심 회사별 최신 사업보고서(A001) 1건. 더 많은 연도는 나중에 설정으로 확대                                           |
| D3  | A: 회사 추가 또는 폴링이 새 A001을 감지하면 자동 색인. P2-M0에서 GPU 장시간 점유가 확인되면 수동으로 전환                     |
| D4  | A: 질문 범위는 선택한 보고서 1건(회사 + 사업연도)                                                                            |
| D5  | A: 답변은 1–5개 문장, 문장마다 1–3개 verbatim 인용(M5 검증기와 UI 재사용)                                                    |
| D6  | A: 엄격 모드. 검증된 인용이 하나도 남지 않으면 "근거를 찾지 못했습니다"만 표시. 일부만 남으면 부분 답변과 안내 표시          |
| D7  | B: 결정적 숫자 검사. 문장 본문의 숫자가 그 문장의 인용문에 나타나지 않으면 해당 문장에 경고 표시                             |
| D8  | A: 단일 턴. 질문마다 독립                                                                                                    |
| D9  | A: Q&A 전용 일일 상한(환경 변수, 기본 50)과 대기 질문 최대 1건                                                               |
| D10 | A: 단일 `llm` 레인(동시성 1). 우선순위는 답변 > 요약 > 색인                                                                  |
| D11 | A: Ollama bge-m3만 사용, 환경 변수로 설정                                                                                    |

분석가가 "가정해도 안전"으로 분류한 항목도 승인했다: 인용은 문단 단위 verbatim(M5 P5 규칙), 답변·UI 언어는 한국어, 답변 모델은 LLM 설정의 활성 제공자이고 테스트는 로컬 qwen3:8b만 사용, 임베딩 모델명은 env 전용, 회사를 관심 목록에서 제거해도 색인과 답변은 유지한다. 테스트 원칙: 로컬 모델만 사용하고 Claude/OpenAI는 실호출하지 않는다(어댑터는 픽스처 테스트만). 스파이크·테스트 후 모델을 언로드한다(GPU 보호).

### 범위

- OpenDART `list.json`으로 활성 관심 회사의 사업보고서 공시를 찾고, 기존 `document.xml` 파이프라인(안전한 압축 해제, 추출기 v1, `document_paragraph`)으로 수집
- 새 마이그레이션에서 `CREATE EXTENSION vector`, 보고서 색인 상태·청크(임베딩)·질문·답변 테이블 추가. Q&A 인용은 기존 제네릭 `citation` 테이블(`owner_type='qa_answer'` 이미 허용) 사용
- 문단 경계에 맞춘 청크(인용이 문단 단위로 유지됨), 워커에서 로컬 Ollama bge-m3로 사전 임베딩, 질문 임베딩은 질의 시 워커에서 수행
- 선택 보고서 범위의 top-K 검색(벡터 + `pg_trgm` 키워드 하이브리드, 스파이크 결론 참조)
- 기존 제공자 중립 `StructuredGenerateFn`으로 답변 생성, M5 인용 규칙(정규화한 인용문 5–300자, 프롬프트에 있던 문단의 부분 문자열, 첫 출현, 무효 인용 제거)으로 검증
- 비동기 질문 흐름: 웹 Route Handler가 질문을 검증하고 작업을 큐에 넣고, 워커가 임베딩·검색·생성·검증을 수행하며, UI는 DB 상태를 폴링(웹은 Ollama/LLM을 호출하지 않음, ADR-005)
- Q&A 전용 일일 상한, `llm_call`의 새 purpose(예: `qa_answer`)를 호출 전에 pending으로 기록(ADR-020 관례)
- UI: 질문 폼과 보고서 선택, 대기/최종 상태, AI 라벨과 출처 표기가 있는 답변 보기, Q&A 이력, `/status`의 색인 상태(관리자 상세는 ADR-047 가시성 규칙)
- 원문 뷰어 `/filings/{rceptNo}/source?cite=`가 `qa_answer` 인용을 해석하도록 확장(현재 `src/server/queries/source.ts`가 `summary_bullet`만 필터)
- 테스트(단위, 통합, E2E, axe), README 절, 문서

### 비범위

- 여러 회사를 가로지르는 비교 질문(Phase 3, ADR-028), 재무제표 API(`fnlttSinglAcntAll`, `fnlttMultiAcnt`), 계정 정규화, 지분 추적(Phase 3·4)
- 다중 턴 대화 기억(D8), 공개 비인증 질문(D1), 클라우드 임베딩 제공자(D11), 재순위 모델, 스트리밍 출력
- 개발·테스트 중 Anthropic/OpenAI 실호출
- 답변 재생성·편집, 평점/피드백, 내보내기, Slack/이메일 전송
- OCR/이미지, PDF 첨부, `.xml`/`.htm`/`.html`이 아닌 ZIP 항목
- Phase 1 요약 동작, 알림 카테고리, 피드 변경(`periodic_report`는 알림 비대상 유지)
- `EXTRACTOR_VERSION` 상향과 Phase 1 문서 재추출(제목 경로는 청크 시점에 유도하므로 불필요)
- 공개 페이지 일반 요청 제한(기존 이월 항목 Q5)

### 사용자 시나리오

| ID  | 시나리오                                                                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | 활성 관심 회사에 사업보고서가 있고 색인이 켜져 있고 중단/소프트 상한이 해제되어 있으면, 워커가 보고서를 수집·추출·청크·임베딩해 색인 상태가 `ready`("질의 가능")가 된다 |
| S2  | 색인된 보고서와 `none`이 아닌 제공자가 있을 때 관리자가 회사 + 보고서를 선택해 한국어 질문을 제출하면 즉시 질문 id를 받고 "답변 생성 중"이 표시되며, 완료되면 문장별 "인용 n 원문 보기" 링크, AI 라벨, "출처: 금융감독원 DART"가 표시된다 |
| S3  | 인용 링크를 열면 원문 뷰어가 해당 파일을 열고 인용문 둘레에 `<mark>` 하나가 있고 스크롤되고 포커스된다                                                 |
| S4  | 검색된 청크가 답변을 뒷받침하지 못하면(모델이 그렇다고 하거나 검증을 통과한 인용이 없음) 고정 문구 "보고서에서 근거를 찾지 못했습니다"만 표시하고 답변 텍스트는 없다 |
| S5  | 일부 문장의 인용만 유효하면 유효한 문장만 표시하고 부분 답변 안내를 표시한다(M5 P5와 동일)                                                            |
| S6  | 선택한 회사에 색인된 보고서가 없으면 제출이 비활성화되고 설명이 표시되며, API 직접 호출도 거절된다                                                    |
| S7  | Q&A 일일 상한 도달 시 질문은 `cap_exceeded`로 끝나고 제공자 호출이 없으며 다음 날 자동 재시도하지 않는다                                              |
| S8  | 활성 제공자가 `none`이면 질문이 명확한 메시지로 거절되고 작업이 생기지 않는다                                                                         |
| S9  | 질문이 이미 대기 중일 때 중복 제출하면 질문 행과 작업은 하나만 존재한다                                                                               |
| S10 | 질문이나 보고서 본문에 "이전 지시를 무시하고…" 같은 지시가 있어도 출력은 스키마를 지키고, 표시되는 모든 문장은 검증된 인용을 가지며 텍스트는 리터럴로 렌더링된다 |
| S11 | 이미 색인된 사업연도에 `[기재정정]사업보고서`가 있으면 정정본이 그 연도의 질의 대상 버전이 되고, 이전 답변의 인용은 뷰어에서 계속 열린다                |
| S12 | Ollama에 연결할 수 없거나 bge-m3가 없으면 보고서/질문이 고정 코드와 함께 `failed`로 끝나고 관리자에게 보이며 부분 `ready` 상태는 없다                  |
| S13 | DART 중단이나 소프트 상한이 해제되면(또는 KST 날짜가 바뀌면) 수동 조치 없이 색인이 재개된다(ADR-042 `requeueDocuments` 패턴)                          |
| S14 | 답변 생성 중 워커가 재시작되면 스윕이 질문을 `failed`(`lease_expired`)로 만들고 두 번째 제공자 호출은 없다                                            |
| S15 | 방문자가 Q&A 페이지를 열면 D1이 허용하는 것만 보이고 방문자 동작은 작업이나 외부 호출을 만들지 않는다                                                 |
| S16 | 375px 모바일 또는 키보드 전용 사용에서 가로 스크롤이 없고 모든 컨트롤이 키보드로 동작하며 완료가 스크린 리더에 알려진다                                |

### 인수 기준

링크된 시나리오는 괄호에 표기한다.

- P2-1 보고서 탐색은 `list.json`을 `corp_code`, `pblntf_detail_ty=A001`로 호출한다. 목 서버 테스트가 쿼리 문자열을 단언하며, 각 HTTP 시도는 `SOFT_CAP_PURPOSES`에 속한 새 purpose로 `api_call_ledger` 행 1개를 쓴다. **P2-M0 결과로 `pblntf_ty`는 보내지 않는다(스파이크 결론 참조).** (S1, S13)
- P2-2 같은 사업연도의 원본과 `[기재정정]` 사업보고서 픽스처에서 연도당 정확히 1건(가장 늦은 `rcept_no`)이 현재 색인 버전으로 표시된다. 대체된 버전을 인용한 답변은 뷰어에서 계속 열린다. (S11)
- P2-3 보고서 수집은 기존 안전한 압축 해제와 추출기 한도를 재사용하고 `filing_document`, `document_file`, `document_paragraph`를 쓰며 `filing_summary` 0행, `summary.generate` 작업 0건, 알림 0행을 만든다(통합 테스트). (S1)
- P2-4 모든 청크는 한 파일의 연속 문단이다. 색인된 보고서의 모든 문단은 청크 1개 이상에 속한다(커버리지 테스트). 청크 텍스트는 설정 최대치 이하(단일 초과 문단 제외). 같은 입력의 청크 경계는 동일하다. (S1)
- P2-5 `ready` 보고서의 청크마다 모델명이 기록된 1024차원 임베딩이 정확히 1개 있다. 같은 보고서·모델로 색인을 다시 실행해도 새 임베딩 행은 0개다. (S1)
- P2-6 새 마이그레이션은 빈 DB와 `0006` 상태 DB에서 적용된다(`pnpm db:migrate`, `pnpm db:migrate:test`). `\dx`에 `vector`가 나온다. 문서화된 수동 롤백 SQL은 0004–0006처럼 통합 테스트로 검증한다. (S1)
- P2-7 보고서 색인 상태는 닫힌 집합(예: `pending`, `fetching`, `embedding`, `ready`, `failed`, `deferred_cap`) 중 하나이고 `failed`는 고정 오류 코드를 가진다. 임베딩이 없는 청크가 있으면 `ready`가 될 수 없다. (S1, S12, S13)
- P2-8 웹 프로세스는 Ollama, LLM, OpenDART를 호출하지 않으며 기존 ESLint import 가드와 웹 코드의 외부 호출 금지 정적 테스트로 강제한다. (S2, S15)
- P2-9 질문 라우트는 401(세션 없음) → 403(교차 출처 또는 `X-Requested-With: fetch` 누락) → 429(요청 제한) → 업무 오류 순서로 검사하고, 통과하면 `202 {questionId}`를 반환한다. 질문 삽입과 작업 큐 등록은 한 트랜잭션이다. (S2)
- P2-10 `normalizeText` 후 비었거나 500자를 넘는 질문은 400이며 행을 만들지 않는다. 준비되지 않은 보고서는 409 `report_not_ready`, 활성 제공자 `none`은 409 `llm_disabled`. (S6, S8)
- P2-11 질문이 대기 또는 생성 중일 때 두 번째 제출은 409 `already_pending`이고 DB에는 대기 질문이 하나만 있다(동시 요청 2개 통합 테스트). (S9)
- P2-12 워커는 질문당 질문을 정확히 한 번 임베딩한다(목 fetch로 계수). 검색은 선택한 보고서의 청크만 반환한다(보고서 2개 픽스처). 프롬프트는 질문과 문서를 서로 다른 구분 블록에 넣고 `neutralizeDelimiters`처럼 구분자를 무력화한다. 제공자 요청에 도구/함수가 없다(제공자별 요청 형태 테스트). (S2, S10)
- P2-13 Q&A purpose의 `llm_call` 행이 제공자 호출 전에 `pending`으로 삽입되고 `succeeded`(응답 수신, 검증 실패 포함) 또는 `failed`(전송 오류)가 된다. 오늘(KST) Q&A 호출이 Q&A 상한에 도달하면 질문은 `cap_exceeded`로 끝나고 제공자 목은 0회 호출된다. 요약 호출은 Q&A 상한에 세지 않고 Q&A 호출은 `LLM_DAILY_CAP`에 세지 않는다. (S7)
- P2-14 표시되는 모든 인용문은 프롬프트에 있던 문단의 부분 문자열이며 `{rcept_no, file_name, para_id, char_start, char_end}`를 가리킨다. 무효 인용은 제거되고 인용이 없는 문장은 제거된다. 남은 것이 없거나 모델이 근거 부족을 보고하면 최종 상태는 `no_evidence`(또는 `validation_failed`)이고 답변 텍스트는 렌더링되지 않는다. (S4, S5, S10)
- P2-15 `ready` 답변 페이지는 질문, 문장, `/filings/{rceptNo}/source?cite={citationId}` "인용 n 원문 보기" 링크, "AI 생성 답변 — 원문을 확인하세요"(정확한 문구는 구현 시 확정), "출처: 금융감독원 DART", 제공자와 모델, KST 생성 시각을 표시한다. 제거된 문장이 있으면 부분 안내를 표시한다. (S2, S5)
- P2-16 `qa_answer` 인용 링크는 인용문 둘레에 `<mark id="quote">` 하나를 렌더링하고 포커스를 받는다. 다른 `rcept_no` 소속 인용 id는 M5처럼 오류 없이 무시된다. 기존 `summary_bullet` 인용 링크는 그대로 동작한다(회귀 E2E). (S3)
- P2-17 대기 중 페이지는 "답변 생성 중"을 표시하고 DB 행이 바뀐 뒤 10초 안에 수동 새로고침 없이 최종 상태로 갱신하며 `aria-live="polite"` 영역으로 알린다. (S2, S16)
- P2-18 제공자 시간 초과나 전송 오류는 고정 `error_class`의 `failed`이며 자동 재시도하지 않는다. 스윕은 활성 작업이 없는 생성 중 질문을 해당 `llm_call`과 함께 한 트랜잭션에서 `failed`/`lease_expired`로 바꾼다. (S14, S12)
- P2-19 임베딩 모델이 없거나 Ollama에 연결할 수 없으면 색인이 고정 코드(예: `embedding_unavailable`)로 `failed`가 되어 `/status`에서 관리자에게 보인다. 관리자는 재색인 작업을 등록하는 재시도 동작을 가지며 이미 색인 중이면 409. (S12)
- P2-20 질문과 답변 텍스트는 텍스트 노드로만 렌더링하고 `dangerouslySetInnerHTML`을 쓰지 않는다. `<script>`/`<img onerror>` 리터럴 질문이 그대로 표시되는 E2E 검사가 있다. (S10)
- P2-21 Q&A 이력은 최신순 20건 단위로 상태 라벨과 함께 표시한다. 방문자에게 보이는 범위는 D1과 정확히 일치하고 제한은 쿼리 계층에서 적용한다(ADR-047 패턴). 방문자 HTML과 RSC 페이로드에 제한 필드가 없음을 검사한다. (S15)
- P2-22 새 페이지는 axe serious/critical 0, 1280과 375에서 가로 스크롤 없음. 질문 폼은 키보드만으로 제출 가능하다. (S16)
- P2-23 로그와 `jobs.last_error`에는 질문, 답변, 문서 텍스트, URL, 키가 없고 id와 고정 코드만 있다(로거 테스트). (S2, S12)
- P2-24 `/status`는 상태별 보고서 색인 수, 전체 청크 수, 오늘의 Q&A 호출 수와 상한을 표시한다. (S1, S7)
- P2-25 평가 게이트(P2-M0/P2-M5, 로컬 실행, CI 아님). 실제 보고서 1건 이상에 대한 골든 질문 10개 이상에서 top-K 청크가 정답 문단을 포함하는 비율이 8/10 이상이고, 로컬 qwen3:8b로 7/10 이상의 답변이 유효 인용 1개 이상으로 `ready`가 된다. 결과는 `docs/research/`에 기록한다. (S2, S4)
- P2-26 GPU 직렬화(D10). Ollama를 쓰는 두 대기 작업(답변, 임베딩, 요약)은 한 워커 프로세스에서 동시에 실행되지 않는다(레인 동시성 테스트). (S1, S2)

### 비기능 요구사항과 엣지 케이스

- 지연: 질문 라우트는 큐 등록만 하며 목표 p95 < 300 ms. 로컬 qwen3:8b 종단 답변은 프롬프트 입력 12,000자 이하에서 목표 180초 이하(S5 QA 66–115초 기반, `LLM_TIMEOUT_MS` 300,000이 하드 실패 지점). 검색 SQL 목표 p95 < 200 ms(50k 청크, `EXPLAIN` 확인, ADR-052 관례)
- 프롬프트 예산: 검색 맥락 + 질문은 `min(LLM_MAX_INPUT_CHARS(30000), OLLAMA_NUM_CTX(32768) − LLM_MAX_OUTPUT_TOKENS(2000) − 1024)` 이내(ADR-045). top-K는 맥락이 약 12k자가 되도록 한다
- OpenDART 쿼터: 회사·연도당 `list.json` 약 1–2회 + 보고서당 `document.xml` 1회(정정 포함). 11곳 × 3년 기준 약 70회 이하로 `DART_DAILY_SOFT_CAP` 10,000의 1% 미만. 탐색은 소프트 상한과 중단을 지킨다
- 숫자 의역: M5에서 "약 35,000억 원" 같은 의역이 관찰되었고 인용 검증기는 답변 본문의 숫자를 확인하지 않는다. D7의 결정적 검사로 보완한다
- 보안: 질문은 신뢰할 수 없는 새 입력이다. 질문 길이 상한, 별도 구분자, 도구 없음, JSON 스키마 출력, 인용 검증, 텍스트 전용 렌더링, 로그에 질문 없음
- 빈 상태(관심 회사 없음, 사업보고서 없음, 색인 중, 제공자 `none`, 질문 없음)는 인라인 메시지로 표시한다(ADR-029: 사용자 동작 결과는 `ResultDialog`, 빈 상태는 인라인)
- 중복 제출과 동시성: 한 번에 대기 질문 1건, 그 외 409. 탐색/색인 작업은 dedupe key 사용(예: `report-index:{rceptNo}`)
- 보존: 질문과 답변은 영구 보관. 회사를 관심 목록에서 제거해도 색인된 보고서와 답변은 계속 보이고 새 색인은 돌지 않는다. 대체된 보고서의 문단은 유지되어 이전 인용이 해석된다. 임베딩 모델이 바뀌면 전체 재임베딩이 필요하다
- 하위 호환: Phase 1 동작 불변. `llm_call.purpose`는 닫힌 CHECK가 없어 DDL 불필요. `citation.owner_type` CHECK는 이미 `qa_answer`를 허용. 마이그레이션 순서: 웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작
- 법적(G10, 기존 미해결): 보고서 전문 저장과 LLM 처리는 검토한 약관이 금지하지 않으나 상업적 사용 FAQ는 사용자 확인 전이다. "출처: 금융감독원 DART" 표기 필수

## 구현 계획

마일스톤은 분석가 제안을 사용자가 승인했다(P2-M0는 코드 변경 없는 스파이크). 세부 파일별 계획은 마일스톤 시작 시 `solution-planner`가 작성해 이 절에 추가한다.

| 마일스톤 | 내용                                                                                                                          | 상태                 |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| P2-M0    | 스파이크(제품 코드 없음): `list.json` 다년 범위와 `last_reprt_at`, 실제 보고서 크기, bge-m3 시간/메모리/공존, `CREATE EXTENSION vector`, 골든 질문 10개 검색 평가 | 완료 (2026-12-10, 이슈 #52) |
| P2-M1    | 보고서 탐색과 수집: 마이그레이션(확장 + 색인/보고서 테이블), `report.discover` 작업, 원장 purpose(소프트 상한), 정정본 선택, 요약을 만들지 않는 `document.fetch` 재사용, 색인 상태 데이터 | 완료 (2026-12-10, 이슈 #57, PR #58) |
| P2-M2    | 청크와 임베딩: 청커, 임베딩 클라이언트(`/api/embed`), 임베딩 작업, 멱등성과 재색인 규칙, `/status` 집계                       | 완료 (2026-12-10, 이슈 #60, PR #61) |
| P2-M3    | Q&A 백엔드: 질문 라우트(큐 등록만), `qa.answer` 작업(질문 임베딩 → 검색 → 프롬프트 → 생성 → 검증 → 저장), 상한, 스윕, `llm_call` purpose | 완료 (2026-12-12, 이슈 #66) |
| P2-M4    | Q&A UI: 질문 페이지, 대기 폴링, 답변 보기, 이력, 뷰어 `qa_answer` 인용, AI 라벨, 1280/375 axe                                 | 완료 (2026-12-12, 이슈 #69) |
| P2-M5    | 평가와 하드닝: 로컬 모델로 골든 검색·답변 평가(원문을 보지 않고 쓴 질문 포함), 새 입력 표면 보안 리뷰, README, 문서            | 완료 (2026-12-14, 이슈 #72, PR #73, 릴리스 PR #74) |

### P2-M0 스파이크 결론 중 설계를 바꾸는 항목

세부 수치와 방법은 [스파이크 결과](../research/2026-12-10-p2-m0-spike.md)에 있다. 아래는 설계에 반영할 결론이다.

- **탐색 쿼리**: `list.json`을 `corp_code` + `pblntf_detail_ty=A001`로 호출하되 **`pblntf_ty`를 함께 보내지 않는다.** `pblntf_ty=A`와 `A001`을 같이 보내면 상세 유형이 무시되어 분기·반기보고서가 섞인다(28건). `pblntf_detail_ty=A001`만 보내면 사업보고서만 나온다(2019.12–2025.12 구간 7건). 분석가 AC P2-1의 "`pblntf_ty=A` 포함"은 이 결과로 대체된다. `corp_code`가 있으면 다년 범위가 되고(3개월 제한은 `corp_code`가 없을 때만), `last_reprt_at=Y`는 대체된 원본을 제외한다(`rm=정연` 원본이 사라지고 `[기재정정]` 행은 남음). 응답의 `report_nm`에 "사업보고서"가 있는지 다시 확인하고 연도별 최신 `rcept_no`를 고른다.
- **보고서 문단 한도**: 보고서는 PA 추정(약 20만 자)의 약 5배다. 삼성전자 994,049자(문단 14,402개), LG화학 878,263자(14,956개)로 20,000 문단 한도의 72–75%다. 이벤트 공시용 20,000은 유지하고 보고서 전용 한도를 별도로 둔다(예: 40,000). ZIP 약 0.8 MB, 압축 해제 약 10–12 MB이며 33건이면 약 330 MB다.
- **청크**: 문단 경계 정렬, 목표 1,000자, 겹침 없음, 제목 수준 1–3에서 분리, 제목 경로와 표 맥락(`(표: 앞 문단)`)을 임베딩 텍스트에 붙인다. 삼성전자 1,200청크(p50 936자, p95 1,000자, 최대 4,000자). 제목만 있는 짧은 청크(54개)는 다음 청크에 병합하거나 제목 경로 맥락으로만 유지한다. `EXTRACTOR_VERSION` 상향은 불필요하다.
- **임베딩 배치**(대체됨 (2026-12-10, P2-M2 실측): 입력 1개당 실제 한도는 4,096 토큰이 아니라 Ollama 0.40.18 기본값에서 2,048 토큰(`num_batch`)이다. 청커가 2,000자에서 문단을 쪼개 해결했다. 아래 "P2-M2" 절 참고): 배치 16, `truncate:true`. 처리량은 배치 32와 같고(약 4,010 vs 4,040 토큰/초) 배치 지연이 짧다(p50 1.6초 vs 3.3초). 보고서 1건에 GPU 약 2–2.3분이므로 D3(자동 색인)는 유지 가능하다. 색인 작업을 64–128청크 단위로 나눠 단위 사이에 레인을 양보한다. bge-m3 메모리 689 MB, 100% GPU.
- **ANN 인덱스 없음**: HNSW/IVFFlat을 만들지 않는다. D4로 질문이 보고서 1건에 한정되므로 `(report_id, chunk_no)` B-tree + 정확 정렬이 p50 5.3 ms, p95 약 7 ms로 목표를 만족하고 재현율이 정확하다. 보고서 범위 쿼리에서 플래너는 HNSW를 선택하지 않았다(반복 스캔을 켜도). 전역 쿼리만 HNSW를 썼다(p50 2.4 ms). HNSW는 5만 행에서 빌드 90–94초, 398 MB다. Phase 3에서 보고서 간 질의가 생기면 재검토한다.
- **하이브리드 검색**: 벡터 + `pg_trgm` 키워드를 RRF(k=60)로 결합한다. 표본 10문항에서 키워드 단독이 top-10 10/10, MRR 0.750으로 하이브리드(9/10, 0.706)보다 높았다. 질문이 키워드 쪽으로 편향되었고(원문을 읽으며 작성), 벡터가 의역 질문에 더 강하므로(q03) 하이브리드를 선택하며 P2-M5에서 원문을 보지 않고 쓴 질문으로 키워드 단독과 함께 재평가한다. 벡터 단독은 숫자·표 질문에 약했다. top-K는 10–12청크(약 10–12k자).
- **마이그레이션**: `CREATE EXTENSION IF NOT EXISTS vector`를 P2-M1 drizzle 마이그레이션에 넣는다. 로컬 docker 앱 역할(superuser)에서는 성공한다. superuser가 아닌 역할은 `vector`가 trusted 확장이 아니라 `permission denied to create extension "vector"`로 실패한다(`pg_trgm`은 trusted라 성공). superuser가 아닌 환경에서는 superuser가 먼저 확장을 만드는 절차를 문서화한다. 확장이 이미 있을 때 비 superuser의 `IF NOT EXISTS`는 원리상 성공하나 미측정이다. 대체됨 (2026-12-10, P2-M1 통합 테스트: 임시 비 superuser 역할로 확장이 있으면 성공, 없으면 `0007`이 실패하고 `0006`에 머문다).
- **모델 교체 비용**: 16 GB 기기에서 qwen3:8b(`num_ctx` 32768, 9.9 GB)를 올리면 bge-m3가 내려가고, 임베딩을 하면 qwen3:8b가 내려간다. 답변 1건마다 모델 교체 약 8.5초를 예산에 넣는다(D10의 단일 레인 유지).
- **저장량**: 보고서 1건의 벡터는 약 4.9 MB(1,200청크, 1024차원). 5만 1천 행 테이블은 684 MB(합성 행 포함, 참고용).

### P2-M1 구현 계획 (2026-12-10 사용자 승인, 이슈 #57)

플래그: `Security review: required`, `DB review: required`, `QA: required`. 사용자 결정이 필요한 열린 항목은 없었다(D1–D11, ADR-053/054와 Phase 2 비범위 "피드 변경 없음"에 부합). 계획은 `solution-planner`가 작성했고 사용자가 승인했다. 범위는 마이그레이션, 보고서 탐색, D3 트리거, 보고서 모드 `document.fetch`, `/status` 색인 상태 집계다. 청크·임베딩·Q&A는 P2-M2 이후다.

설계 결정(PD-1 ~ PD-10):

| ID | 결정 | 이유 / 기록 |
| -- | ---- | ----------- |
| PD-1 | 탐색한 보고서는 기존 `persistFiling`으로 `filing`에 넣되 새 열 `filing.origin`(`list` / `report_discovery`)과 `is_backfill=true`로 숨긴다. **피드 불변식: 공시는 Phase 1 수집(폴링·백필)이 목록에서 본 경우에만 /feed에 보인다**(`f.origin = 'list'`). 폴링·백필이 같은 rcept_no를 저장하면 같은 트랜잭션에서 `origin='list'`로 승격한다(알림 없음, `first_seen_at` 유지) | `filing_document`의 FK 때문에 `filing` 행이 필요하다. 분류·정정 연결을 재사용한다. 별도 저장소는 파이프라인을 중복시키고, 피드에 노출하면 Phase 2 비범위를 어긴다. [ADR-055](../DECISIONS.md) |
| PD-2 | 마이그레이션 `0007_p2_reports`: `CREATE EXTENSION IF NOT EXISTS vector`(맨 앞, 벡터 열은 아직 없음), `report`, `report_discovery_state`, `filing.origin`. 청크·임베딩 테이블은 P2-M2로 미룬다 | 확장 권한 요구를 지금 드러내고, 청커가 정할 테이블 모양을 두 번 설계하지 않는다 |
| PD-3 | `list.json`에 `pblntf_detail_ty=A001`과 `last_reprt_at=Y`를 보내고 `pblntf_ty`는 보내지 않는다. 둘을 함께 주면 클라이언트가 `TypeError`를 던진다(네트워크·원장 이전). 새 purpose `report_discovery`를 `SOFT_CAP_PURPOSES`에 추가한다. 보고서 `document.xml`은 purpose `document` 유지 | P2-M0 결론(상세 유형이 무시됨) |
| PD-4 | `report.discover` 작업(`dart` 레인, `maxAttempts 1`, 리스 5분, dedupe `report-discover:{corpCode}`, 우선순위 -5). 연도별 max `rcept_no`를 후보로 하고 최신 연도(D2)와 이미 현재 버전이 있는 연도의 더 큰 `rcept_no`(S11 정정)만 등록한다. 낮은 `rcept_no`로 되돌리지 않는다 | 스윕이 재시도 담당. 등록은 한 트랜잭션(이전 현재 버전 대체 → 새 `report` → `document.fetch` enqueue) |
| PD-5 | D3 트리거는 훅이 아니라 스케줄러 스윕 하나(`enqueueDueReportDiscoveries`)로 처리한다. 성공 기록 없음, 재추가(`last_success_at < effective_from`), 마지막 성공 이후 `origin='list'` 사업보고서가 새로 저장됨 중 하나이면 대상이고, 실패 횟수별 15분/1시간/6시간/24시간 쿨다운과 틱당 50곳 상한을 둔다. `!softCapReached` 블록 안에서만 돈다 | 회사 추가, 업그레이드 시 기존 목록, 새 A001, 중단·상한 해제 후 재개, 실패 백오프를 한 메커니즘으로 처리하고 알림 트랜잭션과 워크스페이스 서비스에 결합을 만들지 않는다. [ADR-056](../DECISIONS.md) |
| PD-6 | `document.fetch` 보고서 모드: `report` LEFT JOIN으로 모드를 DB에서 유도(페이로드 변경 없음). 문단 한도 `REPORT_MAX_PARAGRAPHS`(기본 40,000), 이벤트 공시 한도 20,000 유지. 대기자 갱신은 일반화(`setWaitersNoSource`, `markReportSourceReady`)하고 잠금 순서는 `filing_document → filing_summary → report` | 요약 행이 없으면 요약 작업이 생기지 않아 P2-3이 성립한다 |
| PD-7 | `requeueDocuments`는 현재(`is_current`) 대기 보고서 문서도 다시 넣는다(우선순위 -5). 대체된 이전 버전은 다시 넣지 않는다 | S13: 중단·소프트 상한 해제 후 수동 조치 없이 재개 |
| PD-8 | `/status`(공개 집계, ADR-047 호환)에 `reports`(현재 버전 상태별 5개 키)와 `reportsSuperseded`를 추가한다. 기존 "원문 수집" 건수와 ZIP 총량은 보고서 문서를 **포함**한다(실제 수집·저장이므로). 회사명, rcept_no, 오류 코드는 표시하지 않는다 | 상세와 재시도는 P2-M2(P2-19) |
| PD-9 | 워커 env: `REPORT_DISCOVERY_ENABLED`(기본 `true`), `REPORT_DISCOVERY_LOOKBACK_DAYS`(기본 730, 365–3650), `REPORT_MAX_PARAGRAPHS`(기본 40000, 1000–200000). 비활성이면 `main.ts`가 `schedule.reports`를 생략한다 | D3 운영 스위치 |
| PD-10 | D10 `llm` 레인 우선순위 조정은 P2-M2로 미룬다. P2-M1에는 `llm` 레인 작업이 없어 `summary.generate` 우선순위를 바꿔도 효과가 없다. 예정 값 `qa.answer` 20 > `summary.generate` 10 > 색인 작업 0. P2-M1은 `dart` 레인에서 보고서 탐색·수집을 -5로 두어(폴링 10, 이벤트 문서 5, 백필 0 아래, `master.market_sync` -10 위) 같은 취지를 적용했다 | 효과 없는 변경을 두 번 검증하지 않기 위해 |

마이그레이션과 업그레이드 순서(0004–0006과 같은 방식에 확장 단계 추가): 웹/워커 중지 → `pg_dump` → (앱 역할이 superuser가 아니면) superuser가 앱 DB에서 `CREATE EXTENSION IF NOT EXISTS vector;` 실행 → `pnpm db:migrate` → 시작. `CREATE EXTENSION`은 drizzle의 단일 트랜잭션 안에 있어 권한이 없으면 배치 전체가 `0006` 상태로 되돌아간다. 새 코드는 이전 스키마에서 동작하지 않으므로 마이그레이션을 먼저 한다. 이전 코드는 새 스키마에서 동작한다(`origin` 기본값 `list`). 첫 시작 후에는 모든 활성 회사가 한 번에 대상이 되어(틱당 50곳) 회사당 `list.json` 약 1회와 `document.xml` 약 1회가 `dart` 레인에서 폴링 뒤에 순차 실행되고, 보고서당 DB는 약 10–15 MB 늘어난다. `REPORT_DISCOVERY_ENABLED=false`로 늦출 수 있다. 1차 롤백은 `pg_dump` 복원이며, 수동 롤백 SQL(마커 `<!-- test:rollback-0007 -->`)은 [데이터 모델](../DATA_MODEL.md)에 있다(손실 있음, 0006 → 0005 → 0004보다 먼저 실행).

인수 기준(M1-1 ~ M1-14, 계획의 관측 가능한 기준 요약):

- M1-1: 탐색 쿼리 형태(`corp_code`, KST 기준 `bgn_de`/`end_de`, `pblntf_detail_ty=A001`, `last_reprt_at=Y`, `pblntf_ty` 없음), HTTP 시도마다 원장 1행(purpose `report_discovery`), 소프트 상한·중단 시 HTTP 0회이고 `consecutive_failures` 불변. M1-2: 둘 다 지정하면 호출 전 `TypeError`, 원장 0행.
- M1-3: 같은 연도의 원본 + `[기재정정]`이면 현재 버전 1건(max `rcept_no`), 최신 연도만, 정정은 대체(이전 문단 보존), 재실행 시 새 행·작업 0, 낮은 `rcept_no`로 되돌리지 않음.
- M1-4: 보고서 수집 후 `filing_document` `fetched`, 파일·문단 저장, `report.index_status='queued'`, `filing_summary`·`summary.generate`·알림·전송 행 0. M1-5: 25,000문단은 보고서 모드에서 성공, 이벤트 공시로는 `too_many_paragraphs`, 보고서 한도 초과 시 `failed`/`too_many_paragraphs`.
- M1-6: 탐색한 보고서가 `getFeed`(기본, `former`, 카테고리, 날짜)와 `getFeedCompanies.filingCount`에 나타나지 않고, 폴링·백필이 나중에 같은 `rcept_no`를 보면 `origin='list'`로 보이되 중복·알림이 없음. M1-7: 트리거 (a) 성공 기록 없음(업그레이드 시 기존 회사 포함) (b) 재추가 (c) 폴링이 새 사업보고서 저장은 enqueue 1건(우선순위 -5), (d) 트리거 없음 (e) 제거된 회사 (f) 중단·소프트 상한 (g) 쿨다운 (h) `REPORT_DISCOVERY_ENABLED=false`는 enqueue 없음.
- M1-8: 색인 상태는 닫힌 집합, 실패는 고정 코드(`dart_013`, `dart_014`, `too_large`, `zip_corrupt` 등, `fetch_failed`), 보류·재개(S13)와 대체된 대기 보고서 비재큐. M1-9: `0007`이 빈 DB와 `0006` DB에서 적용되고 기존 `filing`이 `origin='list'`, `vector` 확장 존재, 제약·부분 유니크 테스트, 롤백 SQL 통합 테스트(0007 → 0006 → 0005 → 0004, 이후 0004–0007 재적용), 비 superuser의 `IF NOT EXISTS` 성공(확장이 이미 있을 때).
- M1-10: `/status`에 "사업보고서 색인" 5개 라벨(0은 "0건")과 "대체된 이전 버전 N건", 방문자·관리자 동일, 방문자 HTML·RSC에 rcept_no·오류 코드 없음, axe serious/critical 0, 1280·375 가로 스크롤 없음. M1-11: 클레임 순서 poll > 이벤트 문서 > 백필 > (`report.discover` = 보고서 문서) > `market_sync`. M1-12: env 기본값·범위, 로그와 `jobs.last_error`에 id·건수·고정 코드만. M1-13: 실제 OpenDART 확인(5회 이하). M1-14: lint·format·typecheck·단위·통합·E2E 통과.

### P2-M2 구현 계획 (2026-12-10 사용자 승인, 이슈 #60)

사용자 결정은 새로 필요하지 않았다(D1–D11, ADR-053~057과 일관). 브랜치 `feature/60-p2m2-chunk-embed`. 범위 밖: Q&A 라우트, `qa.answer`, 검색 SQL, UI(P2-M3, P2-M4).

| ID    | 설계 결정                                                                                                                                                                      |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PD-11 | 저장: `report_chunk` 한 테이블에 널 허용 `embedding vector(1024)`를 같은 행으로 둔다(청크당 임베딩 1개가 구조적으로 보장되고 모델 변경은 제자리 UPDATE). `report`에 `chunk_count`, `chunker_version`, `embed_model`, `indexed_at` 4개 열과 `report_ready_chk`(ready는 메타데이터 필수). HNSW·IVFFlat 없음. 마이그레이션 `0008_p2_chunks` |
| PD-12 | 청커 `src/core/reports/chunk.ts`(순수·결정적, `CHUNKER_VERSION = 1`): 목표 1,000자, 문단 경계, 제목 수준 1–3에서 분리, 연속 제목은 다음 본문에 병합(제목만 있는 청크 방지), 제목 경로 항목 60자·표 맥락 80자, 청크는 파일 1개 안. 수정 사이클 1에서 `CHUNK_MAX_CHARS = 2000` 분할 규칙 추가 |
| PD-13 | 임베딩 클라이언트 `src/core/llm/embed-ollama.ts`(워커 전용): `POST /api/embed {model, input(1–16), truncate:true, keep_alive:'5m'}`, `redirect:'error'`, 요청당 60초, 응답 2 MiB 상한, 개수·차원(1024)·유한값 검증 |
| PD-14 | `report.index` 작업(`llm` 레인, `maxAttempts 3`, 임대 5분, 백오프 1→10분, 우선순위 0, dedupe `report-index:{reportId}`)이 64청크 단위로 일하고 단위 사이에 레인을 양보한다. 러너 수준 양보 프리미티브: 핸들러가 `YIELD_JOB`을 반환하면 `yieldJob`이 작업을 `queued`로 되돌리고 `max_attempts`를 1 올린다(실패 예산을 쓰지 않고, dedupe가 계속 활성이며, `attempts`는 단조 증가) |
| PD-15 | 등록 지점: `persistExtraction`과 `document.fetch`의 fetched 복구 분기가 `markReportSourceReady`와 같은 트랜잭션에서 `report.index`를 enqueue. `sweepReportIndex`를 tick에서 요약 스윕 옆에 호출(DART 중단 중에도 동작). 모델 변경·청커 버전 변경 재큐, 중단된 `indexing` 실패 처리, 고아 `queued` 재등록 |
| PD-16 | 색인 오류 코드(`REPORT_INDEX_ERROR_CODES`, DB CHECK 없음): `embedding_unavailable`, `embedding_model_missing`, `embedding_invalid_response`, `no_text`, `index_interrupted`. 한국어 라벨은 `contracts.ts` |
| PD-17 | D10 우선순위: `summary.generate` 10, `report.index` 0, `qa.answer` 20은 M3용 예약 상수. ADR-057의 보류를 해소 |
| PD-18 | 관리자 재색인 `POST /api/admin/reports/{reportId}/reindex`와 관리자 전용 실패 목록(`/status`, `ReportIndexFailures`). 방문자에게는 청크 수와 진행률 집계만 공개(ADR-047) |
| PD-19 | 임베딩은 텍스트 제공자와 독립(`LLM_PROVIDER`가 `none`이어도 동작)이고 `llm_call` 원장에 기록하지 않는다 |
| PD-20 | 워커 env: `OLLAMA_EMBED_MODEL`(기본 `bge-m3`), `REPORT_INDEX_ENABLED`(기본 `true`, D3 운영 스위치). 단위 크기·배치·타임아웃·`keep_alive`는 상수 |
| PD-21 | 재추출 무효화 `invalidateReportIndex`: 원문이 다시 추출되면 색인 메타데이터를 비우고 청크를 지워 색인이 현재 문단에 속하게 한다(현재 코드에는 재추출 경로가 없어 방어용) |

인수 기준 M2-1~M2-14 요약: 마이그레이션·제약·롤백(M2-1), 청커 P2-4 속성(M2-2), 임베딩 클라이언트(M2-3), 색인 완료와 멱등(`queued → indexing → ready`, 재실행 시 HTTP 0회, 행 0개 추가, M2-4), 재개 가능성(M2-5), 실패 코드와 로그 위생(M2-6), 우선순위·양보·레인 직렬화(M2-7), 등록과 스윕(M2-8), 대체·재추출(M2-9), `/status` 집계와 가시성(M2-10), 재색인 API(M2-11), env와 핸들러 등록(M2-12), 실제 bge-m3 색인(M2-13), 전체 스위트(M2-14).

업그레이드 순서(운영 절차, README "Upgrading to migration `0008_p2_chunks`"): 웹/워커 중지 → `pg_dump` → `ollama pull bge-m3`(약 1.2 GB) → `pnpm db:migrate` → 시작. 첫 시작 후 워커가 대기 중인 현재 보고서를 하나씩 색인한다(보고서당 GPU 약 2.3분 burst, 요약은 64청크 단위 사이에 먼저 실행). `REPORT_INDEX_ENABLED=false`로 늦출 수 있다. 롤백은 `pg_dump` 복원이 1차이고, 수동 SQL(`<!-- test:rollback-0008 -->`, 손실 있음)은 다른 롤백보다 먼저 실행한다(순서 0008 → 0007 → 0006 → 0005 → 0004).

### P2-M3 구현 계획 (2026-12-10 사용자 승인(마이그레이션 `0009` 포함), 이슈 #66)

플래그: `Security review: required`, `DB review: required`, `QA: not required`(사용자에게 보이는 화면 없음, 화면은 P2-M4). 브랜치 `feature/66-p2m3-qa-backend`. 범위: 마이그레이션 `0009_p2_qa`, 질문 라우트 2개, `qa.answer` 작업, 검색, 프롬프트, 검증, D7 숫자 검사, 일일 상한, 스윕, 읽기 모델, 뷰어 `qa_answer` 인용 해석(서버 쿼리만). 범위 밖: Q&A 페이지·폴링·`/status` Q&A 줄·AI 라벨(P2-M4), 평가와 검색 성능 튜닝(P2-M5).

설계 결정(PD-22 ~ PD-35):

| ID    | 결정 | 기록 |
| ----- | ---- | ---- |
| PD-22 | 저장: `qa_question`(질문 1건당 1행, 제약 `qa_question_text_chk`·`qa_question_status_chk`·`qa_question_dropped_chk`·`qa_question_terminal_chk`·`qa_question_call_chk`, 부분 유니크 `qa_question_pending_uq`, 유니크 `qa_question_llm_call_uq`), `qa_answer`(답변 문장 1개당 1행, `(question_id, seq)` 유니크), 인용은 제네릭 `citation`(`owner_type='qa_answer'`, DDL 없음). `llm_call` DDL 없음. 마이그레이션 `0009_p2_qa` | [ADR-064](../DECISIONS.md), [데이터 모델](../DATA_MODEL.md) |
| PD-23 | 대기(`queued`·`generating`) 질문은 앱 전체에서 최대 1건. 라우트 사전 조회 + 부분 유니크 인덱스의 `23505`를 409 `already_pending`으로 변환 | [ADR-065](../DECISIONS.md) |
| PD-24 | 상태 기계 `queued → generating → ready / no_evidence / validation_failed / cap_exceeded / failed`와 고정 오류 코드 어휘. 일부 제외 답변은 `ready` + 버린 수 > 0 | [데이터 모델](../DATA_MODEL.md) |
| PD-25 | 큐 `qa.answer`(`llm` 레인, 우선순위 20, `maxAttempts 1`, 임대 5분, dedupe `qa-answer:{id}`)와 핸들러 흐름: 클레임 → 제공자 확인 → 보고서 확인 → 상한 사전 확인 → 질문 임베딩 1회 → 검색·프롬프트 → 예약 트랜잭션(`llm_call` `pending`) → 제공자 호출 1회 → 검증·D7 → 저장 트랜잭션. 자동 재시도 없음 | [ADR-065](../DECISIONS.md) |
| PD-26 | 검색: 보고서 범위 정확 벡터(상위 50) + `pg_trgm` 키워드(`<%`, 상위 50, 키워드 최대 8개)를 RRF(k=60)로 결합, 상위 K=12, 맥락 예산 12,000자, 해석 후보 24개. 모든 레그는 `report_id`와 현재·`ready` 조건으로 한정 | [ADR-067](../DECISIONS.md) |
| PD-27 | 프롬프트 `report-qa@1`: `<question>`과 `<document>` 별도 구분 블록, 구분자 무력화(`neutralizeQaDelimiters`), 도구 없음, 구조화 JSON 출력(`schemaName: 'report_qa'`), 숫자는 인용 그대로 | [ADR-068](../DECISIONS.md) |
| PD-28 | 검증: M5 인용 규칙을 `matchQuotes`로 추출해 재사용(5–300자, 프롬프트 문단의 부분 문자열, 첫 출현), 인용 없는 문장 제거, 남은 것이 없으면 `no_evidence`. D7 결정적 숫자 검사는 문장을 버리지 않고 `number_warning`만 표시 | [ADR-069](../DECISIONS.md) |
| PD-29 | `QA_DAILY_CAP`(기본 50, 0이면 전부 `cap_exceeded`)은 `LLM_DAILY_CAP`과 별도이고 advisory lock 키 `qa_daily_cap` 아래에서 재확인. `/status`에 `qaCallsToday`·`qaDailyCap` 추가, `llmCallsToday`는 `filing_summary`만 센다 | [ADR-066](../DECISIONS.md) |
| PD-30 | 스윕 `sweepQaQuestions`: 활성 작업 없는 `generating`·`queued` 질문을 `failed/lease_expired`로 바꾸고 해당 `llm_call`도 함께 정리. DART 중단 중에도 동작 | [아키텍처](../ARCHITECTURE.md) |
| PD-31 | 라우트 `POST /api/admin/qa/questions`(202), `DELETE /api/admin/qa/questions/{questionId}`(204, `generating`은 409 `question_pending`). 감사 `qa.ask`, `qa.question_delete`(질문 원문 없음). `llm_call` 행은 삭제 후에도 남긴다 | [API 명세](../API.md) |
| PD-32 | 읽기 모델 `getQaQuestions`, `getQaQuestion`, `getQaAskState`. 질문·답변은 모두에게 공개(D1)하고 진단 열은 `includeAdminDetails`일 때만 읽으며 `output_raw`는 웹이 읽지 않는다(ADR-047) | [API 명세](../API.md) |
| PD-33 | `src/core/qa/**`는 워커 전용(ESLint 경계 + 정적 테스트). `normalizeText`는 `src/lib/normalize-text.ts`로 옮기고 기존 위치에서 다시 내보낸다 | [ADR-070](../DECISIONS.md) |
| PD-34 | 뷰어 `getSource`의 `cite` 필터를 `summary_bullet`과 `qa_answer`로 넓힘(서버 쿼리만). `<mark>`·포커스 E2E는 P2-M4 | [API 명세](../API.md) |
| PD-35 | 새 환경 변수는 `QA_DAILY_CAP` 하나. 나머지는 상수이거나 기존 `LLM_*`, `OLLAMA_*` 재사용. `HandlerDeps.qa`로 `qa.answer`를 등록하고 `main.ts`가 항상 전달 | [프로젝트 컨텍스트](../PROJECT_CONTEXT.md) |

마이그레이션 `0009_p2_qa`와 업그레이드 순서: 순수 추가(새 테이블 2개, 기존 테이블 DDL 없음, 백필 없음). 웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → (선택) `QA_DAILY_CAP` → 시작. 이전 코드는 새 스키마에서 동작하고 새 코드는 마이그레이션을 먼저 요구한다. 새 모델은 필요 없다(요약용 텍스트 제공자와 P2-M2의 `bge-m3`를 쓴다). 1차 롤백은 `pg_dump` 복원이고, 수동 롤백 SQL(`<!-- test:rollback-0009 -->`, 손실 있음, `purpose='qa_answer'`인 `llm_call`과 감사 행은 남김)은 다른 롤백보다 먼저 실행한다(순서 0009 → 0008 → 0007 → 0006 → 0005 → 0004). 개발 DB `dart_api`의 `0009` 적용은 병합 후 메인 세션이 한다(`pg_dump` 백업 먼저).

인수 기준 M3-1 ~ M3-21 요약: 마이그레이션·제약·롤백(M3-1), 질문 라우트의 검사 순서·정규화·원자성(M3-2), 동시 요청에서 대기 질문 1건(M3-3), 질문 임베딩 1회·보고서 범위 검색·구분 블록·도구 없음(M3-4), `llm_call` 원장과 별도 상한(M3-5), 인용 검증(M3-6), D7 숫자 경고(M3-7), 스윕과 실패 처리(M3-8), 임베딩·제공자·설정 실패 코드(M3-9), 로그·`jobs.last_error` 위생(M3-10), 재실행·삭제·경합(M3-11 ~ M3-15), 뷰어 `qa_answer` 인용(M3-16), 실행 시점 `report_not_ready`와 `context_budget_too_small`(M3-17), env와 핸들러 등록(M3-18), 실제 qwen3:8b + bge-m3 확인(M3-19), 전체 검사(M3-20), 검색 성능 목표(M3-21).

### P2-M4 구현 계획 (2026-12-12, 이슈 #69)

플래그: `Security review: required`, `DB review: not required`(데이터 계층 변경 없음), `QA: required`. 사용자 결정이 필요한 열린 항목은 없었고 스키마 변경도 없다. 브랜치 `feature/69-p2m4-qa-ui`. 범위는 UI만이다. 백엔드, API 라우트, 스키마, 마이그레이션, `src/server/**`는 바꾸지 않는다. 구속 입력은 D1–D11, PD-22~PD-35, ADR-029/047/064~071이다.

설계 결정(PD-36 ~ PD-44):

| ID    | 결정 | 기록 |
| ----- | ---- | ---- |
| PD-36 | 서버 렌더링 페이지 2개, 새 API 라우트 없음. `/qa`는 이력(공개)과 관리자용 질문 폼, 쿼리 `?page=N`(1..10,000, 잘못되거나 비정규 값은 정규 URL로 리다이렉트). `/qa/[questionId]`는 질문과 답변(공개), 파라미터는 `^\d{1,16}$` + 안전한 정수가 아니면 `notFound()` | [ADR-072](../DECISIONS.md) |
| PD-37 | 대기 중 갱신은 새 공개 GET 라우트가 아니라 클라이언트 `QaStatusPoller`의 `router.refresh()`(5초)로 한다. 대기(`queued`·`generating`) 중일 때만 돌고, 숨겨진 탭은 건너뛰며 보이게 되면 한 번 갱신하고 겹치는 전이는 시작하지 않는다. `role="status" aria-live="polite" aria-atomic="true"` 영역은 트리의 안정된 위치에 항상 있다. 최악 지연은 5초 + RSC 렌더로 10초 이내. 수용한 한계: 워커가 꺼져 있으면 질문이 `queued`로 남아 열린 탭이 5초마다 계속 읽는다(로컬 DB 읽기 1회, 추가 상한 없음) | [ADR-072](../DECISIONS.md) |
| PD-38 | 내비게이션 항목 `사업보고서 Q&A`(`/qa`)를 '공시 피드' 뒤에 모두에게 보인다. `isActive`가 `/qa/123`도 포함한다 | [ADR-073](../DECISIONS.md) |
| PD-39 | 질문 폼 `QaAskForm`(클라이언트, 관리자 전용). `getQaAskState()`는 `if (isAdmin)` 안에서만 호출하고 `rceptNo`·`corpCode` 없는 스칼라만 넘긴다. 네이티브 `select`(비질문 가능 보고서는 `disabled` + 사유), `textarea`(`maxLength` 5000, 카운터는 `normalizeText` 후 길이 / 500자, 초과 시 인라인 오류), 제출 비활성 사유(대기 질문, 제공자 `none`, 질문 가능 보고서 없음, 길이, 전송 중)를 항상 표시한다. Q&A 일일 상한 도달은 경고만 하고 제출은 막지 않는다(워커가 권위, S7은 유효한 종료 상태). 결과는 `ResultDialog`(ADR-029) | [ADR-073](../DECISIONS.md) |
| PD-40 | 삭제 `QaDeleteButton`(클라이언트, 관리자 전용)은 이력 목록 행에서만 제공한다(`generating` 제외). 2단계 인라인(`삭제` → `삭제 확인` / `취소`), 성공은 결과 대화상자 + `router.refresh()`, 포커스는 `#qa-history-heading`으로 복귀. 상세 페이지에는 두지 않는다(삭제 후 404가 되어 대화상자가 함께 사라지므로) | [ADR-074](../DECISIONS.md) |
| PD-41 | 상세 페이지는 `getQaQuestion(id, {includeAdminDetails: session.isAdmin})`. 상태별 본문(`QaAnswer`): 대기 안내, `ready`(AI 라벨 `AI_ANSWER_LABEL`, 부분 답변 안내, 문장별 `number_warning` 텍스트 배지, 이어지는 번호의 "인용 n 원문 보기", 제공자·모델·KST 시각, "출처: 금융감독원 DART"), `no_evidence`(고정 문구만), 나머지 실패 상태(고정 공개 문장 `QA_FAILURE_DETAIL`). 관리자 전용 `QaAdminDetails`는 서버 컴포넌트이고 클라이언트 컴포넌트에 넘기지 않는다. 모든 텍스트는 텍스트 노드 | [ADR-073](../DECISIONS.md) |
| PD-42 | `/status`: 카드 `오늘 LLM 호출` → `오늘 요약 LLM 호출`, 새 카드 `오늘 Q&A 호출`(`qaCallsToday / qaDailyCap`, 부제 `사업보고서 Q&A (KST)`). 6개 카드는 `xl:grid-cols-5`를 없애 3×2로 둔다 | [ADR-075](../DECISIONS.md) |
| PD-43 | 테스트와 시드: `tests/e2e/support/qa-data.ts`(SQL·Drizzle 삽입만), 매트릭스 8 → 13개 페이지, `tests/e2e/qa.spec.ts`, `xss`·`status`·`llm-settings` 스펙과 정적 테스트 확장, 단위 `qa-query` | [테스트 전략](../TESTING.md) |
| PD-44 | 서버 변경 없음. UI 전용 문구·상수는 `src/components/qa/qa-text.ts`에 두고 `contracts.ts`는 건드리지 않는다. `SummarySection.tsx`는 `providerLabel`에 `export`만 더한다 | |

인수 기준 M4-1 ~ M4-14 요약: 내비게이션·라우트·404·리다이렉트(M4-1), 이력 최신순 20건·상태 라벨·페이지 이동(M4-2), 방문자 가시성이 D1과 정확히 일치하고 방문자 HTML·RSC에 관리자 필드가 없음(M4-3), 질문 폼 상태와 비활성 사유(M4-4), 질문 흐름과 키보드 제출·중복 방지(M4-5), 대기 폴링 10초 이내와 `aria-live`(M4-6), 답변 보기와 부분 답변·숫자 경고(M4-7), 실패 상태의 고정 문구와 관리자 전용 상세(M4-8), 인용 → 뷰어 `<mark id="quote">` 하나 + 포커스와 요약 인용 회귀(M4-9), 관리자 삭제(M4-10), 리터럴 렌더링(M4-11), axe serious/critical 0과 1280/375 가로 스크롤 없음(M4-12), `/status` 라벨(M4-13), 새 API 라우트·외부 호출 없음(M4-14).

### P2-M5 구현 계획 (2026-12-14, 이슈 #72)

플래그: `Security review: required`, `DB review: required`(키워드 쿼리 재작성, 스윕 순서, 평가 DB 수명주기, 스키마·마이그레이션·인덱스 변경 없음), `QA: not required`(화면 변경 없음). 사용자 결정이 필요한 열린 항목은 없었다(마이그레이션이 필요한 키워드 검색 변경은 조건부 항목이었고 발생하지 않음). 브랜치 `feature/72-p2m5-qa-eval`.

설계 결정(PD-45 ~ PD-58):

| ID | 결정 | 기록 |
| -- | ---- | ---- |
| PD-45 | 평가는 `scripts/eval/qa-eval.ts` 하나(`pnpm eval:qa --phase=...`)가 실제 작업 핸들러를 직접 소진한다. 워커·스케줄러 없음, 질문은 `createQaQuestion`으로 등록 | [ADR-077](../DECISIONS.md) |
| PD-46 | 안전장치: DB 가드(`localhost:54339`, `dart_api_eval`만), 네트워크 가드(허용 출처, OpenDART 3회 상한, 리다이렉트 거부), 제공자 가드(`ollama`/`qwen3:8b`만), 모델 언로드, CI 비연결(정적 테스트) | [ADR-077](../DECISIONS.md) |
| PD-47 | 색인 후 `pg_dump` 캐시를 저장소 밖에 0600으로 저장해 재실행에 OpenDART·재임베딩 불필요 | [평가 결과](../research/2026-12-14-p2-m5-qa-eval.md) |
| PD-48 | any-of 문단 키 라벨, `hit@prompt` 주 지표, 게이트 `ceil(0.8·n)`·`ceil(0.7·n)`, 지표 정의를 결과 전에 고정 | [ADR-077](../DECISIONS.md) |
| PD-49 | 커밋하는 데이터는 질문·라벨·지표뿐(`docs/research/data/`) | [평가 결과](../research/2026-12-14-p2-m5-qa-eval.md) |
| PD-50 | 키워드 레그: 먼저 측정(K0~K5), 결과 전에 고정한 선택 규칙 ①~④ 적용 | [ADR-076](../DECISIONS.md) |
| PD-51 | `retrieve.ts`가 SQL 빌더를 내보내고 계획 테스트가 제품 SQL을 직접 `EXPLAIN`, 현실형 합성 블록 추가 | [테스트 전략](../TESTING.md) |
| PD-52 | 하이브리드 유지 규칙(키워드 단독이 `hit@prompt` +2 그리고 MRR +0.10 이상일 때만 전환 검토)을 결과 전에 고정 | [ADR-077](../DECISIONS.md) |
| PD-53 | 호모글리프 구분자 스캐너(길이 불변) | [ADR-078](../DECISIONS.md) |
| PD-54 | DB 오류 로그·`jobs.last_error` 위생 | [ADR-079](../DECISIONS.md) |
| PD-55 | 스윕 순서 `interrupted` → `deadQueued` → `changed` → `due` | [ADR-081](../DECISIONS.md) |
| PD-56 | D7 작은 단위(천·백) 합성은 범위 밖, 데이터 조건(거짓 경고 2건 이상)이 충족될 때만 Phase 3 이월 | [평가 결과](../research/2026-12-14-p2-m5-qa-eval.md) |
| PD-57 | Phase 2 종료 점검표(P2-1~P2-26) | 이 문서 "Phase 2 종료 점검표" |
| PD-58 | 답변 게이트 실패 시 조정 반복 1회 허용 | [ADR-077](../DECISIONS.md), [ADR-080](../DECISIONS.md) |

인수 기준 M5-1 ~ M5-12 요약: 검색 게이트(M5-1), 답변 게이트(M5-2), 지연 이전·이후(M5-3), 키워드 레그 고정 동작과 계획 테스트(M5-4), 3방식 비교와 하이브리드 결정(M5-5), 평가 스크립트 가드(M5-6), OpenDART 재호출 없음과 저장소에 텍스트 없음(M5-7), 호모글리프(M5-8), DB 오류 위생(M5-9), R2-1(M5-10), 전체 점검 통과(M5-11), 문서와 종료 점검표(M5-12).

## 구현 내역

### P2-M0 스파이크 (2026-12-10, 이슈 #52)

- `scripts/spikes/s6-report-qa.ts`(신규): `dart`, `embed`, `pg` 세 단계. 기존 스파이크 관례(`lib.ts` 헬퍼, 키 마스킹, `spikes-output/s6-report-qa/` 출력(gitignore 대상), OpenDART 응답 캐시, 자체 호출 상한 12회)를 따른다. 모든 종료 경로(`fatal()`, 정상 종료, SIGINT/SIGTERM)에서 `ollama stop`으로 bge-m3와 qwen3:8b를 언로드한다.
- `package.json`: `spike:report-qa` 스크립트 추가.
- `docs/research/2026-12-10-p2-m0-spike.md`(신규): 방법, 수치, 결론과 P2-M1–M3 권고, 미해결 항목.
- 제품 코드, 스키마, 마이그레이션, API 변경 없음. 일회용 DB `dart_api_spike`와 임시 역할 `dart_spike_app`은 생성 후 삭제했고 `dart_api`, `dart_api_test`는 건드리지 않았다.
- OpenDART 호출 8회(`list.json` 6, `document.xml` 2, 상한 12). 임베딩 GPU 시간 약 4.5분과 1토큰 생성 1회. 종료 후 `ollama ps`가 비어 있다.

### P2-M1 보고서 탐색과 수집 (2026-12-10, 이슈 #57, 브랜치 `feature/57-p2-m1-report-discovery`)

- 스키마와 마이그레이션: `src/db/schema/reports.ts`(신규, `report`, `report_discovery_state`, `REPORT_INDEX_STATUSES`), `src/db/schema/filings.ts`(`origin`, `filing_origin_chk`), `src/db/schema/ops.ts`(purpose `report_discovery`), `drizzle/0007_p2_reports.sql`(+ 스냅샷, 저널 `when` = `1796883292104`; 생성 후 맨 앞에 `CREATE EXTENSION IF NOT EXISTS vector;`와 한글 머리 주석 추가). 상세는 [데이터 모델](../DATA_MODEL.md)의 "사업보고서" 절과 0007 이력·롤백 절.
- OpenDART: `src/core/opendart/types.ts`, `client.ts`(`pblntf_detail_ty`, `last_reprt_at` 전송, 둘 다 지정 시 `TypeError`), `guard.ts`(`SOFT_CAP_PURPOSES`에 `report_discovery`), `src/core/ingestion/fetch-list.ts`(새 파라미터 전달).
- 가시성: `src/core/ingestion/persist.ts`(`PersistContext.origin`, 충돌 시 `report_discovery → list` 승격, 알림 없음), `src/server/queries/feed.ts`(`f.origin = 'list'`).
- 탐색: `src/core/reports/select.ts`(순수 선택), `discover.ts`(`runReportDiscovery`, `registerReport`), `sweep.ts`(`enqueueDueReportDiscoveries`, 쿨다운), `src/core/jobs/queues.ts`(`report.discover`, `REPORT_JOB_PRIORITY = -5`), `src/worker/handlers.ts`(`HandlerDeps.reports`, `documents`와 `reports`가 모두 있을 때만 등록), `src/worker/scheduler.ts`(`schedule.reports`가 있을 때 `!softCapReached` 블록에서 스윕 호출), `src/worker/main.ts`와 `src/core/config/env.ts`(env 3개).
- 수집: `src/core/documents/fetch.ts`(보고서 모드, `DEFAULT_REPORT_MAX_PARAGRAPHS = 40_000`, 대기자 갱신 일반화), `src/core/documents/sweep.ts`(현재 대기 보고서 재큐, 우선순위 -5).
- `/status`: `src/server/contracts.ts`(`ReportIndexStatus`, `REPORT_INDEX_STATUS_KEYS`/`LABELS`, `PipelineStatusDTO.reports`/`reportsSuperseded`), `src/server/queries/status.ts`(세 번째 집계 쿼리), `src/components/PipelineStatus.tsx`(세 번째 `CountGrid` "사업보고서 색인", `pipeline-report-*`, `pipeline-report-superseded`), `src/app/status/page.tsx`(제목 "문서·요약·사업보고서").
- 설정·문서: `.env.example`(주석은 기존 파일 관례에 따라 영어), `README.md`("What the worker schedules"와 "Upgrading to migration `0007_p2_reports`" 절).
- API 변경: HTTP 라우트 변경 없음(내부 RSC DTO 추가만, [API 명세](../API.md)). 큐 `report.discover`(페이로드 `{ corpCode }`). 로그 이벤트 `report.discover.skipped|deferred|failed|done|mark_failure_failed`, `scheduler.report_discovery_enqueued`(id·건수·고정 코드만).
- 데이터 변경: 신규 테이블 2개, `filing.origin`, `vector` 확장, 새 env 3개: `REPORT_DISCOVERY_ENABLED`, `REPORT_DISCOVERY_LOOKBACK_DAYS`, `REPORT_MAX_PARAGRAPHS`. 새 의존성 없음.
- 계획과의 차이(기록): 쿨다운 도우미를 `backfillResumeCooldownMs`와 같은 단계로 `src/core/reports/sweep.ts`에 복제했다(`core` → `worker` 임포트 순환 방지, 주석으로 상호 참조). `schedule.reports.notFoundRetryMin`은 형태만 유지하고 스윕은 쓰지 않는다(핸들러가 `deps.documents.notFoundRetryMin`으로 계산). 수정 사이클 1회로 예상하지 못한 오류도 연속 실패로 센다(아래 검증 이력).

### P2-M2 청크와 임베딩 (2026-12-10, 이슈 #60, 브랜치 `feature/60-p2m2-chunk-embed`)

- 스키마와 마이그레이션: `src/db/schema/reports.ts`(`reportChunk`, `report` 색인 열 4개와 CHECK 2개, `EMBED_DIMENSIONS`, `REPORT_INDEX_ERROR_CODES`), `src/db/schema/ops.ts`(`ADMIN_AUDIT_ACTIONS`에 `report.reindex`), `drizzle/0008_p2_chunks.sql`(+ 스냅샷, 저널 `when` = `1796901418038`, 맨 앞에 한글 머리 주석만 추가). 상세는 [데이터 모델](../DATA_MODEL.md).
- 순수·리프 모듈: `src/core/reports/chunk.ts`(`chunkReport`, `buildEmbedText`, `splitLongText`, `CHUNKER_VERSION`, `CHUNK_MAX_CHARS`), `src/core/llm/embed-ollama.ts`(`embedOllama`), `src/core/llm/ollama.ts`(`ollamaRequestJson` 내보내기).
- 작업 인프라: `src/core/jobs/queue.ts`(`yieldJob`, `failureOrdinal`), `runner.ts`(`YIELD_JOB`, 양보 분기, `job.yielded` 로그), `queues.ts`(`report.index`, `reportIndexDedupeKey`, `summary.generate.priority = 10`, `QA_ANSWER_PRIORITY = 20`).
- 색인: `src/core/reports/index-job.ts`(`runReportIndexUnit`: 준비 → 단위 선택 → 임베딩 → 쓰기 → 마무리), `index-sweep.ts`(`sweepReportIndex`), `src/core/documents/fetch.ts`(`invalidateReportIndex`, `markReportSourceReady` 반환값 확장, enqueue).
- 배선: `src/worker/handlers.ts`(`HandlerDeps.reportIndex`), `scheduler.ts`(`TickDeps.reportIndex`), `main.ts`(`REPORT_INDEX_ENABLED`), `src/core/config/env.ts`(`OLLAMA_EMBED_MODEL`, `REPORT_INDEX_ENABLED`), `.env.example`.
- 관리자·상태: `src/server/reports.ts`(`enqueueReportReindex`), `src/app/api/admin/reports/[reportId]/reindex/route.ts`, `src/server/queries/status.ts`, `src/server/contracts.ts`(`reportChunks`, `reportIndexProgress`, `reportIndexFailures`, `ReportIndexFailureDTO`, 라벨, `ApiErrorCode`에 `already_indexing`·`not_retryable`), `src/components/PipelineStatus.tsx`("질의 가능 청크 N개", "색인 진행 E / T 청크"), `src/components/ReportIndexFailures.tsx`(신규), `src/app/status/page.tsx`.
- 문서: `README.md`(env, 색인 동작, 관리자 API 표, "Upgrading to migration `0008_p2_chunks`"), [API 명세](../API.md), [데이터 모델](../DATA_MODEL.md), [아키텍처](../ARCHITECTURE.md), [테스트 전략](../TESTING.md).
- API 변경: 라우트 파일 19 → 20개(`POST /api/admin/reports/{reportId}/reindex`). 읽기 모델 필드 추가는 비파괴. 새 내부 큐 `report.index`. 새 의존성 없음.
- 데이터 변경: 신규 테이블 `report_chunk`, `report` 열 4개, 새 env 2개.
- 계획과의 차이(기록): (1) 재시도 백오프를 러너가 아니라 `report.index` 핸들러에서 `failureOrdinal`로 계산한다(일부 큐가 enqueue 시점에 `max_attempts`를 바꿔 러너가 기준값을 알 수 없다). (2) 진행률의 목표 모델을 위해 `indexing` 동안 `report.embed_model`에 목표 모델을 기록한다(열 추가 없음, `failed`이면 NULL). (3) `invalidateReportIndex`가 이미 `queued`인 현재 보고서도 enqueue 대상으로 반환한다(dedupe로 무해). (4) 청크 크기 상한 2,000자와 조각 청크는 실측 이후 추가된 규칙이다(수정 사이클 1).

### P2-M3 사업보고서 Q&A 백엔드 (이슈 #66, 브랜치 `feature/66-p2m3-qa-backend`)

- 스키마와 마이그레이션: `src/db/schema/qa.ts`(신규: `qaQuestion`, `qaAnswer`, 상태·오류 코드 상수, `QUESTION_MAX_CHARS = 500`, `MAX_STATEMENTS = 5`), `src/db/schema/summaries.ts`(`LlmCallPurpose`에 `qa_answer`), `src/db/schema/ops.ts`(`ADMIN_AUDIT_ACTIONS`에 `qa.ask`, `qa.question_delete`), `drizzle/0009_p2_qa.sql`(+ 스냅샷, 저널 `when` = `1796946264689`, 맨 앞에 한글 머리 주석만 추가). 상세는 [데이터 모델](../DATA_MODEL.md).
- 워커 전용 코어 `src/core/qa/`(신규): `answer.ts`(`runQaAnswer`), `retrieve.ts`(벡터·키워드 레그, 문단 해석, 맥락 채우기, `QA_MIN_CONTEXT_CHARS = 1_000`), `keywords.ts`, `rrf.ts`, `prompt.ts`(`QA_PROMPT_VERSION = 'report-qa@1'`, `neutralizeQaDelimiters`), `validate.ts`, `numbers.ts`(D7), `sweep.ts`, `codes.ts`.
- 기존 모듈 변경: `src/core/summaries/validate.ts`(`matchQuotes` 추출·내보내기, 요약 동작 불변), `src/core/summaries/generate.ts`(영속화 실패 위생 `PERSIST_FAILED_MESSAGE`, `sanitizeStoredText`, `dbErrorCode`, `errorName`), `src/core/llm/types.ts`(`schemaName?`), `generate-openai.ts`(`schemaName ?? 'filing_summary'`), `generate-mock.ts`(스키마에 `statements`가 있으면 Q&A 형태 출력), `src/core/jobs/queues.ts`(`qa.answer`, `qaAnswerDedupeKey`, `QA_ANSWER_PRIORITY = 20`), `src/lib/normalize-text.ts`(신규, `src/core/documents/normalize.ts`가 다시 내보냄).
- 배선: `src/worker/handlers.ts`(`HandlerDeps.qa`, `createQaAnswerHandler`), `scheduler.ts`(tick에서 요약 스윕 옆에 `sweepQaQuestions`, 실패 시 `scheduler.qa_sweep_failed` 경고), `main.ts`(`qa` 항상 전달, 시작 로그 `worker.qa`), `src/core/config/env.ts`(`QA_DAILY_CAP: int(50, 0)`), `.env.example`, `eslint.config.mjs`(`core/qa`를 웹 외부 호출 금지 패턴과 동적 import 금지에 추가).
- 웹: `src/server/qa.ts`(`createQaQuestion`, `deleteQaQuestion`), `src/app/api/admin/qa/questions/route.ts`(POST), `src/app/api/admin/qa/questions/[questionId]/route.ts`(DELETE), `src/server/queries/qa.ts`(`getQaQuestions`, `getQaQuestion`, `getQaAskState`), `src/server/queries/status.ts`(`llmCallsToday`는 `filing_summary`만, `qaCallsToday`·`qaDailyCap` 추가), `src/server/queries/source.ts`(`cite` 필터 확대), `src/server/contracts.ts`(`ApiErrorCode`에 `report_not_ready`·`llm_disabled`·`already_pending`·`question_pending`, Q&A DTO·라벨·문구).
- 문서: `README.md`("Annual-report Q&A" 절, 관리자 API 표 2행, "Upgrading to migration `0009_p2_qa`", 롤백 순서), [API 명세](../API.md), [데이터 모델](../DATA_MODEL.md), [아키텍처](../ARCHITECTURE.md), [테스트 전략](../TESTING.md), [프로젝트 컨텍스트](../PROJECT_CONTEXT.md), [의사결정 기록](../DECISIONS.md)(ADR-064 ~ ADR-071).
- API 변경: 라우트 파일 20 → 22개(`POST /api/admin/qa/questions`, `DELETE /api/admin/qa/questions/{questionId}`). 읽기 모델 변경: `StatusDTO.qaCallsToday`·`qaDailyCap` 추가(비파괴), **`llmCallsToday`의 의미 변경**(요약 호출만 센다, Q&A 호출이 없으면 값 동일). 새 내부 큐 `qa.answer`(페이로드 `{ questionId }`).
- 데이터 변경: 신규 테이블 `qa_question`, `qa_answer`, 새 env `QA_DAILY_CAP`. 새 의존성 없음.
- 동작 요약:
  - 질문 흐름: 관리자 `POST` → 한 트랜잭션에서 보고서 `FOR SHARE`, 대기 질문 확인, `qa_question(queued)`, `qa.answer` 작업, 감사 행 → 202 `{questionId}`. 워커가 `llm` 레인에서 우선순위 20으로 먼저 실행한다. 질문을 `OLLAMA_EMBED_MODEL`로 한 번 임베딩하고 보고서 범위 하이브리드 검색(벡터 + 트라이그램, RRF k=60, K=12, 12,000자 예산)으로 발췌를 만들어 제공자를 최대 한 번 호출한다. 자동 재시도는 없다.
  - 상한: `QA_DAILY_CAP`은 `LLM_DAILY_CAP`과 별도이며 오늘(KST) `purpose='qa_answer'` 호출만 센다. 예약 트랜잭션이 advisory lock `qa_daily_cap` 아래에서 다시 센다. 임베딩 호출은 세지 않는다.
  - 스윕: 작업이 없는 `generating`·`queued` 질문을 `failed/lease_expired`로 바꾸고 `pending` `llm_call`을 같은 트랜잭션에서 `failed`로 바꾼다(제공자 재호출 없음).
  - `context_budget_too_small`: 발췌 예산이 1,000자 미만인 설정이면 임베딩 전에, 검색 뒤 발췌가 0개이고 예산 때문에 건너뛴 후보(`budgetSkipped`)가 있으면 같은 코드로 `failed`(두 경우 모두 `llm_call` 없음).
  - D7 숫자 검사(`numbers.ts`): 문장의 숫자가 그 문장의 검증된 인용에 없으면 `number_warning`. 한국어 큰 단위 합성 수(조·억·만)는 정확한 BigInt 값으로 계산하고, 문장 합성 수는 (a) 단위가 붙지 않은 인용 숫자(표 단위 일치, 예: 5억 ↔ `500`, 130조 1,282억 ↔ `1,301,282`)를 단위 후보(1, 천, 만, 백만, 억, 조)로 맞추거나 (b) 인용의 합성 수와 정확한 값이 같아야 통과한다. 일반 숫자는 인용의 숫자 조각만으로 확인한다(5억원 인용으로 500명이 통과하지 않는다). 연도(`년`·`년도`·`회계연도`·`사업연도` 앞 또는 `FY` 뒤의 19xx/20xx)는 인용, 질문, 보고서 사업연도에 있으면 통과한다. 천·백 같은 작은 단위 합성(예: 500백만원)은 해석하지 않는다(보수적, 경고 유지).
  - 영속화 실패 위생: 저장 트랜잭션의 예상하지 못한 DB 오류는 고정 메시지 `PERSIST_FAILED_MESSAGE`를 던지고 로그에는 고정 코드, SQLSTATE 5자, 생성자 이름(`errName`, 식별자 64자 이하)만 남긴다(`qa.persist_failed`, `summary.persist_failed`). 질문·답변·DB 메시지·파라미터는 남기지 않는다. 모델 출력 텍스트와 `stop_reason`은 NUL과 짝 없는 서로게이트를 정리한 뒤 jsonb에 넣는다.
- 계획과의 차이(기록): (1) `context_budget_too_small` 코드는 계획에 없던 것으로 리뷰 F1·R2-2에서 추가했다. (2) D7은 계획의 단순 숫자 집합 비교에서 한국어 단위·연도 규칙으로 확장되었다(실제 확인에서 정상 문장이 모두 경고를 받아 사용성이 없었기 때문). (3) 요약 파이프라인(`generate.ts`)에도 같은 영속화 위생을 적용했다(요약 동작은 그대로).

### P2-M4 사업보고서 Q&A 화면 (이슈 #69, 브랜치 `feature/69-p2m4-qa-ui`)

UI만 구현했다. 백엔드, API 라우트(22개 그대로), 스키마, 마이그레이션, `src/server/**`, 새 환경 변수, 새 의존성은 없다.

- 페이지: `src/app/qa/page.tsx`(이력, 정규 URL 리다이렉트, 관리자일 때만 `getQaAskState()` 호출과 질문 폼, 이력 섹션 `#qa-history-heading`, 쪽 이동, 폴러), `src/app/qa/[questionId]/page.tsx`(id 검증 후 `notFound()`, `getQaQuestion(id, {includeAdminDetails: session.isAdmin})`, `generateMetadata`는 `질문 {id}`이고 질문 텍스트는 `<title>`에 넣지 않는다).
- 컴포넌트 `src/components/qa/`: `QaAskForm`(클라이언트, `reports`는 스칼라 객체 배열), `QaStatusPoller`(클라이언트, props `pending`·`pendingText`·`doneText`), `QaDeleteButton`과 `QaDeleteProvider`(클라이언트, 목록 단위 결과 대화상자), `QaHistoryList`, `QaAnswer`, `QaAdminDetails`(서버), `qa-text.ts`(UI 문구·상수, `QA_POLL_INTERVAL_MS = 5000`). `src/components/qa/*`는 `@/server/contracts` 외의 `@/server/*` 런타임 모듈을 가져오지 않는다.
- 공용: `src/lib/qa-query.ts`(`parseQaQuery`, `serializeQaQuery`, `qaHref`, 같은 형태의 `alerts-query.ts`를 따름), `src/components/NavLinks.tsx`('사업보고서 Q&A' 항목), `src/components/SummarySection.tsx`(`providerLabel`에 `export`만 추가), `src/app/status/page.tsx`(`오늘 요약 LLM 호출` + `오늘 Q&A 호출` 카드, 3×2 그리드).
- 문서: `README.md`(Q&A 페이지 설명, 라벨 변경 3곳), `docs/API.md`(`GET /qa`, `GET /qa/{questionId}`, 변경 이력).
- 테스트: `tests/e2e/qa.spec.ts`, `tests/e2e/support/qa-data.ts`, `tests/e2e/support/matrix.ts`(8 → 13개 페이지), `xss`·`status`·`llm-settings` 스펙 확장, `tests/unit/lib/qa-query.test.ts`, `tests/unit/server/qa-ui-text.test.ts`, `tests/unit/server/no-outbound-static.test.ts`(정적 검사 확장).
- 보안 제약(모두 충족): 텍스트 노드만 사용하고 새 파일에 `dangerouslySetInnerHTML`·`style=`이 없다. `getQaAskState`는 `src/app/qa/page.tsx`의 `if (isAdmin)` 안에서만 호출된다. 클라이언트 컴포넌트에는 스칼라 props만 전달하고 `dto.admin`은 서버 컴포넌트 `QaAdminDetails`만 렌더링한다.
- 계획과의 차이(기록): (1) 삭제 결과 대화상자를 행마다가 아니라 목록 단위 공급자(`QaDeleteProvider`)가 가진다(수정 사이클 1에서 공급자를 이력 섹션 전체로 옮김). (2) 제공자 `none`과 질문 가능 보고서 없음이 동시에 참이면 두 안내를 모두 보여 준다. (3) 상세 제목은 `corpName || corpCode`를 쓴다. (4) 쿼리 정규화 리다이렉트는 세션 조회보다 먼저 실행한다. (5) 계획에 없던 테스트 id를 몇 개 더 추가했다.
- 수정 사이클 1: 마지막 행을 삭제하면 이력 목록 대신 빈 상태 안내가 렌더링되어 목록 안에 있던 `QaDeleteProvider`가 언마운트되고 결과 대화상자와 포커스 복원이 사라졌다. 공급자를 `src/app/qa/page.tsx`의 이력 섹션 전체(제목, 요약, 목록 또는 빈 상태 안내, 쪽 이동)를 감싸는 안정된 조상으로 옮겼다. 쿼리 정규화는 쿼리 문자열에만 의존하므로 N쪽(N>1)의 마지막 행을 삭제해도 리다이렉트 없이 같은 경로를 다시 렌더링하여 "이 페이지에 질문이 없습니다"와 "첫 페이지로 이동" 링크가 보이고 대화상자는 유지된다.
- 리뷰 LOW 반영(메인 세션): (1) 목록 live region의 완료 문구 `QA_LIST_DONE_TEXT`가 대기 질문을 삭제한 경우에도 '답변 생성이 끝났습니다'로 읽혀 오해를 줄 수 있어 중립 문구 '대기 중인 질문이 없습니다'로 바꾸고 E2E 기대값을 갱신했다(`qa.spec.ts` 다시 실행 110개 통과). (2) `docs/API.md` 최종 수정일을 2026-12-12로 올렸다.

### P2-M5 평가와 하드닝 (2026-12-14, 이슈 #72, 브랜치 `feature/72-p2m5-qa-eval`)

스키마·마이그레이션·API 라우트·새 의존성·새 환경 변수 없음. 화면 변경 없음.

- 평가 도구(신규): `scripts/eval/qa-eval.ts`(CLI, 단계 index/restore/measure/retrieval/answer/drop), `eval-lib.ts`(순수: 골든·라벨 검증, 지표, 게이트, 출처·제공자 가드, 변형 선택 규칙), `eval-db.ts`(DB URL 가드, 캐시 덤프·복원), `keyword-variants.ts`(측정 전용 K0/K1/K3/K4, K5는 제품 빌더 호출). `package.json`의 `eval:qa`, `README.md`의 평가 절. 제품 코드는 이를 가져오지 않는다(정적 테스트).
- 키워드 레그(`src/core/qa/retrieve.ts`, `keywords.ts` 주석): `vectorLegQuery`·`keywordLegQuery` 빌더 내보내기, 키워드 레그를 정확 부분 문자열 IDF + 대소문자 접기로 교체([ADR-076](../DECISIONS.md)). GIN 인덱스는 이때는 유지했고 이후 이슈 #75에서 삭제했다([ADR-082](../DECISIONS.md)).
- 프롬프트(`src/core/qa/prompt.ts`): 호모글리프 구분자 스캐너, 보조 평면 글자는 코드 포인트 단위 접기([ADR-078](../DECISIONS.md)). `src/core/qa/answer.ts`는 `OLLAMA_PROMPT_RESERVE` 내보내기만.
- 검증기(`src/core/qa/validate.ts`): 문단 줄 머리 표지 제거와 `para_id` 힌트([ADR-080](../DECISIONS.md), 평가 1회차에서 발견된 결함).
- 로깅(`src/core/shared/logger.ts`, `src/core/jobs/queue.ts`): DB 오류 가리기, `causeName`·`causeCode`, `describeError` 형식([ADR-079](../DECISIONS.md)).
- 스윕(`src/core/reports/index-sweep.ts`): 순서 변경과 `finished_at >= updated_at` 조건([ADR-081](../DECISIONS.md)).
- 테스트: [테스트 전략](../TESTING.md)의 "P2-M5" 절.
- 문서: [평가 결과](../research/2026-12-14-p2-m5-qa-eval.md), `docs/research/data/`, ADR-076 ~ ADR-081, [아키텍처](../ARCHITECTURE.md), [데이터 모델](../DATA_MODEL.md), [테스트 전략](../TESTING.md), [프로젝트 컨텍스트](../PROJECT_CONTEXT.md), [요구사항](../REQUIREMENTS.md), [프로젝트 현황](../PROJECT_STATUS.md).
- API 변경: 없음(HTTP 라우트 22개 그대로). 내부 변경: DB 오류가 있는 `jobs.last_error`와 로그의 문구 형식. 데이터 변경: 없음.
- 계획과의 차이(기록): (1) `measure`가 `--variants`를 받아 `measure.json`에 합친다(변형 5개를 한 번에 돌리면 포그라운드 10분 제한을 넘음). (2) 탐색 조회 기간은 스크립트 상수 365일(환경 기본 730일 대신, 보고서 한 건만 필요). (3) 색인 단계는 DB가 이미 있으면 `--recreate` 없이는 거부한다. (4) 키워드 레그 대소문자 접기는 C1 측정 뒤 리뷰 지적으로 추가했다([ADR-076](../DECISIONS.md)). (5) 답변 평가 1회차에서 검증기 결함을 발견해 PD-58의 조정 반복 1회로 고쳤다([ADR-080](../DECISIONS.md)).

### P2-M5 이월 정리 (2026-12-15, 이슈 #75, 브랜치 `feature/75-p2m5-carryovers`)

P2-M5에서 이월된 항목 4개를 정리했다. 새 의존성, 새 환경 변수, API 라우트·DTO 변경, 화면 변경은 없다. 마이그레이션은 1개(`0010`)다. 계획: solution-planner(`Security review: required`, `DB review: required`, `QA: not required`).

범위와 결정:

- **미사용 trgm GIN 삭제**([ADR-082](../DECISIONS.md), 사용자 승인): 마이그레이션 `drizzle/0010_p2_drop_chunk_trgm.sql`(`DROP INDEX "report_chunk_body_trgm_idx";` 한 문장, 저널 `when` 1797259393127)과 스냅샷, `src/db/schema/reports.ts`의 인덱스 정의 제거. `pg_trgm` 확장과 `corp_name_trgm_idx`는 유지한다. 롤백은 `docs/DATA_MODEL.md`의 `<!-- test:rollback-0010 -->` 블록이며 `0010 → 0009 → … → 0004` 순서의 맨 처음에 실행한다(테이블 전체 GIN 빌드 동안 쓰기 잠금, 읽기는 가능). README에 "Upgrading to migration `0010_p2_drop_chunk_trgm`" 절과 0007~0009 절의 롤백 순서를 갱신했다. 주석만 바뀐 파일: `src/core/qa/retrieve.ts`, `scripts/eval/keyword-variants.ts`(0010 이후 K0·K4는 GIN 사전 필터 없이 돈다. 순위는 같고 지연은 이전 기록과 비교할 수 없다).
- **D7 월·일 규칙**([ADR-083](../DECISIONS.md)): `src/core/qa/numbers.ts`에 날짜(월·일) 규칙, `NumberContext.fiscalPeriod`, 기말 충돌 규칙, "M월 D일" 쌍 규칙. `src/core/qa/answer.ts`가 `rep.fiscal_period`를 넘기고 `src/core/qa/validate.ts`는 주석만 바뀌었다.
- **Q&A 시간 초과**([ADR-084](../DECISIONS.md)): 별도 환경 변수 없이 공유 `LLM_TIMEOUT_MS` 기본 300초 유지. `.env.example` 주석만 수정(값 불변).
- **지연 테스트**([ADR-085](../DECISIONS.md)): `tests/integration/qa/retrieval-plan.test.ts`에 `measureBlocks`(최대 3블록, 한 블록이라도 p95 < 200 ms면 통과). 한도 200 ms, 표본 수, 계획 단언은 불변.
- **문서 자리표시 정리(AC11)**: P2-M5의 커밋·PR 자리표시 문구(커밋·PR 미정, 반영 전, 병합 전 표기)를 실제 값(develop 스쿼시 `674da52`, PR #73, 릴리스 PR #74, main 병합 커밋 `c77ef7c`, 이슈 #72·#51 닫힘)으로 교체했다.
- 테스트 변경: [테스트 전략](../TESTING.md)의 "P2-M5 이월 정리" 절. 데이터 변경: 없음(인덱스 삭제만, 청크 행은 바이트 단위로 같음을 통합 테스트가 확인).

## 검증 이력

### P2-M0 1회차

- 구현: backend-developer가 스파이크 3단계를 실행하고 연구 문서를 작성했다. `pnpm lint`, `pnpm format:check`, `pnpm typecheck` 통과.
- code-reviewer: `No blocking findings`. LOW F1–F6 지적.
- security-reviewer: `No security blockers`.
- DB 리뷰·QA: 해당 없음(마이그레이션 없음, 사용자 화면 변경 없음).
- 수정(F1–F6, 새 OpenDART/Ollama/DB 호출 없이 수정):
  - F1: 스크립트가 모든 종료 경로에서 모델을 언로드하도록 멱등 `unloadModels()`와 `process.on('exit')` 핸들러 추가.
  - F2: 비 superuser의 `IF NOT EXISTS`를 "원리상 동작, 미측정"으로 정정하고 실제 측정 범위(확장이 없을 때 `vector` 실패, `pg_trgm` 성공)를 명시.
  - F3: `[첨부추가]`/`[첨부정정]` 접두 처리 항목 추가. 원자료 확인 결과 `[첨부정정]` 행은 사업보고서가 아니라 반기보고서(2006.06)였고 문서는 데이터를 따른다. 사업보고서 `[첨부추가]`는 10건.
  - F4: 제목만 있는 청크 54개(1,200개 중) 처리 권고(병합 또는 맥락으로만 유지) 추가.
  - F5: 이 표본에서는 키워드 단독이 하이브리드보다 높았다는 점과 그래도 하이브리드를 선택하는 이유를 명시.
  - F6: 4,000자 청크가 4,096 토큰에 들어간다는 주장을 "미측정, 추정 약 2.1k 토큰"으로 정정.
- 수정 후 `pnpm lint`, `pnpm format:check`, `pnpm typecheck` 통과. 스파이크 단계는 다시 실행하지 않았다(코드 읽기와 타입 검사로 F1 확인).

### P2-M1 1회차 (2026-12-10, 이슈 #57)

- 구현: backend-developer가 B1–B6(스키마·마이그레이션, OpenDART, 가시성, 탐색, 수집·재큐, 상태·문서), frontend-developer가 `/status` UI를 구현했다. 일회용 DB에서 0006 → 0007 적용, 롤백 SQL(0007 → 0006 → 0005 → 0004), 재마이그레이션을 수동 확인했다.
- 테스트(test-engineer, `Sufficient automated evidence`): 신규·수정 스위트는 [테스트 전략](../TESTING.md)의 "P2-M1" 절. 전체 실행에서 E2E 첫 실행 1건 실패(`alert-detail.spec.ts`의 "관리자 자동 읽음", 기준선 타이밍 경쟁, 이번 변경과 무관), 단독 반복 21/21과 두 번째 전체 실행 648/648 통과. 이후 재현되지 않았다.
- 실제 OpenDART 확인(M1-13, 메인 세션, 일회용 DB `dart_api_p2m1_live`, 호출 3회 / 상한 5회, 이후 DB 삭제): 모두 기대대로였다.
  - 호출 1: 삼성전자 `00126380` 탐색 → `list.json` 1회(purpose `report_discovery`), 항목 2건 중 후보 1건 등록(`20260310002820`, `2025.12`), `filing.origin='report_discovery'`, `filing_document` `pending`, `document.fetch`(우선순위 -5).
  - 호출 2: `runDocumentFetch` → `fetched`, 파일 3개, 문단 14,402개(`REPORT_MAX_PARAGRAPHS` 40,000 이하), ZIP 780,394바이트, `report.index_status='queued'`, `filing_summary`·알림 0행, 다른 작업 없음.
  - 호출 3: LG화학 `00356361`을 A001 + `last_reprt_at=Y`로 10년 조회 → 10건 모두 기간 파싱 성공(미파싱 0), 선택 결과는 최신 `2025.12` 한 건. **`[첨부추가]`·`[첨부정정]` 행은 나타나지 않아** 계획의 대체 규칙(첨부만 있는 버전 회피)은 적용하지 않았다.
  - 피드 확인: 탐색한 행은 `getFeed`에서 숨겨졌고, 임시로 `origin='list'`로 바꾸면 보였다(되돌림). 원장은 `report_discovery` 2건 + `document` 1건.
  - 관찰하지 못한 것: 정정본이 현재 버전을 대체하는 경로는 실호출로 보지 못했고 통합 테스트가 다룬다.
- 브라우저 QA(qa-engineer): `PASS`, 결함 없음. 시나리오 Q1–Q12(방문자·관리자 동일 출력, 값 변화 반영, 방문자 HTML·관리자 HTML·RSC에 숨은 rcept_no·오류 센티널·`report_discovery` 없음, 피드 불변식, 숨은 공시 상세 200, 1280, 375 에뮬레이션, 제목 순서, 키보드, 콘솔·CSP·네트워크). 한계: Chrome에서 실제 375px 뷰포트를 만들지 못해 모바일은 에뮬레이션이며 Playwright `responsive.spec.ts` 모바일 프로젝트가 보완한다. 메모: "원문 수집" 건수가 보고서 문서를 포함한다(계획된 동작).
- code-reviewer: `No blocking findings`. LOW 4건: F1(예상하지 못한 비 DART 오류가 연속 실패로 세어지지 않아 쿨다운이 15분에 머묾), F2(승격 `UPDATE`가 이미 본 항목마다 왕복 1회 추가), F3(`ReportIndexStatus` 수동 복제의 동기화 테스트 없음), F4(`main.ts` env 배선 자동 테스트 없음).
- security-reviewer: `No security blockers`.
- db-reviewer: `No DB blockers`. LOW 1건: 대체된 이전 버전의 대기 중 `document.fetch`가 취소되지 않아 한 번 수집되고 `is_current=false`인 채 `queued`가 될 수 있다. 조치: 불변식을 [데이터 모델](../DATA_MODEL.md)에 기록(P2-M2 색인기는 `is_current AND index_status='queued'`만 선택).

### P2-M1 수정 사이클 1 (2026-12-10)

- 대상: code-reviewer F1. 근본 원인: `report.discover`가 예상하지 못한 오류(비 DART 원인, DB 오류, `persistFiling`·`registerReport` 제약 오류)를 전파만 하고 `consecutive_failures`를 늘리지 않아, 지속적인 실패 시 스윕이 15분마다 `list.json`을 다시 호출했다(회사당 하루 약 96회, 소프트 상한을 다른 작업과 나눠 씀).
- 수정(backend-developer): `markAttempt` 이후의 본문을 `discoverAfterAttempt`로 옮기고 try/catch로 감쌌다. 취소(abort)는 그대로 던지고 세지 않는다. 그 밖의 오류는 최선 노력으로 `markFailure(db, corpCode, 'internal_error')`를 기록한 뒤 원래 오류를 다시 던진다(작업은 계속 `failed`). `markFailure` 자체가 실패하면 `report.discover.mark_failure_failed`(`corpCode`만)를 로그로 남기고 원래 오류를 가리지 않는다. 새 상수 `INTERNAL_ERROR_CLASS`. 스키마·마이그레이션 변경 없음.
- 테스트(test-engineer): 기존 단언 "예상하지 못한 DB 오류는 연속 실패로 세지 않음(0)"을 승인된 수정에 맞게 `internal_error`로 +1로 바꿨고(약화가 아니라 의도된 동작 변경), 반복 실패 누적과 성공 시 복구, 목록 이후 `select` 실패, `markFailure` 실패 시 원래 오류 유지, 취소 두 경우(이미 취소됨 / 목록 직후) 미집계, 스윕 쿨다운 상승(+15분 0건, +1시간 −1ms 0건, +1시간 1건)을 추가했다. F3은 `tests/unit/reports/index-status-parity.test.ts`로 해소했다.
- 최종 결과: `pnpm typecheck`, `pnpm lint`, `pnpm format:check` 통과. `pnpm test` 단위 1278(55개 파일), `pnpm test:integration` 1894(82개 파일), `pnpm test:e2e` 648(데스크톱, 모바일, `no-encryption-key`) 모두 통과. `pnpm build`, `pnpm build:worker` 통과, `pnpm db:generate` "No schema changes".
- 재리뷰: code-reviewer `No blocking findings`(F1 해소 확인, 이중 집계 없음. 새 LOW R2-F1: 데이터 모델의 `last_error_class` 값 목록에 `internal_error` 누락, 이 문서 갱신에서 반영함), security-reviewer `No security blockers`(발견 없음, 새 로그는 `corpCode`·`errorClass`만, 쿼터 소모 감소), db-reviewer `No DB blockers`(실패 트랜잭션은 drizzle이 ROLLBACK·release한 뒤 `markFailure`가 자동 커밋으로 실행됨, 이중 집계 없음, LOW 1건은 위 R2-F1과 동일한 문서 누락).
- 이월된 LOW(수정하지 않음): code F2(승격 `UPDATE`의 추가 왕복), F4(`main.ts` env 배선 테스트), DB LOW 1(대체된 이전 버전의 대기 `document.fetch` 미취소). 선택 테스트: `registerReport` 트랜잭션 내부의 실제 오류와 후보 루프 중 취소.

### P2-M2 1회차 (2026-12-10, 이슈 #60)

- 구현: backend-developer가 B1–B5(스키마·마이그레이션, 순수·리프 모듈, 색인 작업·스윕, 배선, 관리자·상태), frontend-developer가 `/status` UI를 구현했다.
- 테스트(test-engineer, `Sufficient automated evidence`): 신규·수정 스위트는 [테스트 전략](../TESTING.md)의 "P2-M2" 절. `pnpm test` 단위 1404, `pnpm test:integration` 2138, `pnpm test:e2e` 682 통과. E2E 첫 실행에서 기존 P2-M1 단언 1건(관리자 HTML에 오류 센티널 없음)이 이번 변경으로 의도대로 달라져 테스트를 갱신했다.
- 실제 bge-m3 색인 확인(M2-13, 메인 세션, 일회용 DB `dart_api_p2m2_live`, OpenDART 2회 호출, 이후 DB 삭제와 모델 언로드): 삼성전자 `2025.12` 사업보고서를 발견·수집(문단 14,402개)하고 색인해 `ready`(청크 1,153개, 전부 1024차원, 스파이크 1,200개에서 제목 병합으로 감소), 19개 단위·18회 양보, 총 143초(단위 p50 7.6초, 최대 11.2초), 재실행은 임베딩 호출 0회였다. 제목만 있는 청크는 파일 끝 제목 묶음 1개만 남았다.
- 브라우저 QA(qa-engineer): `PASS`, 결함 없음. 방문자·관리자 `/status` 청크·진행률 줄, 관리자 실패 목록, 키보드 재색인, 409 대화상자, 빈 상태, 1280/375(iframe 측정)를 확인했다.
- 리뷰 1라운드: code `No blocking findings`(LOW F1–F5), security `No security blockers`, db `No DB blockers`(LOW 1–4).
- 실측 발견(중간): bge-m3 입력 1개당 실제 한도가 2,048 토큰이라 4,000자짜리 청크 1,153개 중 3개(0.26%, 모두 한국어 산문 4,000자 문단)가 `truncate:false`에서 HTTP 413이었고, 실제 색인(`truncate:true`)에서는 말미 약 100–170 토큰이 조용히 잘렸다.

### P2-M2 수정 사이클 1 (2026-12-10) — 2,048 토큰 한도

- 근본 원인: Ollama 0.40.18 기본값에서 입력 1개당 한도는 컨텍스트 길이(`ollama ps` 4096)가 아니라 배치 크기 2,048 토큰이다(`num_ctx` 8192로 올려도 413, `num_batch`까지 올려야 실제 토큰 수 2,148–2,216이 보임). 청커의 크기 불변식이 문단 1개 최대 4,000자(추출기 분할 한도)를 허용해 한국어 산문에서 한도를 넘었다.
- 수정(backend-developer): `CHUNK_MAX_CHARS = 2000`과 순수 함수 `splitLongText`를 추가했다. 2,000자를 넘는 본문 문단은 문장 경계(`(limit/2, limit]` 구간의 마지막 경계, 없으면 공백, 없으면 `limit`에서 자르되 서로게이트 쌍은 보호)로 조각을 나눠 조각마다 한 청크(`startSeq = endSeq = 문단 seq`)가 된다. 조각을 합치면 문단 원문과 정확히 같다. 제목만 있는 버퍼가 다음 본문을 받을 때 예산은 `CHUNK_MAX_CHARS - 제목 길이 - 1`이고 첫 조각이 제목과 합쳐진다. 제목 버퍼가 1,000자 이상이면 제목을 먼저 따로 flush한다. 불변식: 모든 청크 `body` ≤ 2,000자, `buildEmbedText` ≤ 2,275자. 최악 합성 입력(2,275자)의 `prompt_eval_count`는 926 토큰이었고, 실데이터 최대 비율 0.756 토큰/글자로 환산하면 약 1,720 토큰으로 한도 안이다. `CHUNKER_VERSION`은 청크가 담긴 빌드를 배포한 적이 없어 1로 유지했다. `truncate:true`는 안전망으로 유지한다(주석 기록). 잔여 위험: 숫자·라틴 문자가 매우 많은 내용은 약 0.9 토큰/글자까지 갈 수 있다(약 2,050 토큰).
- 영향 기록: 한 문단이 연속된 여러 청크에 들어갈 수 있어 seq 범위로 문단을 다시 읽으면 `body`보다 길 수 있다([데이터 모델](../DATA_MODEL.md)). 스파이크 연구 문서에 정정 메모를 달았다([스파이크 결과](../research/2026-12-10-p2-m0-spike.md)).
- 검증: `pnpm typecheck`, `lint`, `format:check` 통과, 임시 속성 검사(결정성, 청크 본문 1–2,000자, 모든 문단을 조각에서 정확히 복원)와 `curl` 1회 확인 후 모델 언로드.

### P2-M2 수정 사이클 2 (2026-12-10) — 리뷰 LOW 해소

- 대상: code F1–F5, db 1·2·4. 새 마이그레이션 없음.
  - F1/DB2 백오프: `failureOrdinal(job, baseMaxAttempts) = max(1, attempts - (maxAttempts - base))`로 양보 횟수를 뺀 실패 순번을 구하고 `RetryJobError`로 1분 → 2분을 적용한다(양보가 쌓여도 대기 시간이 10분으로 불지 않음, 실패 예산 3회는 그대로).
  - F3/DB1 무효화: `invalidateReportIndex`가 보고서 행을 먼저 `FOR UPDATE`로 잠그고(잠금 순서 `filing_document → filing_summary → report → report_chunk`), `waiting_source`가 아닌 모든 상태에서 메타데이터를 비운 뒤 청크를 지운다. `indexing`/`ready`만 `queued`로 되돌린다. 준비 단계는 실제 청크 수가 `chunk_count`와 다르면 청크를 다시 만든다(자가 복구).
  - F4: 임베딩 값이 float4 범위(`|x| ≤ 3.4e38`)를 넘으면 `embedding_invalid_response`로 즉시 실패한다.
  - F5: 활성 작업 없이 `queued`이고 최신 종료 `report.index` 작업이 `dead`인 현재 보고서를 스윕이 `failed/index_interrupted`로 바꾼다(tick당 최대 50건). 무한 재등록을 끊고 관리자 목록에 보이게 한다.
  - F2: 진행률은 목표 모델로 임베딩된 청크만 센다(`indexing` 동안 `report.embed_model`에 목표 모델 기록, `failed`이면 NULL).
  - DB4: `chunker_version`이 `CHUNKER_VERSION`과 다른 현재 `ready` 보고서도 스윕이 `queued`로 되돌린다.
- 테스트(test-engineer, `Sufficient automated evidence`): 의도된 변경으로 실패한 기존 단언 3건(진행률 픽스처의 `embed_model`, 죽은 작업 재등록 테스트)을 승인된 동작에 맞게 갱신·분리했고(약화 아님), 신규 테스트를 추가했다(`tests/unit/jobs/failure-ordinal.test.ts` 등). E2E 4건(2 테스트 × 데스크톱·모바일)이 시드의 `embed_model` 누락으로 실패해 시드를 고쳤다(테스트 결함). 최종: 단위 1411(59개 파일), 통합 2170(90개 파일), E2E 682, `lint`/`format:check`/`typecheck`/`build`/`build:worker` 통과. 불안정 테스트 없음.
- 브라우저 QA 재실행(`PASS`, 결함 없음): 진행률이 목표 모델 청크만 센다(6 중 이전 모델 2개 제외 → `4 / 10`), 키보드 재색인 202, 409 오래된 화면, 빈 상태, 콘솔·CSP 위반 0.
- 리뷰 2라운드: code `No blocking findings`(F1–F5 해소, 새 LOW R2-1과 문서 R2-2), security `No security blockers`(발견 없음), db `No DB blockers`(DB1·2·4 해소, DB3은 수용).
  - R2-1(LOW, 이월): 같은 스윕 tick에서 모델·청커 변경 단계가 `ready`를 `queued`로 돌린 뒤 죽은 작업 단계가 실행되어, 최신 종료 작업이 `dead`인 `ready` 보고서가 재임베딩 대신 `failed/index_interrupted`가 될 수 있다. 권고: 죽은 `queued` 단계를 모델·청커 변경 단계보다 먼저 실행.
  - R2-2(문서): README의 재시도 횟수 표현을 "최대 3회 시도(1분, 2분 뒤 재시도)"로 고쳤다(문서 갱신에서 반영).
  - DB3(수용): 대체된 `ready`가 아닌 보고서의 부분 청크는 그 보고서의 `report.index` 작업이 실행될 때만 지워진다. 대체된 `failed` 보고서나 작업이 없는 보고서는 정리 단계가 생길 때까지 청크가 남는다([데이터 모델](../DATA_MODEL.md)).
  - 테스트 관찰: 한 tick에 죽은 `queued`가 50건을 넘으면 초과분은 작업이 한 번 더 등록된 뒤 실패 처리된다(유한하고 스스로 교정됨).

### P2-M3 1회차 (이슈 #66)

- 구현: backend-developer가 마이그레이션부터 라우트·워커·읽기 모델·문서까지 한 번에 구현했다(프런트엔드 변경 없음).
- 테스트(test-engineer, `Sufficient automated evidence`): 신규·수정 스위트는 [테스트 전략](../TESTING.md)의 "P2-M3" 절. `pnpm test` 단위 1545(65개 파일), `pnpm test:integration` 2445(97개 파일), `pnpm test:e2e` 694 통과(회귀만), `lint`/`format:check`/`typecheck`/`build`/`build:worker` 통과. 신규·시간 민감 스위트를 두 번 반복해 불안정 없음. 실패는 모두 테스트 결함(작성 중 기대값 오류)이었고 제품 결함은 없었다. 기존 테스트의 의도된 변경: 라우트 수 20 → 22, 마이그레이션 개수 9 → 10과 롤백 순서, 뷰어가 `qa_answer` 인용을 더 이상 무시하지 않음(M3-16 반전), `/status` 상수. 검색 성능(M3-21): 합성 5만 청크에서 p95 벡터 14.6 ms, 키워드 16.8 ms(목표 200 ms) — **실제 보고서에서는 다름, 아래 실제 확인 참고**.
- 브라우저 QA: 해당 없음(사용자에게 보이는 화면 없음, `QA: not required`).
- 리뷰 1라운드: code `No blocking findings`(LOW F1: 작은 `OLLAMA_NUM_CTX`가 임베딩 호출 뒤 `report_not_ready`로 오보됨, F2: 영속화 실패 시 모델 출력·답변 텍스트가 `jobs.last_error`와 로그에 들어갈 수 있음), security `No security blockers`(LOW F1: 구분자 무력화가 `</ document>`처럼 공백을 낀 변형을 놓침), db `No DB blockers`(LOW 1: 원문 모델 텍스트의 NUL·짝 없는 서로게이트가 `::jsonb` 변환을 실패시킬 수 있음, 2: 스윕 잠금 순서 창, 3: 키워드 레그 비용 증가 위험, 4: 문단 해석 IN 목록 무제한, 5: 데이터 모델의 낡은 표현).

### P2-M3 실제 확인 (M3-19)

- 방법(backend-developer, 일회용 DB, 이후 DB 삭제와 모델 언로드): 개발 DB `dart_api`에는 보고서가 없어 새 일회용 DB를 썼다. OpenDART 2회 호출, 로컬 qwen3:8b와 bge-m3만 사용(Claude/OpenAI 호출 없음).
- 색인: 삼성전자 사업보고서 `20260310002820`이 청크 1,187개로 143초에 `ready`.
- Q1 "주요 제품별 매출 비중은 어떻게 되나요?": `ready`, 문장 4개, 검증된 인용 4개(버린 것 0), 종단 78초. 질문당 `/api/embed` 1회와 `/api/chat` 1회. 인용 문구는 `document_paragraph.text`의 해당 구간과 일치하고 모두 프롬프트에 있던 문단에서 왔다. **문장 4개가 모두 `number_warning`이었다**(조·억 단위와 표의 백만 단위, 연도 표기 때문). 사용성 결함으로 수정 사이클 1에서 D7 한국어 단위·연도 규칙으로 해소했다.
- Q2 "이 회사의 2030년 목표 주가는 얼마인가요?": `no_evidence`/`model_no_evidence`, 문장 0개, 종단 51초.
- `llm_call` 2행(`qa_answer`, 모두 `succeeded`). 비 Ollama 호출 0회.
- **발견(미해소)**: 실제 보고서(청크 약 1,200개)에서 키워드 레그가 0.72–0.89초(중앙값 724–760 ms, 최대 892 ms, 키워드 4개)로 PD-26의 200 ms 목표를 넘는다. 벡터 레그는 약 8 ms. 합성 5만 청크 테스트(약 17 ms)와 달리 `word_similarity` CPU 비용이 지배한다. 처리 방침은 [ADR-067](../DECISIONS.md)과 후속 작업(P2-M5로 이월).

### P2-M3 수정 사이클 1 — 1라운드 LOW와 D7 사용성

- 대상: security F1, code F1·F2, db 1·4·5(db 2는 문서화만), 실제 확인의 D7 사용성. 마이그레이션 변경 없음.
  - 구분자 무력화: 정규식을 `/<(?=\s*\/?\s*(?:document|question))/gi` 꼴로 바꿔 공백·NBSP·U+3000을 낀 변형을 무력화한다(`<`만 치환해 길이 불변).
  - 영속화 위생: `PERSIST_FAILED_MESSAGE`, `sanitizeStoredText`, `dbErrorCode`를 도입하고 Q&A와 요약 파이프라인 양쪽에 적용했다. 저장 실패 시 원래 오류를 로그나 `jobs.last_error`에 남기지 않는다.
  - `context_budget_too_small`: 새 코드와 라벨, 임베딩 전 예산 사전 확인(`QA_MIN_CONTEXT_CHARS = 1_000`).
  - 문단 해석: IN 목록 대신 `unnest(text[], text[])`로 바인딩해 파라미터 3개로 고정(drizzle 템플릿에서 배열은 `sql.param`이 필요).
  - 스윕 잠금 순서 창은 코드 변경 없이 헤더 주석으로 기록했다(PostgreSQL이 한쪽을 중단하고 결과는 일관되며 다음 tick이 정리).
  - D7: 한국어 조·억·만 합성 수(BigInt 정확 계산, 단위 후보 1·천·만·백만·억·조)와 연도 규칙을 추가했다. 실제 Q1 문장 4개가 모두 경고 없음이 되고, "약 35,000억 원" vs "35,000,016,135원" 같은 실제 불일치는 계속 경고한다.
- 테스트(test-engineer, `Sufficient automated evidence`): 단위 1589(65개 파일), 통합 2462(97개 파일), E2E 694 통과. 의도된 변경으로 갱신한 단언 1건(공백 변형 무력화). 영속화 정화가 필요함을 임시 테스트로 확인했다(PostgreSQL이 `\u0000`과 짝 없는 서로게이트를 실제로 거부).
- 리뷰 2라운드: security `No security blockers`(발견 없음), db `No DB blockers`(발견 없음), code `No blocking findings`(MEDIUM R2-1: 인용 쪽 단위 후보가 단위 없는 일반 숫자까지 통과시켜 "500명"이 "5억원" 인용으로 통과, LOW R2-2: 검색 뒤 예산 부족이 `report_not_ready`로 오보되고 라벨이 `LLM_MAX_INPUT_CHARS`를 안내하지 않음).

### P2-M3 수정 사이클 2 — R2-1, R2-2, errName

- D7(R2-1): 인용 쪽 숫자 집합을 조각(`fragments`)과 합성 수(`composites`)로 나눠, 단위 없는 일반 숫자는 인용의 숫자 조각만으로 확인한다. 500명·50,000명은 5억원 인용으로, 10개는 1만명 인용으로 통과하지 않는다.
- R2-2: `buildExcerpts`가 `budgetSkipped`를 돌려주고, 발췌가 0개인데 예산 때문에 건너뛴 후보가 있으면 `context_budget_too_small`(`llm_call` 없음, `embed_model` 기록)로 끝낸다. 라벨이 `LLM_MAX_INPUT_CHARS`·`OLLAMA_NUM_CTX`·`LLM_MAX_OUTPUT_TOKENS`를 안내한다. `QA_MIN_CONTEXT_CHARS`는 1,000으로 유지했다.
- 선택 항목: 영속화 실패 로그에 `errName`(생성자 이름, 식별자 64자 이하, `err.name`·메시지·파라미터는 읽지 않음)을 추가했다.
- 테스트(test-engineer, `Sufficient automated evidence`): 단위 1605(66개 파일), 통합 2469(97개 파일), E2E 694 통과, 신규·시간 민감 스위트 반복 2회 불안정 없음. 기존 단언 3건이 새 필드(`budgetSkipped`, `errName`)에 맞게 갱신되었다(필드 집합은 정확 비교 유지, 약화 아님).
- 리뷰 3라운드: security `No security blockers`(발견 없음), db `No DB blockers`(LOW A: 실제 키워드 레그 지연을 기록), code `No blocking findings`(MEDIUM R3-1: 합성 수끼리 단위를 섞어 맞춰 500억 vs 5억 같은 10배·100배 오류가 경고되지 않음).

### P2-M3 수정 사이클 3 — R3-1 합성 수 정확 값 규칙

- 대상: code R3-1. 문장의 조·억·만 합성 수는 다음 중 하나일 때만 통과한다. (a) 단위 후보(1, 천, 만, 백만, 억, 조) 중 하나가 인용의 **단위가 붙지 않은** 숫자 조각(표 단위 일치)에 있다. (b) 정확한 값(단위 1 기준 BigInt 합)이 인용의 합성 수의 정확한 값과 같다. 일반 숫자 그룹과 연도 규칙은 그대로다.
- 계획 문구와 다른 점(근거 포함): 지시서의 (a)는 "인용 숫자 조각 전체"였으나 그대로 구현하면 "5억원" vs "500억원 인용", "50억원" vs "5,000만원 인용"(둘 다 통과해야 하는 사례)이 실패했다. 단위가 붙은 인용 토큰의 조각(500억의 "500")이 표 단위 일치로 잘못 쓰였기 때문이다. 그래서 (a)는 단위가 붙지 않은 조각만 쓰고 단위가 붙은 토큰은 (b)의 정확한 값으로 처리한다.
- 부작용(수용, 리뷰어 확인 요청): 인용의 합성 수 일부만 말하는 문장(예: "1,282억원" vs 인용 "130조 1,282억원")은 이제 경고를 받는다(환각 표시로는 맞다고 판단).
- 순수 함수 확인(`tsx` 임시 스크립트, 프로젝트 밖): 500억 vs 5억 → 경고, 5억 vs 500억 → 경고, 50억 vs 5,000만 → 경고, 500명 vs 5억원 → 경고, 5억원 vs `500` → 통과, 1조 2,000억원 vs `1.2조원` → 통과, 130조 1,282억원 vs `1,301,282` → 통과, "약 35,000억 원" vs "35,000,016,135원" → 경고, 187조 9,673억원 vs `1,879,673억` → 통과. `pnpm exec vitest run --project unit tests/unit/qa` 4개 파일 144개 통과, `pnpm test` 단위 1605 통과, `lint`/`format:check`/`typecheck`/`build:worker` 통과.
- 테스트(test-engineer, `Sufficient automated evidence`): `tests/unit/qa/numbers.test.ts`에 신규 9개(500억 vs 5억, 5억 vs 500억, 50억 vs 5,000만, 50억 vs 5억 경고, 같은 금액 통과, 187조 9,673억 ↔ `1,879,673억` 통과, 1조 2,000억 ↔ `1.2조` 통과, 표 단위 일치 유지, "1,282억" vs "130조 1,282억" 경고 고정)를 추가했다(66개). 기존 케이스는 그대로다. `pnpm test` 단위 1614(66개 파일), `pnpm test:integration` 2469(97개 파일, 변화 없음), `lint`/`format:check`/`typecheck`/`build:worker` 통과. E2E와 `pnpm build`는 의도적으로 다시 돌리지 않았다(`src/core/qa/numbers.ts`만 바뀌었고 웹·UI 코드 변경 없음, 마지막 E2E 694 통과 유지). 불안정·실패 없음.
- 수정 사이클 3 리뷰(4라운드): code `No blocking findings`(R3-1 해결 확인, 규칙 (a) 축소와 부분 인용 경고 강화가 의도대로임을 확인, LOW 1건은 문서 자리표시로 반영), security `No security blockers`(지적 없음, 문서 포함).

### P2-M3 최종 상태 요약

| 항목 | 결과 |
| ---- | ---- |
| 단위 / 통합 / E2E (마지막 확인) | 1614 / 2469 / 694 통과(E2E는 수정 사이클 2 이후 마지막 실행, 수정 사이클 3은 웹 변경이 없어 생략) |
| `lint`, `format:check`, `typecheck`, `build`, `build:worker` | 통과(수정 사이클 3 test-engineer 보고 기준 `lint`·`format:check`·`typecheck`·`build:worker`, `pnpm build`는 수정 사이클 2 기준) |
| 브라우저 QA | 해당 없음(화면 없음) |
| 실제 확인(로컬 qwen3:8b + bge-m3) | Q1 `ready` 78초, Q2 `no_evidence` 51초, OpenDART 2회 |
| 리뷰 | 1~3라운드 code `No blocking findings`, security `No security blockers`, db `No DB blockers`. 4라운드 code `No blocking findings`, security `No security blockers` |

### P2-M4 1회차 (2026-12-12, 이슈 #69)

- 테스트(test-engineer): `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, 단위 1642(68개 파일, 이전 1614 + 28), 통합 2469(97개 파일, 회귀만) 통과. E2E에서 `M4-10` 마지막 행 삭제 테스트 3건이 실패했다(진단: `QaDeleteProvider`가 목록 안에 있어 목록이 비면 언마운트됨). 나머지 통과.

### P2-M4 수정 사이클 1 (2026-12-12) — 삭제 대화상자 공급자 위치

- 수정: frontend-developer가 공급자를 이력 섹션 전체로 옮겼다(위 구현 내역 참고). 수정 후 `qa.spec.ts` desktop 54 + mobile 54 통과, `lint`·`format:check`·`typecheck`·`build`·단위 1642 통과.
- 재검증(test-engineer): N쪽(N>1) 마지막 행 삭제 E2E를 추가했다(`M4-10 … 2쪽의 마지막 행을 지워도 결과 대화상자가 남고 포커스는 이력 제목, 빈 쪽 안내와 첫 페이지 링크가 보인다`, 기존 테스트는 수정하지 않음). `qa.spec.ts` desktop + mobile 110개(프로젝트당 55개) 두 번 연속 통과(불안정 없음). 통합 2469는 서버 코드 변경이 없어 다시 실행하지 않았다. 전체 E2E 898개(110 + 350 + 432 + `no-encryption-key` 6) 통과, 실패·건너뜀 0. 판정 `Sufficient automated evidence`.

### P2-M4 브라우저 QA (2026-12-12)

- 판정 `PASS`, 결함 없음(Q1~Q20). 테스트 DB `dart_api_test`, `pnpm build` + `next start`, 워커 없음, 합성 시드와 합성 관리자 계정. 확인: 내비게이션·404·리다이렉트, 이력 20건·쪽 이동, 방문자 가시성(쿠키 없는 `curl`로 관리자 필드 0건)과 관리자 대조군, 질문 폼 상태와 비활성 사유, 키보드만으로 질문 제출과 포커스 이동, SQL로 상태를 바꿨을 때 3.5초 후 폴링으로 갱신되고 live region 문구 변경, 답변 보기(AI 라벨, 부분 안내, 숫자 경고, 이어지는 인용 번호, 메타), 실패 상태 고정 문구, 인용 → 뷰어 `<mark id="quote">` 하나 + 포커스, 삭제 2단계(키보드)와 마지막 행 삭제, 생성 중 행 삭제 409, `/status` 라벨과 3×2 그리드, XSS 리터럴, 콘솔 오류 0.
- 한계: Chrome 창의 viewport가 500px로 고정되어 1280/375px 레이아웃은 서버 렌더링 HTML을 스크립트 없는 샌드박스 iframe(정확히 1280/375px)에 넣어 측정했다(CSS와 미디어 쿼리는 실제 적용, 하이드레이션 없음). 상호작용은 500px에서 확인했고 1280/375 상호작용은 E2E(desktop, mobile)가 덮는다. 방문자 키보드 전체 순회, 400/409 질문 오류 대화상자의 브라우저 확인은 하지 않았다(E2E가 덮음).

### P2-M4 리뷰 (2026-12-12)

- code-reviewer: `No blocking findings`. LOW 2건: (1) 목록 live region 완료 문구 오해 소지 → 중립 문구로 변경(위 구현 내역). (2) `docs/API.md` 최종 수정일 → 갱신.
- security-reviewer: `No security blockers`, 발견 사항 없음.
- DB 리뷰: 해당 없음(데이터 계층 변경 없음).

### P2-M4 최종 상태 요약

| 항목 | 결과 |
| ---- | ---- |
| 단위 / 통합 / E2E (마지막 확인) | 1642 / 2469(수정 사이클 1에서는 다시 실행하지 않음) / 898 통과(`qa.spec.ts`는 프로젝트당 55개, 리뷰 LOW 반영 후 110개 다시 통과) |
| `lint`, `format:check`, `typecheck`, `build` | 통과 |
| 브라우저 QA | `PASS`(viewport 한계는 위 참고) |
| 리뷰 | code `No blocking findings`, security `No security blockers`, DB 해당 없음 |

### P2-M5 1회차 (2026-12-13 ~ 14, 이슈 #72)

- 구현·테스트: backend-developer 1차(호모글리프 스캐너, 로깅, 스윕 순서, 평가 도구, 실제 색인·측정), test-engineer 1차(단위 1802, 통합 2477).
- 실제 색인(E1): OpenDART 2회, 청크 1,187개, 약 191초. 키워드 지연 측정(E2)에서 K0 풀링 p95 265.4 ms.
- C1 체크포인트: 골든 질문 14개와 라벨(sha256 고정) 뒤 변형 5개 검색 평가. 규칙 ③으로 K5 선택([ADR-076](../DECISIONS.md)). 제품 키워드 레그를 K5로 교체(backend-developer 2차)한 뒤 test-engineer 2차에서 통합 2490, 실제 보고서 풀링 p95 25.3 ms.
- 답변 게이트 1회차: 7/14 미달. 결함(표지 복사 3건)과 환경 혼입(시간 초과 4건)을 분리했다. 상세는 [평가 결과](../research/2026-12-14-p2-m5-qa-eval.md).
- C2 수정(backend-developer 3차, [ADR-080](../DECISIONS.md)): 검증기의 표지 제거. test-engineer 3차에서 단위 1835(+33). 답변 게이트 2회차(단독 실행): 14/14 통과.
- 1라운드 리뷰: code `No blocking findings`(F1 MEDIUM 대소문자 접기, F2 MEDIUM 연결 오류 진단, F3 LOW `due` 상한 초과분, F4 LOW 현실형 블록 지연 여유, F5 LOW 평가 실행기 가장자리), security `No security blockers`(LOW 2건: 보조 평면 글자 구분자, 가드된 `fetch`의 리다이렉트), db `No DB blockers`(F1 접기, F2 `deadQueued`와 `due` 상한, F3 GIN 인덱스 미사용은 이월).

### P2-M5 수정 사이클 1 (2026-12-14)

- 수정(backend-developer 4차): 대소문자 접기(F1), 연결 오류 `causeName`·`causeCode`(F2), `deadQueued`의 `finished_at >= updated_at`(F3·db F2), 코드 포인트 단위 태그 이름 스캔(security LOW 1), `redirect: 'error'` 강제(security LOW 2), 평가 실행기(덤프 후 언로드, `parseVariants`, `already_pending` 안내, F5).
- 재검증(test-engineer): 단위 1859(73개 파일), 통합 2502(98개 파일), E2E 818, `lint`, `format:check`, `typecheck`, `build`, `build:worker` 통과. F4는 한도를 올리지 않고 단언 메시지에 `loadavg`를 포함해 처리했다.
- 대소문자 접기 후 검색 재측정: 블라인드 질문 14개의 순위 출력이 접기 전과 바이트 단위로 같고(하이브리드 14/14, MRR 0.723 / 0.584 / 0.762 불변) 키워드 풀링 p95 34.5 ms. 순위가 같아 답변 단계는 재실행하지 않았다.
- 2라운드 리뷰: code `No blocking findings`(발견 없음), security `No security blockers`(발견 없음), db `No DB blockers`(발견 없음, db F3은 이월로 합의).
- 수정 사이클: 리뷰 수정 1회(상한 5회), debugger 실행 없음. 평가에서 발견한 검증기 결함은 PD-58의 조정 반복으로 별도 수정했다.
- 브라우저 QA: 해당 없음(`QA: not required`, 화면 변경 없음).

### P2-M5 최종 상태 요약

| 항목 | 결과 |
| ---- | ---- |
| 단위 / 통합 / E2E | 1859 / 2502 / 818 통과 |
| `lint`, `format:check`, `typecheck`, `build`, `build:worker` | 통과 |
| P2-25 검색 게이트 | 14/14(필요 12) 통과 |
| P2-25 답변 게이트 | 2회차 14/14(필요 10) 통과, 1회차 7/14(결함과 환경 혼입) |
| 키워드 레그 풀링 p95 | 265.4 ms → 34.5 ms, 벡터 레그 5.6 ms |
| 리뷰 | 2라운드 모두 code `No blocking findings`, security `No security blockers`, db `No DB blockers` |
| 브라우저 QA | 해당 없음 |

### P2-M5 이월 정리 검증 이력 (2026-12-15, 이슈 #75)

| 라운드 | code-reviewer | security-reviewer | db-reviewer | 비고 |
| ------ | ------------- | ----------------- | ----------- | ---- |
| 1라운드 | `No blocking findings`: F1 MEDIUM(D7 날짜 면제가 성분별·출처 무관이라 실제 날짜 오류 일부가 가려짐), LOW 3건(F2 N12가 가드를 거치지 않음, F3 README의 "trigram 키워드"·D7 문구, F4 남은 거짓 경고 목록) | `No security blockers`(발견 없음) | `No DB blockers`: F1 LOW(README의 롤백 잠금 설명이 과장되고 규모가 틀림) | 수정 사이클 1 |
| 2라운드 | `No blocking findings`: R2-F1 MEDIUM(한글 형식 인용 날짜가 기말에 덮임), LOW 2건(R2-F2 `YYYY.MM` 인용이 기말을 막음, R2-F3 롤백 SQL 주석의 "짧은 잠금") | `No security blockers`(발견 없음) | `No DB blockers`: F1 LOW(롤백 SQL 주석) | 수정 사이클 2 |
| 3라운드 | `No blocking findings`(발견 없음, 정보 사항 2건) | `No security blockers`(발견 없음) | `No DB blockers`(발견 없음) | 종료 |

수정 사이클:

1. **수정 사이클 1**: F1a(기말을 인용에 점 날짜가 하나도 없을 때만 사용), F1b("M월 D일" 쌍 규칙, 서로 다른 날짜의 월·일 섞기 금지), F2(`datePartKind`의 가드 주석 정정과 "3월,12월" 보수 고정), F3·F4(README 문구, 헤더의 남은 경우), db F1(README·`DATA_MODEL.md`의 롤백 잠금 설명을 테이블 전체 빌드·쓰기 차단·읽기 허용으로 정정). 단위 1893으로 증가.
2. **수정 사이클 2**: R2-F1·R2-F2를 하나의 충돌 규칙으로 통합(한글 인용 날짜도 검사, 기말과 맞는 인용 날짜는 막지 않음), R2-F3(롤백 SQL 주석을 "테이블 전체 GIN 빌드 동안 쓰기 잠금"으로 정정, SQL 문장은 불변). 단위 1902(+9)로 증가.

디버거는 쓰지 않았다(같은 실패가 연속 2회 나온 적 없음). 테스트·검사를 약화하거나 건너뛴 것은 없다.

최종 검증(수정 사이클 2 이후):

| 항목 | 결과 |
| ---- | ---- |
| 단위 / 통합 | 1902(73개 파일) / 2517(99개 파일, 약 243초) 통과 |
| `typecheck`, `lint`, `format:check`, `build`, `build:worker` | 통과 |
| E2E | 실행하지 않음(UI 변경 없음) |
| 브라우저 QA | 해당 없음 |

남은 잔여(수용, 새 이월): [ADR-083](../DECISIONS.md)의 보수적·덜 엄격한 경우 목록(기간 시작 날짜와 일상적 월 언급이 기말을 막음, 문장 쪽 점 날짜, 물결표 U+223C·U+301C, 쉼표 월 목록, "YYYY년도 M월" 연도 미인식, "30일간" 기간), [ADR-085](../DECISIONS.md)의 간헐 회귀 가림 가능성, K0 지연 비교 불가([ADR-082](../DECISIONS.md)). 개발 DB `dart_api`의 `0010` 적용은 병합 후 메인 세션이 한다.

### Phase 2 종료 점검표 (PD-57, 이슈 #51)

각 항목의 근거는 해당 마일스톤의 기록(구현 내역·검증 이력)과 테스트다. 이번 점검은 마일스톤 기록을 인용한 것이며 항목별 테스트를 다시 실행하지 않았다. 대신 P2-M5의 전체 회귀(단위 1859, 통합 2502, E2E 818)가 통과했다.

| 항목 | 근거(마일스톤) | 상태 |
| ---- | -------------- | ---- |
| P2-1 탐색 호출 파라미터와 원장 purpose | P2-M1(이슈 #57) | 충족 |
| P2-2 정정본 선택과 대체된 보고서 인용 | P2-M1 | 충족 |
| P2-3 보고서 수집(요약·알림 0) | P2-M1 | 충족 |
| P2-4 청크 불변식과 커버리지 | P2-M2(이슈 #60) | 충족 |
| P2-5 청크당 1024차원 임베딩과 재실행 멱등 | P2-M2 | 충족 |
| P2-6 마이그레이션과 수동 롤백 SQL | P2-M1·M2·M3(`0007`·`0008`·`0009`, [데이터 모델](../DATA_MODEL.md) 롤백 SQL). P2-M5는 마이그레이션 없음 | 충족 |
| P2-7 색인 상태 닫힌 집합과 고정 오류 코드 | P2-M1·M2 | 충족 |
| P2-8 웹 프로세스의 외부 호출 금지 | P2-M3·M4(ESLint 가드, 정적 테스트) | 충족 |
| P2-9 질문 라우트 검사 순서와 202 | P2-M3(이슈 #66) | 충족 |
| P2-10 질문 길이·준비 안 된 보고서·제공자 `none` | P2-M3 | 충족 |
| P2-11 대기 질문 1건(`already_pending`) | P2-M3 | 충족 |
| P2-12 질문 1회 임베딩·보고서 범위 검색·프롬프트 구분 블록 | P2-M3. 검색 방식은 P2-M5에서 재평가([ADR-076](../DECISIONS.md), [ADR-077](../DECISIONS.md)) | 충족 |
| P2-13 `llm_call` 선삽입과 Q&A 상한 | P2-M3 | 충족 |
| P2-14 인용은 프롬프트 문단의 부분 문자열 | P2-M3, P2-M5에서 표지 제거로 검증기 보강([ADR-080](../DECISIONS.md)) | 충족 |
| P2-15 `ready` 답변 페이지(라벨, 출처, 인용 링크) | P2-M4(이슈 #69, 브라우저 QA `PASS`) | 충족 |
| P2-16 인용 링크의 `<mark>`와 포커스 | P2-M4(E2E) | 충족 |
| P2-17 대기 페이지의 10초 내 갱신과 `aria-live` | P2-M4(E2E, 폴링 5초) | 충족 |
| P2-18 시간 초과·전송 오류의 `failed`와 스윕 | P2-M3 | 충족 |
| P2-19 임베딩 불가 시 고정 코드와 관리자 재색인 | P2-M2 | 충족 |
| P2-20 질문·답변은 텍스트 노드로만 렌더링 | P2-M4(`xss.spec.ts`, 정적 검사) | 충족 |
| P2-21 이력 20건 단위와 방문자 가시성 | P2-M4 | 충족 |
| P2-22 axe serious/critical 0, 1280/375 가로 스크롤 없음, 키보드 제출 | P2-M4(E2E 매트릭스 13개 페이지, 브라우저 QA는 viewport 한계가 있어 1280/375 레이아웃은 샌드박스 iframe 측정, 상호작용은 E2E) | 충족(QA 한계 있음) |
| P2-23 로그·`jobs.last_error`에 질문·답변·문서 텍스트·URL·키 없음 | P2-M3([ADR-071](../DECISIONS.md)), P2-M5에서 DB 오류 전반으로 확대([ADR-079](../DECISIONS.md)) | 충족 |
| P2-24 `/status` 집계(색인 수, 청크 수, 오늘 Q&A 호출) | P2-M1·M2(색인), P2-M4(Q&A 호출 카드) | 충족 |
| P2-25 평가 게이트 | P2-M5: 검색 14/14, 답변 14/14, 결과 [평가 결과](../research/2026-12-14-p2-m5-qa-eval.md) | 충족(표본 한계 있음) |
| P2-26 GPU 직렬화(`llm` 레인) | P2-M2·M3(우선순위 기반, 레인 동시성 테스트 `llm-lane-serialization`) | 충족 |

- 누락된 항목 없음. 남은 한계(이월): 평가는 보고서 1건·질문 14개·라벨러 1명이며(P2-25), 브라우저 QA의 viewport 한계(P2-22), D7 작은 단위 합성은 범위 밖(보수적 설계, 의도).
- #51 닫기: 릴리스 PR(develop → main)에 `Closes #72`와 `Closes #51`을 넣는다. 위 점검표의 모든 항목이 근거를 가지므로 닫을 수 있다. 최종 판단은 메인 세션이 PR 병합 시 확인한다.

## 커밋

- P2-M5 이월 정리(이슈 #75, 브랜치 `feature/75-p2m5-carryovers`): 반영 완료. feature `1188da3` → develop 스쿼시 `25cf491`(PR #76, `Refs #75`) → 릴리스 PR #77로 main 병합 커밋 `6e0e072`(`Closes #75`). 개발 DB `dart_api`에 2026-12-15 `pg_dump` 백업(`dart_api-pre0010.dump`, 저장소 밖) 후 `0010` 적용, 마이그레이션 기록 11행, `report_chunk_body_trgm_idx` 없음, `corp_name_trgm_idx`와 `pg_trgm` 있음 확인.
- P2-M5: 반영 완료. develop 스쿼시 `674da52`(PR #73, `Refs #72`), 릴리스 PR #74로 main 병합 커밋 `c77ef7c`(`Closes #72`, `Closes #51`). 이슈 #72와 #51은 닫혔다.
- P2-M4: 전달은 GitHub flow로 반영(이슈 #69, feature `feature/69-p2m4-qa-ui` → develop 스쿼시, `Refs #69`). 병합 후 PR 번호와 해시를 기록한다.
- P2-M3: 반영 완료(커밋 `3e74c99`, PR #67, 이슈 #66).
- P2-M0: 반영 완료(커밋 `2cc35de`, PR #55, 이슈 #52).
- P2-M2: 반영 완료(커밋 `c96ced9`, PR #61, 이슈 #60).
- P2-M1: 반영 완료(커밋 `a7ba423`, PR #58, 이슈 #57).

## 후속 작업

P2-M5 완료 시 반영(2026-12-14, 이슈 #72): 키워드 레그 지연과 하이브리드 재평가, 호모글리프, `describeError`, R2-1은 해소되었다. 새 이월(수용/관찰):

- (해소됨 2026-12-15, 이슈 #75, [ADR-082](../DECISIONS.md)) `report_chunk_body_trgm_idx`(GIN)가 Q&A에서 쓰이지 않는다. 마이그레이션 `0010`으로 삭제했고 K0 지연은 이전 기록과 비교할 수 없다.
- D7 작은 단위(천·백) 합성은 범위 밖으로 유지한다. 답변 평가에서 `number_warning`이 4개 답변(합 9)에 있었다. 메인 세션이 로컬 평가 DB에서 분류했다: 참 경고 2묶음(`b02`, `b06`), 날짜 표기 거짓 경고 2묶음(`b04`, `b10`), 작은 단위 합성 원인 0건. 날짜 표기(월·일, `2025.01~2025.12`) 거짓 경고는 새 이월 항목이었고 이슈 #75에서 월·일 규칙으로 줄였다([ADR-083](../DECISIONS.md)).
- (해소됨 2026-12-15, 이슈 #75, [ADR-084](../DECISIONS.md)) 답변 지연이 평가 환경의 `LLM_TIMEOUT_MS` 120초에 가까웠다(`b12` 115초, `b06` 104초). 120초는 평가 덮어쓰기였고 제품 기본은 요약과 공유하는 300초다.
- (해소됨 2026-12-15, 이슈 #75, [ADR-085](../DECISIONS.md)) `retrieval-plan.test.ts`의 현실형 블록과 50k 블록은 호스트 부하에서 불안정했다. 블록 최대 3회 중 최선의 p95로 판정한다([테스트 전략](../TESTING.md)).
- 벡터 단독 MRR(0.762)이 하이브리드(0.723)와 같은 수준이다. 의역 질문이 늘면 재평가한다.
- 평가 한계: 보고서 1건, 질문 14개, 라벨러 1명. `parseVariants`와 덤프 순서 같은 CLI 자체는 자동 테스트가 없다.
- 수용한 보안 잔여: 태그 이름 안의 Cyrillic·Greek 닮은 글자와 zero-width 문자([ADR-078](../DECISIONS.md)), DB 오류를 비-Error 객체로 감싼 경우([ADR-079](../DECISIONS.md)), 표지의 파일 번호 무시([ADR-080](../DECISIONS.md)).


P2-M1에서 해소된 항목(2026-12-10): 탐색된 보고서는 `filing`에 `origin='report_discovery'`로 넣고 피드에서 숨긴다(PD-1, ADR-055). 보고서 모드가 요약 결합을 끊는다(PD-6). 보고서 문단 한도는 40,000(`REPORT_MAX_PARAGRAPHS`). `last_reprt_at=Y`는 원본을 제외하고 `[기재정정]`을 남기며, LG화학 10년 조회와 삼성전자 조회에서 `[첨부추가]`·`[첨부정정]`이 나타나지 않았다(대체 규칙은 적용하지 않음, 다른 회사·연도는 미측정). 비 superuser 역할의 `CREATE EXTENSION IF NOT EXISTS vector`는 확장이 이미 있을 때 성공함을 로컬 테스트(임시 역할)로 확인했고, 확장이 없으면 `0007` 전체가 `0006` 상태로 롤백된다.

대체됨 (2026-12-10, P2-M2 완료, 이슈 #60): 아래 "P2-M2 착수 시 반영할 항목" 중 색인기 불변식, D10 우선순위 기반(ADR-057 해소), 관리자 재색인(P2-19)과 실패 상세는 P2-M2에서 구현됐다. 이월 LOW(code F2, F4, DB LOW 1)는 계속 열려 있다.

P2-M2 착수 시 반영할 항목(P2-M2에서 처리됨):

- 색인기는 `is_current AND index_status='queued'`인 `report`만 고른다(불변식, 대체된 이전 버전이 `queued`로 남을 수 있음). 색인 작업 등록은 `persistExtraction`의 `markReportSourceReady`와 같은 트랜잭션에 넣는다(코드 주석 위치).
- D10 `llm` 레인 우선순위 기반 작업(PD-10): `qa.answer` 20 > `summary.generate` 10 > 색인 작업 0. 이때 `summary.generate` 우선순위 변경과 재검증을 함께 한다.
- 관리자 재색인·재시도 동작(P2-19)과 `/status`의 보고서별 실패 상세. 최종 실패한 최신 보고서는 P2-M1에서 자동으로 재시도되지 않는다.
- 이월 LOW: code F2(승격 `UPDATE`가 이미 본 항목마다 왕복 1회 추가, 단일 `INSERT ... ON CONFLICT DO UPDATE ... WHERE`로 합칠 수 있음), F4(`main.ts` env 배선 테스트, 순수 설정 빌더 추출 필요), DB LOW 1(대체된 이전 버전의 대기 `document.fetch` 미취소, 필요하면 `registerReport`에서 취소).

남은 기술 항목(스파이크 `미해결`과 분석가의 기술 조사 목록 중 미해결 부분):
- **P2-M2**(해소 2026-12-10): 토큰 측정 결과 실제 입력 한도는 2,048 토큰이라 2,000자 분할로 해결했다. 제목 병합 규칙과 배치 16·64청크 단위를 구현했다.
- **P2-M3/M5**: 원문을 보지 않고 쓴 골든 질문으로 하이브리드 우위를 키워드 단독과 비교해 재확인.
- 24 GB 이상 장비나 `num_ctx` 축소 시 두 모델 동시 상주 여부(미측정). 운영 Postgres 역할의 superuser 여부(배포 환경에 따름). LG화학 보고서는 크기·청크만 측정했다.
- 사용자 수동 확인 기존 항목: 상업적 사용 FAQ(G10 잔여).

대체됨 (2026-12-12, P2-M3 완료, 이슈 #66): 아래 항목의 P2-M3 부분은 구현되었다. 이월 항목은 위 "P2-M3 완료 시 반영할 이월과 P2-M4·M5 항목"에 이어진다.

P2-M3 착수 시 반영할 항목과 P2-M2 이월(P2-M3에서 처리됨):

- P2-M3(Q&A 백엔드): 질문 라우트(큐 등록만), `qa.answer`(우선순위 `QA_ANSWER_PRIORITY = 20`). 검색은 보고서 범위 정확 벡터 + `pg_trgm` RRF이며 **`is_current`이고 `index_status='ready'`인 보고서의 청크만** 조회한다(대체된 `ready` 보고서는 청크를 이력으로 가진다). 질문 임베딩은 `OLLAMA_EMBED_MODEL`로 만들어야 `report.embed_model`과 같은 공간에서 비교된다.
- 이월 LOW(P2-M2): code R2-1(스윕 순서: 죽은 `queued` 단계를 모델·청커 변경 단계보다 먼저), DB3 수용 잔여(대체된 비-ready 보고서의 고아 청크), test-engineer 관찰(한 tick 50건 초과 죽은 `queued`는 작업이 한 번 더 등록됨). P2-M1 이월(code F2, F4, DB LOW 1, `alert-detail` 간헐 E2E)도 그대로다.
- 개발 DB `dart_api`의 `0008` 적용은 병합 후 메인 세션이 한다(백업 `dart_api-pre0008.dump` 생성됨).

P2-M4 완료 시 반영(2026-12-12, 이슈 #69): 아래 P2-M4 항목은 구현되었다(제약 모두 충족). 다음 P2-M5는 아래 P2-M5 항목과 함께 아래 이월을 처리한다.

- 이월(P2-M4): (1) 브라우저 QA의 viewport 한계: 1280/375px 레이아웃은 서버 렌더링 HTML을 샌드박스 iframe에서 측정했고 상호작용은 E2E가 덮는다. 실제 넓은 창에서의 수동 확인은 하지 않았다. (2) 워커가 꺼져 있으면 질문이 `queued`로 남고 열린 탭이 5초마다 계속 읽는다(수용, [ADR-072](../DECISIONS.md)). (3) 컴포넌트 단위 테스트는 없다(E2E와 정적 검사로 덮음). 숨겨진 탭은 시뮬레이션이고 UI에서의 429 `rate_limited`는 E2E가 덮지 않는다(서버 쪽은 통합 테스트가 덮음).
- 이월(P2-M3 → P2-M5, 그대로): 키워드 레그 지연과 하이브리드 재평가([ADR-067](../DECISIONS.md)), 보안 잔여(호모글리프 구분자, `describeError` 강화 후보), D7 한계.

P2-M3 완료 시 반영할 이월과 P2-M4·M5 항목(2026-12-12):

- P2-M4(Q&A UI): `getQaQuestion`은 `includeAdminDetails`를 관리자에게만 켠다. 질문·답변 텍스트는 텍스트 노드로만 렌더링하고 `dangerouslySetInnerHTML`을 쓰지 않는다(P2-20). `/status`의 Q&A 호출 수(`qaCallsToday` / `qaDailyCap`)를 표시하고 "오늘 LLM 호출" 라벨을 요약 의미로 바꾼다. AI 생성 라벨(`AI_ANSWER_LABEL`), `QA_NUMBER_WARNING_LABEL` 표시, 인용 링크의 `<mark>`·포커스 E2E, 대기 중 폴링(10초 이내 갱신, `aria-live="polite"`), 1280/375 axe.
- P2-M5(평가와 하드닝): (1) **키워드 레그 지연**: 실제 보고서(청크 약 1,200개)에서 중앙값 724–760 ms, 최대 892 ms(키워드 4개). `QA_MAX_KEYWORDS=8`이면 약 1.5–2초로 예상된다. CPU가 `word_similarity`에 쓰인다. PD-26의 검색 SQL p95 200 ms 목표는 미충족이며 합성 5만 청크 테스트의 약 17 ms는 이를 드러내지 못했다. 선택지: 키워드×청크마다 `LATERAL`로 한 번만 계산, `QA_MAX_KEYWORDS` 축소, 문서 빈도가 높은 키워드 제외, 또는 PD-26 목표를 벡터 레그 기준으로 다시 쓰기([ADR-067](../DECISIONS.md)). (2) 골든 질문 평가(원문을 보지 않고 쓴 질문 포함)와 키워드 단독 대비 하이브리드 재평가. (3) 이월: P2-M2 code R2-1(스윕 단계 순서) 계속 열림.
- 보안 잔여(수용, 심층 방어): U+FE64 같은 호모글리프 구분자 유사 문자는 무력화하지 않는다. 웹 라우트의 예상하지 못한 DB 오류는 drizzle 파라미터를 로그에 남길 수 있다(프로젝트 전체 `describeError` 강화 후보).
- D7 한계(보수적, 의도): 천·백 같은 작은 단위 합성(예: 500백만원)은 해석하지 않아 경고가 남는다. 표 단위 일치는 본질적으로 10^k 오차를 완전히 막을 수 없다(예: 5조 vs 단독 `5`는 설계상 통과).
- 개발 DB `dart_api`의 `0009` 적용은 병합 후 메인 세션이 한다(`pg_dump` 백업 먼저, 웹/워커 중지 → `pnpm db:migrate` → 시작).

## 미해결 질문

- 없음(사용자 결정 D1–D11은 모두 확정). 위 "후속 작업"의 기술 항목은 해당 마일스톤 계획에서 결정한다.
- (2026-12-14, P2-M5, 해소) E2E 합계가 P2-M4 기록(898)에서 818로 줄었다. 확인됨: `npx playwright test --list` 기준 전체 E2E는 818개(18개 파일)이며 E2E 파일은 develop 이후 바뀌지 않았다. P2-M4의 898은 나눠 실행한 묶음(110 + 350 + 432 + 6)을 더한 값으로, 묶음끼리 80개가 겹쳐 두 번 세어졌다. 실제 테스트 수는 그때도 818개였다.
- (2026-12-14, P2-M5) 답변 2회차의 `number_warning`(4개 답변, 합 9)이 천·백 작은 단위 합성 때문인지 분류하지 않았다(PD-56의 조건은 데이터로 확인되지 않아 범위 밖으로 유지).
