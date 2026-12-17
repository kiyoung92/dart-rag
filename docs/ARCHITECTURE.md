# 아키텍처

최종 수정: 2026-12-17

상태: Phase 1 완료(M0–M6, 2026-12-10). Phase 1 승인된 설계(2026-12-01). 아래 "M6 구조 변경"과 "읽기 모델" 끝부분이 M6 변경이며 본문 중 "아직 계획" 같은 표현은 이력이다. 2026-12-03 "우리 회사/경쟁사" 모델을 단일 "관심 회사" 목록으로 전환([ADR-033](DECISIONS.md)). M0–M3 구현 완료(2026-12-02; M3은 LLM 설정/연결 테스트와 워커 side 레인 LLM 작업): 작업 큐, OpenDART 클라이언트 코어, 회사 마스터, 워크스페이스, 인증, 보안 헤더, 설정 UI. 폴링/분류/알림/문서/요약(M2 이후)은 아직 "계획"이다.

## 시스템 구성도

```mermaid
flowchart LR
  V[방문자/관리자 브라우저] --> W[웹: Next.js App Router]
  W -->|읽기: RSC 쿼리| DB[(PostgreSQL 17)]
  W -->|변경: Route Handler, 작업 enqueue만| DB
  WK[워커: src/worker/main.ts] -->|jobs claim, 결과 기록| DB
  WK -->|OpenDART 호출| D[OpenDART API]
  WK -->|요약 생성| L[LLM: Ollama / Anthropic / OpenAI]
  WK -->|알림 전송| S[Slack Incoming Webhook]
```

신뢰 경계: **웹 프로세스는 외부 호출을 하지 않는다.** 웹 env 스키마에는 `OPENDART_API_KEY`와 LLM 제공자 키(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`)가 없다. 다만 M3부터 웹/워커 env 모두 `APP_ENCRYPTION_KEY`를 가진다(웹은 UI에서 입력된 API 키를 암호화해 저장하는 용도, 복호화는 워커 전용이라는 점은 암호학적 보장이 아니라 규약 경계다. [ADR-032](DECISIONS.md)). 관리자 동작(마스터 동기화, 즉시 폴링)은 job을 enqueue만 한다. 방문자는 DB 읽기 외 아무것도 할 수 없다(AC27, AC30).

| 구성 요소                    | 책임                                                                                   |
| ---------------------------- | -------------------------------------------------------------------------------------- |
| 웹 (`src/app`, `src/server`) | 한국어 UI, 읽기 모델 쿼리, 인증/세션, 변경용 Route Handler, 보안 헤더(`src/proxy.ts`)  |
| 워커 (`src/worker`)          | 스케줄러 tick, job 실행, 모든 외부 호출                                                |
| 워커 레인 `dart` (동시성 1)  | `master.sync`, `poll.run`, `backfill.company`, `document.fetch`, `report.discover`(P2-M1), `fin.bulk_load`·`fin.fetch_full`(P3), `ownership.refresh`(P4-M1) — OpenDART 호출 직렬화 |
| 워커 레인 `side` (동시성 2)  | `llm.models_refresh`, `llm.connection_test`(M3 활성), `notify.slack`(M4 활성, 항상 등록), `summary.generate` — 요약이 알림을 막지 못하게 분리(AC19) |
| 워커 레인 `llm` (동시성 1)   | `qa.answer`(P2-M3, 우선순위 20), `summary.generate`(10), `report.index`(P2-M2, 0) |
| PostgreSQL                   | 도메인 데이터, `jobs` 큐, 호출 원장, 시스템 상태, 세션                                 |

스케줄러 tick(30초마다, `WORKER_TICK_SEC`): `isPollDue(now, lastSlot, cfg)`가 참이면 `poll.run` enqueue(dedupe key `poll`), 마스터가 비었거나 `MASTER_SYNC_INTERVAL_DAYS`보다 오래되면 `master.sync` enqueue, 만료된 lease 회수, 만료된 halt 해제. 폴링 단일 실행은 `jobs` dedupe 키와 `pg_try_advisory_lock(hashtext('dart-poll'))`로 보장한다.

## 요청 및 데이터 흐름

### 폴링 및 영속화

```mermaid
sequenceDiagram
  participant Sch as 스케줄러
  participant P as poll.run
  participant D as OpenDART
  participant DB as Postgres
  Sch->>P: isPollDue 시 enqueue
  loop 백필 완료된 활성 회원 순차
    P->>D: list.json (bgn_de=오늘-7일, page_count=100, 전 페이지)
    D-->>P: 목록
    P->>DB: 트랜잭션: 분류 → filing INSERT ON CONFLICT DO NOTHING
    Note over P,DB: 신규 + 비백필 + 자격 충족 시 같은 트랜잭션에서 alert INSERT + (M4) notification_delivery(pending) INSERT + notify.slack enqueue. document.fetch enqueue는 M5에서 요약 훅이 추가(같은 트랜잭션)
  end
```

- 회사별 try/catch, 네트워크/타임아웃/HTTP 5xx/`900`은 지수 백오프 + 지터로 ≤3회 재시도, 다른 회사는 계속 진행(AC17).
- 알림 자격(순수 함수 `isAlertEligible`, 2026-12-03 ADR-033): 백필이면 거절 → 활성 멤버십이 없으면 거절 → 알림 카테고리가 아니면 거절 → 카테고리가 대량보유이고 멤버십 `largeHoldingAlert`가 꺼져 있으면 거절 → 그 외 허용. 멤버십은 영속화 트랜잭션 안에서 처리 시점 기준(`activeMemberAt`, 반개구간)으로 읽으므로 설정 변경은 이후 처리되는 공시부터 적용되고 기존 알림은 재평가하지 않는다. (이전 규칙 "역할 = our"는 대체됨)
- 백필(`backfill.company`)은 90일을 `is_backfill=true`로 적재하며 알림을 만들지 않고, 완료 전에는 정기 폴링 대상이 아니다.

### 문서 및 요약

1. 알림 생성 시 `filing_summary(queued)`를 만들고 `document.fetch` enqueue (`LLM_PROVIDER=none`이면 `disabled`).
2. 응답이 ZIP 매직(`PK\x03\x04`)이면 메모리에서 해제(엔트리 ≤200, 총 크기 ≤`DOCUMENT_MAX_ZIP_MB`), 아니면 JSON/XML 상태로 파싱. ZIP이 아닌 응답은 XML(`<result><status>`)로 파싱. `014`는 접수 후 24시간 미만이면 백오프(10분, 30분, 2시간, 6시간, 24시간)로 재시도한 뒤 `not_found` → "원문 없음", 24시간 이상이면 즉시 `not_found`(ADR-015). 디코딩은 유효한 UTF-8 우선, 실패 시에만 EUC-KR(ADR-017).
3. 인코딩 판별(BOM/XML 선언/UTF-8 유효성, `euc-kr` 폴백) 후 htmlparser2로 문단(`para_id`, 오프셋, `section_path`) 추출.
4. `summary.generate`: 일일 상한 확인 → 원자적 claim → `llm_call` 삽입(`rcept_no` 부분 유니크) → 제공자 1회 요청 → 출력 검증 → 불릿/인용 저장 또는 `validation_failed`.
5. 검증기: NFC/공백 정규화 후 불릿 1–5개, 불릿당 인용 1–3개, 텍스트 ≤300자, 인용 5–300자, 인용은 단일 문단의 정확한 부분 문자열이어야 하며 `para_id`와 문자 범위에 매핑.
6. 프롬프트 인젝션 대비: 시스템 프롬프트는 "구분자 사이는 신뢰할 수 없는 데이터", 도구 없음, 강제 JSON 스키마, 엄격한 인용 검증, 모든 출력은 텍스트로 렌더링.

#### M5 구현 (2026-12-10, [ADR-042](DECISIONS.md) ~ [ADR-046](DECISIONS.md))

위 1~6의 설계를 M5에서 다음과 같이 구현했다. 충돌하는 문구는 이 절이 우선한다.

```mermaid
flowchart TD
  A["poll.run 트랜잭션: composeAlertHooks(Slack 훅, 요약 훅)"] -->|제공자 none| B["filing_summary(disabled)"]
  A -->|그 외| C["filing_summary(queued) + filing_document(pending) + document.fetch 작업"]
  C --> D["document.fetch (dart 레인): 다운로드(상한 DOCUMENT_MAX_ZIP_MB) → 안전한 해제 → 추출기 v1"]
  D -->|014 + 젊은 공시| E["not_found_attempts+1, RetryJobError(일정)"]
  D -->|소프트 상한/halt| F["deferred_cap/pending, 작업 완료, 스케줄러가 재개"]
  D -->|종결 실패| G["not_found/extract_failed, 요약 no_source, LLM 호출 0"]
  D -->|성공| H["한 트랜잭션: document_file/paragraph 저장 + summary.generate enqueue"]
  H --> I["summary.generate (llm 레인, 동시성 1)"]
  I --> J["예약 트랜잭션: advisory lock, 일일 상한, llm_call(pending)"]
  J --> K["제공자 1회 호출 → 검증(P5) → bullet/citation 저장"]
  K --> L["ready | validation_failed | failed | cap_exceeded"]
  M["스케줄러 tick"] -->|매번| N["sweepSummaries"]
  M -->|halt 없음 + 상한 미도달| O["requeueDocuments"]
  P["웹(DB만 읽음)"] --> Q["getFilingDetail.summary, getAlerts.summaryStatus, getSource"]
```

- 훅: `src/core/summaries/hook.ts`의 `createSummaryOutboxHook`은 Slack 훅과 독립이며 `poll.run`에만 연결된다(백필 없음). `src/worker/handlers.ts`의 `resolveAlertHook`이 Slack 훅(있으면)과 요약 훅(`deps.summary && deps.documents`)을 같은 트랜잭션에서 순서대로 실행한다.
- 문서 수집: `src/core/documents/{fetch,unzip,decode,extract,normalize,sweep}.ts`. 응답 상한 초과는 `DartResponseTooLargeError`(`response_too_large`). 상태 전이 표와 014 일정은 [ADR-042](DECISIONS.md), 추출 규칙은 [ADR-043](DECISIONS.md).
- 요약: `src/core/summaries/{hook,prompt,validate,generate,sweep,codes}.ts`. 검증기 규칙 5의 "단일 문단의 정확한 부분 문자열"은 입력 순서상 첫 출현 문단 기준이며 잘못된 인용은 인용 단위로 버린다(P5, [ADR-044](DECISIONS.md)). 프롬프트 버전 `filing-summary@1`.
- 레인: `LaneName = 'dart' | 'side' | 'llm'`. `qa.answer`(P2-M3, 우선순위 20), `summary.generate`(10), `report.index`(P2-M2, 0)가 `llm`(동시성 1). `document.fetch` 우선순위는 5(폴링 10보다 낮고 백필 0보다 높다).
- 웹: DB만 읽는다. `src/app`, `src/server`, `src/proxy.ts`는 `core/documents`와 `core/summaries`(및 `core/llm`, `core/notifications`)를 임포트할 수 없다(ESLint + `tests/unit/server/no-outbound-static.test.ts`). 새 HTTP 라우트는 없고 새 페이지 `/filings/{rceptNo}/source`만 있다([ADR-046](DECISIONS.md)).
- 보안 경계: 문서 텍스트는 `<document>` 구분자 사이의 신뢰할 수 없는 데이터이고 구분자 문자열은 프롬프트용 복사본에서 전각으로 치환한다. 제공자 요청에 도구/함수가 없다. API 키는 로그, `jobs.last_error`, `error_class`, `llm_call`, HTTP 응답에 나오지 않는다(고정 코드 어휘만 사용).
- 실제 실행으로 확인한 사실: 로컬 Ollama `qwen3:8b`로 접수번호 `20260313000741`을 요약하는 데 114.7초가 걸렸다([스파이크 결과](research/2026-12-09-s5-llm-spike.md)).

### 사업보고서 탐색과 수집 (P2-M1, 2026-12-10, [ADR-055](DECISIONS.md) ~ [ADR-057](DECISIONS.md))

```mermaid
flowchart LR
  SCH[스케줄러 틱: enqueueDueReportDiscoveries] -->|"report.discover, 우선순위 -5"| Q[(jobs, dart 레인)]
  Q --> RD[runReportDiscovery]
  RD -->|"list.json: A001, last_reprt_at=Y, pblntf_ty 없음, purpose report_discovery"| D[OpenDART]
  RD --> PF[persistFiling: origin=report_discovery, 숨은 공시]
  RD --> REG[registerReport 트랜잭션: document pending, report, document.fetch -5]
  REG --> Q
  Q --> DF[document.fetch 보고서 모드: 문단 한도 40,000]
  DF -->|"document.xml, purpose document"| D
  DF --> DB[(filing_document, document_file, document_paragraph, report=queued)]
```

1. 스케줄러 스윕(`!softCapReached` 블록, 중단이면 틱이 이미 반환)이 대상 회사(성공 기록 없음, 재추가, 새 `origin='list'` 사업보고서, 쿨다운 경과)마다 `report.discover {corpCode}`를 enqueue한다(`dart` 레인, `maxAttempts 1`, dedupe `report-discover:{corpCode}`, 우선순위 -5). 스윕이 곧 재시도이다. `REPORT_DISCOVERY_ENABLED=false`이면 `schedule.reports`가 없어 enqueue가 없다(이미 등록된 보고서 문서는 계속 재큐된다).
2. `runReportDiscovery`: 활성 멤버가 없으면 호출 없이 건너뛴다. 아니면 `report_discovery_state.last_attempt_at`을 기록하고 `fetchAllListPages`를 `pblntf_detail_ty=A001`, `last_reprt_at=Y`, `pblntf_ty` 없음(함께 보내면 `TypeError`), KST 오늘 − `REPORT_DISCOVERY_LOOKBACK_DAYS` ~ 오늘, 최대 10쪽으로 호출한다. 원장 purpose는 `report_discovery`(소프트 상한 대상). 소프트 상한·중단은 `soft_cap`/`halted`로 기록하고 연속 실패로 세지 않으며, DART 오류와 부분 목록은 실패로 센다. 예상하지 못한 오류는 `internal_error`로 세고 그대로 전파한다(작업 `failed`). 취소는 세지 않는다.
3. `selectReportCandidates`(순수): 같은 회사이고 접두를 제외한 기본 이름이 `사업보고서(YYYY.MM)`인 항목만 통과한다. 기간별 max `rcept_no`를 후보로 하여 최신 기간과, 이미 현재 버전이 있는 기간의 더 큰 `rcept_no`(정정)만 등록한다. 낮은 번호로 되돌리지 않는다.
4. 후보마다 `persistFiling`(`origin='report_discovery'`, `isBackfill=true`, 숨은 공시, 알림 없음) 후 `registerReport` 한 트랜잭션: `filing_document` `pending` 보장(`FOR UPDATE`), 이전 현재 버전 대체(`is_current=false`, `superseded_at`), 새 `report` 삽입(초기 `index_status`는 문서 상태에서 유도), 문서가 `pending`/`deferred_cap`이면 `document.fetch`(우선순위 -5) enqueue.
5. `document.fetch`는 `report` LEFT JOIN으로 보고서 모드를 DB에서 유도한다(페이로드 변경 없음). 문단 한도는 `REPORT_MAX_PARAGRAPHS`(이벤트 공시는 20,000 유지). 저장 후 `report.index_status`를 `waiting_source → queued`로 바꾸고, 확정 실패는 `failed` + 고정 오류 코드로 만든다. 소프트 상한·중단 보류는 `waiting_source`를 유지하고 `requeueDocuments`가 현재 대기 보고서를 우선순위 -5로 다시 넣는다(대체된 이전 버전은 제외). 요약 행이 없어 `summary.generate`, 알림, Slack 전송이 생기지 않는다(P2-3). 잠금 순서는 `filing_document → filing_summary → report`다. `persistExtraction`은 같은 트랜잭션에서 `invalidateReportIndex`(재추출 방어)를 호출하고 `markReportSourceReady`가 현재 보고서를 `queued`로 만들면 `report.index`를 enqueue한다(P2-M2, 아래 절). 잠금 순서는 `filing_document → filing_summary → report → report_chunk`다.
6. 폴링·백필이 나중에 같은 `rcept_no`를 저장하면 승격(`origin='list'`)되어 피드에 보인다(알림 없음). 피드 불변식은 [ADR-055](DECISIONS.md)에 있다. `/status`는 `report`를 현재 버전 상태별 건수와 대체된 이전 버전 수로 집계해 보여준다(공개 집계, 회사·`rcept_no`·오류 코드 없음). 기존 "원문 수집" 건수와 ZIP 총량은 보고서 문서를 포함한다.
7. `dart` 레인 우선순위: `poll.run` 10 > 이벤트 `document.fetch` 5 > `backfill.company` 0 > `report.discover` = 보고서 `document.fetch` -5 > `master.market_sync` -10.

### 사업보고서 청크와 임베딩 색인 (P2-M2, 2026-12-10, [ADR-058](DECISIONS.md) ~ [ADR-063](DECISIONS.md))

```mermaid
flowchart LR
  PE[persistExtraction / fetched 복구] -->|"같은 트랜잭션: report=queued + report.index {reportId}"| Q[(jobs, llm 레인, 우선순위 0)]
  SW[틱: sweepReportIndex] -->|"고아 queued 재등록, 모델·청커 변경 재큐, 중단 처리"| Q
  AD["POST /api/admin/reports/{id}/reindex"] -->|"failed → queued + 작업 + 감사 행"| Q
  Q --> U["runReportIndexUnit: 준비(청크 생성) → 64청크 임베딩 → 쓰기"]
  U -->|"POST /api/embed ×4 (배치 16)"| O[Ollama bge-m3]
  U -->|"남은 청크 있음: YIELD_JOB"| Q
  U -->|"모두 임베딩: finalize"| R[(report=ready, report_chunk.embedding)]
```

1. 등록: `persistExtraction`(그리고 `document.fetch`의 fetched 복구 분기)이 현재 보고서를 `queued`로 만들면서 같은 트랜잭션에서 `report.index {reportId}`를 enqueue한다(dedupe `report-index:{reportId}`). 대체된 이전 버전과 이벤트 공시는 enqueue하지 않는다.
2. 실행: 핸들러는 `deps.reportIndex`(`fetch`, `OLLAMA_BASE_URL`, `OLLAMA_EMBED_MODEL`)만 쓰며 텍스트 제공자(`LLM_PROVIDER`)와 독립이다(ADR-062). 준비 단계가 `report`를 잠가 청크를 한 번 만들고(`chunkReport`, 청크 ≤ 2,000자, ADR-059) `indexing`으로 바꾼다. 단위마다 임베딩이 없는(또는 다른 모델인) 청크를 최대 64개 골라 16개씩 `/api/embed`로 보내고, 쓰기 트랜잭션이 보고서를 다시 잠가 현재 버전·`indexing`인지 확인한 뒤 한 번의 `UPDATE`로 벡터를 쓴다.
3. 양보: 단위 뒤에 남은 청크가 있으면 `YIELD_JOB`을 반환하고 러너가 작업을 `queued`로 되돌린다(ADR-060). 더 높은 우선순위(`summary.generate` 10)가 먼저 나가고, 같은 우선순위에서는 이 작업이 이어져 한 보고서가 끝난 뒤 다음 보고서가 시작된다. 모든 청크에 현재 모델 임베딩이 있으면 마무리 단계가 개수와 임베딩 여부를 검증하고 `ready`(`embed_model`, `indexed_at`)로 바꾼다. 부분 색인은 `ready`가 될 수 없다(`report_ready_chk`).
4. 실패: 고정 코드만 저장한다. 모델 없음(404)과 4xx, 응답 형식 오류는 즉시 `failed`, 연결·타임아웃·5xx는 최대 3회 시도(1분, 2분 뒤 재시도, `failureOrdinal`) 뒤 `failed`. 임대를 잃으면 보고서는 `indexing`으로 두고 작업이 재시도된다. 쓰기는 항상 보고서 잠금 뒤에 하므로 대체·재추출 중인 보고서에는 벡터가 쓰이지 않는다.
5. 스윕(`TickDeps.reportIndex`가 있을 때, DART 중단 중에도 동작): (a) 활성 작업이 없고 최신 종료 작업이 `dead`인 `queued` 현재 보고서와 작업 없는 `indexing` 보고서를 `failed/index_interrupted`로, (b) 모델이 다르거나 `chunker_version`이 다른 현재 `ready` 보고서를 `queued`로, (c) 활성 작업이 없는 `queued` 현재 보고서(최대 50건)를 다시 등록한다. 실제 실행 순서(P2-M5에서 바로잡음, [ADR-081](DECISIONS.md))는 `interrupted`(작업 없는 `indexing`) → `deadQueued`(a) → `changed`(b) → `due`(c)이다. 모델·청커가 바뀐 `ready` 보고서는 `queued`가 된 같은 tick에서 등록되어 죽은 `queued` 단계에서 `failed`가 되지 않는다. `deadQueued`는 최신 종료 작업이 `dead`이고 `finished_at >= report.updated_at`인 경우만 중단으로 센다(`due` 상한 50건을 넘는 초과분이 이전 `dead` 작업 때문에 거짓 `failed`가 되는 것을 막는다). 이전 판의 순서(b가 a보다 먼저, code R2-1)는 대체됨 (2026-12-14, ADR-081).
6. 가시성: `/status`는 모두에게 `reportChunks`(질의 가능 청크 수)와 `reportIndexProgress`(목표 모델 임베딩 완료 / 전체)를 보여주고, 보고서별 실패 목록과 "재색인"은 관리자에게만 보인다(ADR-047, ADR-063).
7. 운영: `REPORT_INDEX_ENABLED=false`이면 핸들러와 스윕이 없고 보고서는 `queued`로 남는다. 임베딩 모델은 `keep_alive 5m`이라 작업이 끝나면 5분 뒤 내려간다. 한 대형 보고서는 GPU 약 2.3분이다(실측 143초, 청크 1,153개).

### 사업보고서 Q&A (P2-M3, 2026-12-12, [ADR-064](DECISIONS.md) ~ [ADR-071](DECISIONS.md))

```mermaid
flowchart LR
  A["관리자: POST /api/admin/qa/questions"] -->|"한 트랜잭션: qa_question(queued) + qa.answer + 감사 행"| Q[(jobs, llm 레인, 우선순위 20)]
  Q --> H["runQaAnswer (워커)"]
  H -->|"질문 임베딩 1회: POST /api/embed"| O[Ollama bge-m3]
  H -->|"벡터 + 키워드(부분 문자열 IDF), RRF, 보고서 범위"| DB[(report_chunk, document_paragraph)]
  H -->|"예약: llm_call pending, 제공자 호출 최대 1회"| L[텍스트 제공자]
  H -->|"검증 + D7: qa_answer, citation, qa_question"| DB
  SW[틱: sweepQaQuestions] -->|"작업 없는 generating/queued → failed/lease_expired"| DB
  V["원문 뷰어 /filings/.../source?cite="] -->|"summary_bullet 또는 qa_answer 인용 해석"| DB
```

1. 등록(웹): 라우트는 401 → 403 → 429 → 400 → 404 → 409(`report_not_ready` → `llm_disabled` → `already_pending`) 순서로 검사하고, 통과하면 한 트랜잭션에서 보고서를 `FOR SHARE`로 잠근 뒤 질문 행, `qa.answer` 작업(`{questionId}`, dedupe `qa-answer:{id}`), 감사 행 `qa.ask`를 쓰고 202 `{questionId}`를 돌려준다. 웹은 Ollama와 제공자를 호출하지 않는다(`src/core/qa/**`는 ESLint와 정적 테스트가 막는 워커 전용 경계, [ADR-070](DECISIONS.md)).
2. 실행(워커, `runQaAnswer`): 질문을 `queued → generating`으로 클레임(0행이면 `qa.skip`으로 종료, 재실행과 삭제된 질문은 외부 호출 0회) → 활성 제공자 확인(`none`이면 `llm_disabled`) → 발췌 예산 사전 확인(1,000자 미만이면 `context_budget_too_small`) → 보고서가 현재·`ready`이고 `embed_model`이 설정과 같은지 확인 → 일일 상한 사전 확인(`cap_exceeded`) → 질문 임베딩 1회 → 검색과 프롬프트 → 예약 트랜잭션(advisory lock `qa_daily_cap` 아래에서 재집계, `llm_call` `pending`, `qa_question.llm_call_id` 연결, 커밋 후에만 제공자 호출) → 제공자 호출 1회 → `llm_call`을 `succeeded`(검증 실패여도) 또는 `failed` → 검증과 D7 → 저장 트랜잭션(질문 `FOR UPDATE`, 문장·인용 삽입, 질문 종료 상태). 자동 재시도는 없다(`maxAttempts 1`, [ADR-065](DECISIONS.md)).
3. 검색(`src/core/qa/retrieve.ts`): 벡터 레그(정확 정렬 상위 50)와 키워드 레그(P2-M5부터 정확 부분 문자열 IDF 합 상위 50, 대소문자 접기, 키워드 최대 8개, [ADR-076](DECISIONS.md). 종전 `<%`·`word_similarity` 방식은 대체됨 (2026-12-14, ADR-076))를 RRF(k=60)로 결합하고, 상위 24개 청크의 문단을 PK 조회(`unnest`)로 해석해 12청크·12,000자 예산까지 채운다. 모든 레그는 `report_id`와 현재·`ready` 조건으로 한정된다([ADR-067](DECISIONS.md)). 실제 보고서(청크 1,187개)에서 키워드 레그 풀링 p95는 34.5 ms, 벡터 레그는 5.6 ms다([평가 결과](research/2026-12-14-p2-m5-qa-eval.md)). 이전 "알려진 격차"(중앙값 약 0.72–0.76초)는 해소되었다(대체됨 2026-12-14, ADR-076). 프롬프트 구분자 닮은꼴은 [ADR-078](DECISIONS.md), 검증기의 문단 표지 제거는 [ADR-080](DECISIONS.md), DB 오류 로그 위생은 [ADR-079](DECISIONS.md)를 본다.
4. 프롬프트·검증: `<question>`과 `<document>` 구분 블록, 구분자 무력화, 도구 없음, JSON 스키마 출력, M5 인용 규칙 재사용(`matchQuotes`)([ADR-068](DECISIONS.md)). 문장마다 D7 숫자 검사 결과를 `number_warning`으로 저장한다([ADR-069](DECISIONS.md)).
5. 스윕(`sweepQaQuestions`, tick에서 요약 스윕 옆, DART 중단 중에도 동작, DB만 사용): 활성 작업이 없는 `generating` 질문을 `failed/lease_expired`로 바꾸면서 해당 `pending` `llm_call`을 같은 트랜잭션에서 `failed`로 바꾸고, 작업이 사라진 `queued` 질문도 같은 코드로 끝낸다. 제공자는 다시 호출하지 않는다. 한 번에 최대 100건.
6. 상한과 상태 집계: `QA_DAILY_CAP`(기본 50)은 오늘(KST) `purpose='qa_answer'` 호출만 세고 `LLM_DAILY_CAP`과 독립이다([ADR-066](DECISIONS.md)). `/status`에 `qaCallsToday`·`qaDailyCap`이 추가되었고 `llmCallsToday`는 `filing_summary`만 센다.
7. 읽기 모델: `getQaQuestions`, `getQaQuestion`, `getQaAskState`(화면은 P2-M4에서 구현, 아래 "Q&A 화면"). 질문·답변은 모두에게 공개하고 진단 열은 `includeAdminDetails`일 때만 읽으며 `output_raw`는 어떤 웹 쿼리도 읽지 않는다. 뷰어 `getSource`는 `qa_answer` 인용도 해석한다.

### Q&A 화면 (P2-M4, 2026-12-12, [ADR-072](DECISIONS.md) ~ [ADR-075](DECISIONS.md))

```mermaid
flowchart LR
  B["브라우저"] -->|"GET /qa, /qa/{id}"| P["서버 컴포넌트 페이지"]
  P -->|"getQaQuestions, getQaQuestion(includeAdminDetails: isAdmin)"| DB[(DB)]
  P -->|"관리자만: getQaAskState"| DB
  P -->|"스칼라 props만"| C["클라이언트: QaAskForm, QaDeleteButton, QaStatusPoller"]
  C -->|"POST/DELETE /api/admin/qa/questions"| R["기존 라우트(P2-M3)"]
  C -->|"대기 중일 때만 5초마다 router.refresh()"| P
```

1. 페이지: `/qa`(이력 20건, `?page=N`, 비정규 URL은 정규 URL로 리다이렉트, 관리자에게 질문 폼)와 `/qa/{questionId}`(`^\d{1,16}$` + 안전한 정수가 아니면 404). 새 API 라우트는 없다(라우트 파일 22개). 내비게이션 항목 '사업보고서 Q&A'는 모두에게 보인다.
2. 가시성(D1, ADR-047): 읽기는 공개이고 질문 폼·삭제 버튼·진단 정보는 관리자 전용이다. `getQaAskState()`는 `src/app/qa/page.tsx`의 `if (isAdmin)` 안에서만 호출하고, 상세 페이지는 `includeAdminDetails: session.isAdmin`으로 읽으며 `dto.admin`은 서버 컴포넌트 `QaAdminDetails`만 렌더링한다. 클라이언트 컴포넌트는 스칼라 props만 받고 `@/server/contracts` 외의 `@/server/*`를 가져오지 않는다(정적 테스트로 강제).
3. 대기 중 갱신(ADR-072): 대기(`queued`·`generating`) 질문이 있는 동안 `QaStatusPoller`가 5초마다 `router.refresh()`로 서버 컴포넌트를 다시 읽고, 끝나면 멈춘다. 항상 렌더링되는 `role="status" aria-live="polite"` 영역이 상태 변화를 알린다. 워커가 꺼져 있으면 질문이 대기로 남아 열린 탭이 계속 읽는다(수용).
4. 쓰기: 질문 폼과 삭제 버튼은 기존 `POST /api/admin/qa/questions`, `DELETE /api/admin/qa/questions/{questionId}`를 `apiRequest`로 호출하고 결과는 `ResultDialog`(ADR-029)로 알린다. 삭제는 이력 목록에서만 제공하고 대화상자 공급자는 이력 섹션 전체를 감싼다(ADR-074).
5. 답변 보기: 상태별 본문(`ready`는 "AI 생성 답변" 라벨, 부분 답변 안내, 문장별 숫자 경고, "인용 n 원문 보기" 링크 `/filings/{rceptNo}/source?cite={id}`, 제공자·모델·KST 시각, "출처: 금융감독원 DART"). 질문·답변·인용문은 텍스트 노드로만 렌더링한다.
6. `/status`: "오늘 요약 LLM 호출"과 "오늘 Q&A 호출" 카드를 따로 보인다(ADR-075).

### 재무 주요계정 일괄 적재 (P3-M1, 2026-12-15, [ADR-091](DECISIONS.md) ~ [ADR-095](DECISIONS.md))

```mermaid
flowchart LR
  SCH[스케줄러 tick] -->|fin.bulk_load scheduled| Q[(jobs, dedupe fin.bulk_load)]
  ADM[관리자 버튼 POST /api/admin/financials/refresh] -->|manual + requestedAt| Q
  Q --> W[워커 dart 레인 handler]
  W --> PLAN[planFinPeriods]
  PLAN --> LOOP[runFinBulkLoad: 100개 배치]
  LOOP -->|fnlttMultiAcnt, 목적 fin_bulk| DART[OpenDART]
  LOOP --> PERSIST[persistFinRows: upsert와 stale delete]
  PERSIST --> DB[(fin_key_account, fin_load_period)]
  DB --> STATUS[/status finBulk]
```

- 모듈은 워커 전용 `src/core/financials/`(`accounts`, `parse`, `plan`, `persist`, `bulk-load`)다. ESLint 경계가 웹 코드의 임포트(정적·동적·`./` 프록시)를 막고 웹은 `@/db/schema/financials`, `@/lib/fin-bulk`, `@/core/jobs/queues`만 쓴다.
- 흐름: 스케줄러가 `corp_master_sync` 성공과 상장사 1곳 이상을 확인한 뒤(중단·소프트 상한 게이트 안) 계획에 대상 기간이 있으면 등록한다. 핸들러는 기간별로 keyset으로 상장사 100개씩 `fnlttMultiAcnt`를 호출하고, 응답을 파싱해 한 트랜잭션으로 upsert한다. 커서(`fin_load_period`)로 중단 지점부터 재개하고 5배치마다 폴링 작업이 있으면 `YIELD_JOB`으로 양보한다.
- 실패 처리: HTML-200은 반으로 나눠 재시도(최소 25, 배치당 ≤7회, [ADR-092](DECISIONS.md)). 가드·중단·소프트 상한·중지는 `paused` + 사유로 기록하고 다음 일정에 이어 한다. 예상 밖 오류는 `failed/internal_error`로 기록하고 다시 던진다.
- 방문자 요청은 OpenDART·LLM 호출과 작업 생성을 하지 않는다. `/status`는 저장된 상태만 읽고, 관리자만 실패 배치 상세를 본다.

### 재무 비교 (P3-M2, 2026-12-15, [ADR-096](DECISIONS.md) ~ [ADR-102](DECISIONS.md))

```mermaid
flowchart LR
  V[방문자 / 관리자 브라우저] -->|GET /compare?a&b&unit&basis| PAGE[app/compare/page.tsx RSC]
  PAGE --> PQ[lib/compare-query parseCompareQuery]
  PAGE --> GC[server/queries/compare getCompare]
  GC -->|REPEATABLE READ READ ONLY SELECT 4개| DB[(fin_key_account, fin_load_period, corp, filing, workspace_member)]
  PAGE --> BT[lib/compare-metrics buildCompareTable 순수 BigInt]
  BT --> VIEW[문자열 뷰 모델 CompareTableView]
  VIEW --> TBL[CompareTable 서버 컴포넌트]
  VIEW --> SEL[CompareSelector 클라이언트: 문자열만]
  SEL -->|GET /api/compare/companies/search| RT[공개 검색 라우트 assertSameOrigin]
  RT -->|requireFinancials EXISTS| DB
  SEL -->|router.push compareHref| PAGE
```

- 계층: URL 파서·포맷·엔진(`src/lib/compare-*`)은 서버·워커 모듈을 임포트하지 않는 동형 순수 코드이고, DTO는 lib에 두고 `src/server/contracts.ts`가 재노출한다. 읽기 모델(`src/server/queries/compare.ts`)은 SELECT만 쓰고 `core/financials`를 임포트하지 않는다. 웹은 OpenDART·LLM을 호출하지 않고 작업·원장·`llm_call` 행을 만들지 않는다(정적·통합·E2E 테스트가 고정, 인수 기준 P3-14).
- 요청 흐름: `await searchParams` → `parseCompareQuery`(문제 목록, 던지지 않음) → `getCompare`(연도 창 → 회사 → 사실값 → 빠른 선택, 한 스냅샷) → `buildCompareTable`(열·행·안내·각주·산식). 리다이렉트와 오류 응답이 없고 잘못된 입력은 슬롯별 인라인 안내로 200이다([ADR-096](DECISIONS.md)).
- 공유 선택기·옵션(이슈 #108, [ADR-119](DECISIONS.md)): `/compare`와 `/compare/statements`가 같은 `CompareSelector`(클라이언트)와 `CompareOptions`(서버 컴포넌트)를 쓴다. 선택기는 `target: {path, preserved}`(문자열 둘)만 받고 `compareSelectionHref`(`src/lib/compare-query.ts`, zod 없음)로 이동 주소를 만들어 선택 뒤에도 같은 화면에 머문다. 서버가 `compareSelectionTarget`/`fullStatementsSelectionTarget`으로 `preserved`(a·b를 뺀 정규 쿼리)를 만든다. 옵션 폼은 `target.kind`(`compare` | `statements`)로 `action`, 라벨, 숨은 입력(`metric` 또는 `year`·`sj`)을 고른다. 연도 규칙(D1-a): 선택·바꾸기·지우기는 URL에 명시한 창 안 연도만 유지하고 옵션 폼은 표가 보일 때만 표시 연도를 보내며, 슬롯 안내는 선택기 아래 인라인(`selectorSlotProblem`)이다.
- RSC 경계: `CompareSelector`(클라이언트)에는 문자열·`null`·`target` 문자열 객체만 전달한다(이전: `unit`/`basis` 리터럴). `bigint`나 뷰 모델 객체는 넘기지 않는다. 모든 값은 텍스트 노드로 렌더링하며 `dangerouslySetInnerHTML`은 없다(정적 테스트가 강제).
- 열 구성: 연도 우선. 연도 묶음(`colgroup`) 아래에 회사·기준·통화·결산일 머리글 열, 가장 최근 연도의 두 회사 열 뒤에 "차이 (A − B)" 열, 마지막 행에 열별 출처 링크([ADR-098](DECISIONS.md)). 차이 열 차단 순서와 통화 규칙은 [ADR-101](DECISIONS.md), 지표·반올림 규칙은 [ADR-097](DECISIONS.md).
- 공개 검색 라우트: 세션 없이 `GET /api/compare/companies/search`(동일 출처 검사만, 요청 제한 없음)가 `searchCompanies(..., { requireFinancials: true })`로 재무 데이터가 있는 회사만 돌려준다. 관리자 검색 라우트와 SQL은 그대로다([ADR-100](DECISIONS.md)). 이 라우트가 첫 공개 JSON 데이터 API이며 라우트 파일 수는 23 → 24개다.
- 관리자 안내: `getSession()`은 `no_years` 안내가 있을 때만 호출하며 관리자에게만 `/status` 링크 안내를 보인다. 방문자 HTML·RSC에는 관리자 컨트롤이나 `fin_load_period.failures`가 없다([ADR-047](DECISIONS.md)).
- 성능: 새 인덱스 없이 `fin_key_account_pk` 앞부분 탐색만 쓴다([ADR-102](DECISIONS.md)). 테스트 `getCompare` p95 13.4 ms, 개발 DB 비교 읽기 약 0.57 ms, 공개 검색은 3자 이상 트라이그램 0.3~3 ms, 1~2자는 `corp` 순차 스캔 34~84 ms.

### 전체 재무제표 조회와 비교 (P3-M3, 2026-12-16, [ADR-103](DECISIONS.md) ~ [ADR-107](DECISIONS.md))

```mermaid
flowchart LR
  SW[스케줄러 스윕 enqueueDueFinFullFetches] -->|scheduled, 관심 상장사별| Q[(jobs, dedupe fin.fetch_full:corp)]
  ADM[관리자 버튼 POST /api/admin/financials/full-statements] -->|manual + requestedAt| Q
  Q --> W[워커 dart 레인 handler]
  W --> LOOP[runFinFetchFull: 항목 최대 10개]
  LOOP -->|fnlttSinglAcntAll, 목적 fin_full| DART[OpenDART]
  LOOP --> NORM[full-rows 정규화 순수]
  NORM --> TX[항목당 한 트랜잭션]
  TX --> SNAP[(fin_full_statement 스냅숏 jsonb)]
  TX --> RAW[(fin_raw_statement rcept_no별 원본)]
  V[방문자 / 관리자] -->|GET /compare/statements| PAGE[app/compare/statements/page.tsx RSC]
  PAGE --> GQ[server/queries/full-statements getFullStatements]
  GQ -->|REPEATABLE READ READ ONLY| SNAP
  GQ --> FIN[(fin_key_account period_end, jobs 대기, filing)]
  PAGE --> VIEW[lib/full-statement-view buildFullStatementView 순수 BigInt, selection·links]
  PAGE --> CSEL[CompareSelector·CompareOptions 공유, #108]
  VIEW --> TBL[FullStatementTable 서버 컴포넌트]
  PAGE --> POLL[FullStatementPoller 클라이언트 router.refresh 5초]
  PAGE -->|관리자 세션일 때만| BTN[FullStatementFetchButton 클라이언트]
```

- 모듈: 워커 전용 `src/core/financials/`의 `full-rows`(정규화), `full-plan`(대상 항목 계획), `full-persist`(upsert·실패 기록·스윕 대상), `fetch-full`(작업 본문). 공유 코드는 `src/lib/fin-full.ts`(저장 행 zod 스키마, 라벨, 디듀프 키), 웹 코드는 `src/lib/full-statement-{query,view}.ts`와 `src/server/queries/full-statements.ts`만 쓴다. ESLint 경계와 정적 테스트가 웹의 `core/financials`·`opendart` 임포트와 `fin_raw_statement` 참조를 막는다.
- 조회 흐름: 스케줄러 스윕이 마스터 동기화 성공과 중단·소프트 상한 게이트를 확인한 뒤 활성 관심 상장사 중 처리 대상 항목이 있는 회사마다 `fin.fetch_full`을 등록한다. 핸들러는 항목(연도 × CFS·OFS, 최신 연도 먼저)마다 폴링 양보 여부와 취소를 확인하고 한 번씩 호출한다. 응답은 항목당 한 트랜잭션에서 스냅숏과 원본으로 저장한다. 관리자 버튼은 같은 큐에 `manual` 작업을 등록한다. 대상 규칙과 쿨다운은 [ADR-104](DECISIONS.md).
- 실패 처리: `013`과 빈 목록은 `no_data`, DART 오류·HTML-200·모든 행 거부·저장 불가 응답은 항목 실패로 기록하고 다음 항목을 계속하며 기존 `ok` 행은 지우지 않는다. 가드 오류(소프트 상한·중단)는 실패를 기록하지 않고 작업을 정상 종료하며 스윕이 다시 등록한다. 그 밖의 DB·프로그래밍 오류는 작업을 실패시킨다([ADR-107](DECISIONS.md)).
- 읽기 흐름: `await searchParams` → `parseFullStatementQuery`(던지지 않음) → `getSession()`(관리자 여부, 오류는 방문자로 간주) → `getFullStatements`(회사 → 스냅숏 메타데이터 → 선택 연도·기준의 `rows`만 → `period_end` → 대기 작업 → 출처 `filing`, 한 스냅숏, 관리자 전용 열은 방문자에게 SQL에서 NULL) → `buildFullStatementView`(탭 묶음, 앵커 정렬, 값 포맷, 안내) → 서버 컴포넌트가 표 하나를 렌더한다. RSC 경계를 넘는 것은 문자열·불리언·`null`뿐이다.
- 정렬 규칙: 표준 id(`ifrs-full_`·`dart_`)의 첫 출현만 앵커이고 중복·비표준 행은 회사별 비정렬 본문에 남는다. IS와 CIS는 `pl` 탭에서 합친다. 자본변동표는 저장하되 숨긴다([ADR-106](DECISIONS.md)).
- 방문자 요청은 OpenDART·LLM 호출과 작업 생성을 하지 않는다(P3-14). 관리자 컨트롤은 서버 세션 게이트로만 렌더되어 방문자 HTML·RSC에 없다([ADR-047](DECISIONS.md), P3-15c).
- 성능: 모든 읽기는 기본키 조회다(`fin_full_statement_pk`, `fin_key_account_pk` 앞부분, `jobs_dedupe_key_active_uq`). 테스트 시드 스냅숏 2,000개에서 `getFullStatements` p95 약 11.9 ms. 새 보조 인덱스는 없다([ADR-103](DECISIONS.md)).

### 비교 CSV 내보내기와 추세 차트, 골든 평가 (P3-M4, 2026-12-16, [ADR-108](DECISIONS.md) ~ [ADR-113](DECISIONS.md))

```mermaid
flowchart LR
  V[방문자 / 관리자 브라우저] -->|GET /compare?a&b&unit&basis&metric| PAGE[app/compare/page.tsx RSC]
  PAGE --> GC[server/queries/compare getCompare]
  GC -->|REPEATABLE READ READ ONLY| DB[(fin_key_account 등)]
  PAGE --> BT[lib/compare-metrics buildCompareTable]
  BT --> VIEW[CompareTableView 값 셀: text, exact, measure]
  VIEW --> TBL[CompareTable]
  VIEW --> CH[lib/compare-chart buildCompareChart BigInt 좌표]
  CH --> CC[CompareChart 서버 컴포넌트 SVG]
  PAGE -->|CSV 내려받기 링크| EXP[GET /api/compare/export 공개 assertSameOrigin]
  EXP --> GC
  EXP --> BT
  VIEW --> CSV[lib/compare-csv buildCompareCsv]
  EXP --> CSV
```

- 단일 출처: `CompareCell`의 값 셀이 `text`(화면), `exact`(정확한 정수 또는 소수 첫째 자리 문자열), `measure`를 함께 가져 화면·CSV·차트가 같은 `Result`에서 나온다. `formatAmountBig(exact, unit)`이 `text`와 같다는 것이 테스트로 고정된다.
- CSV 내보내기: `GET /api/compare/export`는 `runRoute` → `assertSameOrigin(req)` → `parseCompareQuery` → `getCompare`(한 스냅샷) → `buildCompareTable` → `buildCompareCsv`다. 쓰기·잡·원장·외부 호출이 없고 요청 제한은 프록시/WAF에 맡긴다. 응답은 `new Response`로 만들고(BOM + CRLF, `attachment`, `no-store`, `nosniff`), 파일 이름은 검증된 코드와 `basis`로만 만든다. 라우트 파일 수는 25 → 26개이며 `no-outbound-static`의 공개 라우트 허용 목록에 포함된다.
- 차트: 서버 렌더 SVG이고 클라이언트 JS가 없다. 지표는 URL `metric`(18개, 기본 `revenue`)이며 표의 같은 행을 읽어 기준·통화·빈 셀 사유를 표와 공유한다. 좌표는 BigInt 고정소수이고(`Number(` 등 금지, `compare-static` 테스트), `style=` 속성이 없고 색에만 의존하지 않는다. 금액 지표는 통화가 섞이면 그리지 않는다([ADR-109](DECISIONS.md)).
- 모듈 경계: `compare-csv.ts`와 `compare-chart.ts`는 `compare-metrics`·`compare-format`·`compare-query`만 임포트하는 동형 순수 코드다(서버·워커 모듈 없음). `compare-query.ts`는 `metric`을 문자열 리터럴로 정의해 `compare-metrics`를 임포트하지 않는다. `/compare/statements`로 이동하면 `metric`은 버려진다.
- 오류 처리: CSV 라우트는 입력 오류(회사 코드 형식, 같은 회사, 표 없음)를 `400 invalid_input`, 교차 출처를 `403 forbidden`으로 돌려주고 5xx는 입력 때문에 나지 않는다. 페이지는 기존대로 항상 200이다.
- 전체 재무제표 클라이언트: `fnlttSinglAcntAll`의 `000` + `list` 키 없음은 `DartInvalidResponseError`이며 `fetch-full`이 항목 실패(`invalid_response`)로 처리해 기존 스냅숏을 지킨다([ADR-111](DECISIONS.md)). `/compare/statements`는 원화가 아닌 열의 `rejectedCount > 0`이면 `fraction_rejected` 안내를 일반 안내 반복문으로 보인다([ADR-112](DECISIONS.md)).
- 골든 평가(`pnpm eval:fin`, 로컬 전용, CI 아님): `scripts/eval/fin-golden.ts`(단계 fetch·extract·compare·crosscheck·drop)와 순수 함수 `scripts/eval/fin-golden-lib.ts`. 개발 DB `dart_api`는 `finGoldenReadUrl`(localhost:54339, DB 이름 정확히 `dart_api`, 쿼리 매개변수 `sslmode`·`application_name`만) + 읽기 전용 세션·트랜잭션 + `assertSelectOnly`로만 읽고, OpenDART 호출과 원장은 `dart_api_eval`로 한정한다(호출 상한 10회). `fetch` 이외의 단계는 `globalThis.fetch`를 항상 거부하는 함수로 바꾼다. 결과는 [연구 문서](research/2026-12-16-p3-m4-fin-golden.md)와 [ADR-110](DECISIONS.md).

### 지분·주주 데이터 적재 (P4-M1, 2026-12-17, [ADR-120](DECISIONS.md) ~ [ADR-123](DECISIONS.md))

```mermaid
flowchart LR
  SCH[스케줄러 tick] -->|halt·소프트 상한 게이트 안, ownership.refresh scheduled| Q[(jobs, dedupe ownership.refresh:corp)]
  ADM[관리자 POST /api/admin/ownership/refresh] -->|manual + requestedAt, 202| Q
  Q --> W[워커 dart 레인 handler]
  W --> PLAN[planOwnershipItems: 순수 계획]
  PLAN --> LOOP[runOwnershipRefresh: 항목 순서대로]
  LOOP -->|목적 ownership: majorstock, list D001, hyslr, hyslrChg, stockTot| DART[OpenDART]
  LOOP --> PERSIST[persist: IS DISTINCT FROM 업서트, 최신본만 표시]
  PERSIST --> DB[(own_* 7개 테이블)]
  LOOP --> RUN[(system_state ownership_run)]
  DB --> STATUS[/status 지분 섹션]
  RUN --> STATUS
```

- 모듈은 워커 전용 `src/core/ownership/`(`parse`, `rows`, `plan`, `persist`, `run-state`, `refresh`, `sweep`)이다. ESLint 경계가 웹 코드의 임포트(정적·동적·`./` 프록시, 메시지 포함 5곳)를 막고 웹은 `@/db/schema/ownership`, `@/lib/ownership`(동형 상수·라벨·`ownership_run` 스키마), `@/core/jobs/queues`만 쓴다. 클라이언트 메서드 `getMajorStock`, `getMajorHolders`, `getMajorHolderChanges`, `getStockTotals`는 기존 `request` → `attemptOnce`(가드 + 시도마다 원장 1행)를 거치며 호출 전에 `reprt_code`를 허용 목록(`11011`~`11014`)으로 검증한다(어기면 `TypeError`, 가드·원장·`fetch` 전).
- 회사 1곳의 항목: `majorstock`(1회), `d001_list`(`list.json` `pblntf_detail_ty=D001`, `last_reprt_at=Y`, `bgn_de=20150101`~오늘 KST, 최대 10페이지), 연도별 `hyslr`·`hyslr_chg`·`stock_tot`(세 출처 모두 연도 L…L−4, 회사당 최대 17개 항목. 대체됨 (2026-12-17, [ADR-128](DECISIONS.md)): ~~`hyslr`은 {L, L−2, L−4}만, 15개~~). 실행 순서는 `majorstock` → `d001_list` → 연도 최신순 DS002. 계획기는 순수 함수이며 항목 상태는 DB에 있으므로 중단 뒤 재개는 다시 계획하는 것이다(끝난 항목은 기한이 아니라 요청하지 않는다).
- 계획 이유: `initial`(없음), `retry`(`consecutive_failures > 0`, 15분 → 1시간 → 6시간 → 24시간 사다리, 다른 규칙보다 우선), `refresh`(`majorstock`은 `OWNERSHIP_REFRESH_DAYS`일마다, 저장 상태가 `no_data`인 연도 L DS002도 같은 주기), `event`(D7-B: 새 `large_holding` 공시는 `majorstock`, 새 `사업보고서%`는 연도 L DS002; 조건 `origin='list'`, `first_seen_at > fetched_at`, `rcept_dt >= KST(fetched_at) − 1일`), `manual`(`requestedAt` 이후 시도한 항목 제외). 성공한 다른 연도 DS002와 `d001_list`는 자동으로 다시 받지 않는다(수동·재시도만).
- 중단·소프트 상한·중지: HTTP 0회, `ownership_run`을 `deferred` + `stopReason`으로 쓰고 `deferredSince`는 유지한다. 스케줄러 스윕은 중단 확인과 `!softCapReached` 게이트 안에서만 돈다. 수동 요청이 `aborted` 외 사유로 보류되면 `pendingManual`에 같은 `requestedAt`을 남기고 스윕이 해제 뒤 `reason: 'manual'`로 다시 등록해 남은 항목만 받는다([ADR-123](DECISIONS.md)). `OWNERSHIP_ENABLED=false`여도 보류된 수동 요청은 다시 등록한다(같은 게이트 안). 폴링 작업이 대기 중이면 항목 사이에서 `YIELD_JOB`으로 양보한다.
- 저장·정정 규칙([ADR-120](DECISIONS.md)): DS002는 머리(접수번호·해시)가 바뀔 때만 키 단위로 행을 통째로 바꾼다. `majorstock`·D001은 응답이 덮는 기간 안에서 응답에 없는 행에 `superseded_at`을 찍고(되돌릴 수 있음, 지우지 않음) 응답에 다시 나타나면 되돌린다. 응답을 완전히 읽지 못했다고 볼 이유가 있으면(읽지 못한 자기 회사 행, 잘린·부분 목록, 접수번호 없는 항목, 상태 `000`이 아님) 표시를 건너뛴다.
- 실패 처리: `DartError`는 항목 실패로 기록하고 다음 항목으로 간다(기존 데이터 보존). DART 아닌 오류는 다시 던져 큐의 `describeError`가 정리한다(스윕은 실패 작업 15분 쿨다운). 작업은 `maxAttempts` 1이다.
- 방문자 요청은 OpenDART 호출과 작업 생성을 하지 않는다. `/status`는 저장된 상태만 읽고(`readOwnershipStatus`), 관리자에게만 항목 실패 상세를 보이며 방문자에게는 그 쿼리를 실행하지 않는다(ADR-047). 지분 작업은 `filing`·`alert`·`notification_delivery`를 건드리지 않는다(P4-20).
- 공용 워커 루프 스모크 테스트(D11-c)가 `fin.fetch_full`과 `ownership.refresh`를 실제 워커 루프로 덮는다([테스트](TESTING.md)).

### 지분 화면 읽기 모델 (P4-M2, 2026-12-17, [ADR-124](DECISIONS.md))

```mermaid
flowchart LR
  V[방문자·관리자] --> P1[/ownership 서버 컴포넌트]
  V --> P2[/ownership/corpCode 서버 컴포넌트]
  P1 --> Q1[getOwnershipOverview]
  P2 --> Q2[getOwnershipDetail]
  Q1 --> TX[(REPEATABLE READ READ ONLY 스냅샷 1개)]
  Q2 --> TX
  TX --> DB[(own_* · workspace_member · corp · filing · jobs)]
  Q1 --> VM[ownership-view: build*View]
  Q2 --> VM
  VM --> P1
  VM --> P2
  P2 -->|관리자·활성 회사만| BTN[OwnershipRefreshButton]
  BTN -->|기존 POST /api/admin/ownership/refresh| ADM[관리자 라우트]
  P1 --> POLL[OwnershipPoller 5초 router.refresh, 대기 중일 때만]
  P2 --> POLL
```

- 파일: `src/server/queries/ownership.ts`(읽기 모델, `server-only`), `src/lib/ownership-view.ts`(DTO·뷰 모델·문구 상수, 동형·문자열만), `src/lib/ownership-format.ts`(정확 서식), `src/app/ownership/page.tsx`, `src/app/ownership/[corpCode]/page.tsx`, `src/components/ownership/*`. 새 API·스키마·마이그레이션은 없다.
- 읽기 규칙: 페이지마다 `REPEATABLE READ READ ONLY` 트랜잭션 한 개(`getFullStatements` 패턴, ADR-099)에서 DB만 읽는다. 쿼리는 `corp_code` PK 접두, `filing` PK, `jobs` 디듀프 부분 인덱스만 쓴다. `src/core/ownership`은 임포트하지 않는다(ESLint·정적 가드). 관리자 진단 열(`last_error_class`, `last_dart_status`, `consecutive_failures`), `raw`, `content_sha256`은 조회하지 않아 방문자와 관리자가 같은 데이터를 보고, `isAdmin`은 안내 문구와 버튼 표시 여부만 바꾼다(ADR-047).
- 목록: 활성 회원(관심 목록 순서 `effective_from, id`) + 데이터가 있는 이전 관심 회사(최대 50, 종료일 최신순). 회사마다 최신 `ok` `hyslr` 머리(`DISTINCT ON`)와 그 합계 행으로 그룹 지분율·기준일, 5% 집계로 최근 365일(KST) 건수와 최근 보고일, 대기 작업으로 "갱신 중" 배지.
- 상세: `getOwnershipDetail`이 `{kind:'invalid'|'unknown'|'found'}`를 돌려준다. 잘못된 형식은 쿼리 없이 `invalid`다. 화면은 `invalid`·`unknown`·관심 회사가 아니고 데이터도 없는 경우 모두 HTTP 200과 인라인 안내를 보인다. 구획은 최대주주 현황(기간별 요약, 보고별 보유자 표와 합계 행, 최대주주 변동 내역), 5% 대량보유 보고(보유자별 최신 보고 + 타임라인), 주식 수 이력이다.
- 규칙: 그룹 지분율은 보고된 합계 행만 쓰고 합산하지 않는다(`pickGroupTotal`). 보유자 묶기는 D4-B(`groupHolders`, 저장된 `repror_key`)이며 타임라인에는 보고된 원래 이름을 보인다. 타임라인은 수치 행(대체되지 않은 `majorstock`)과 메타데이터 행(D001, 수치 없음)을 `rcept_dt`·`rcept_no` 내림차순으로 합쳐 300건으로 자른다. D001 행은 `own_major_holding`에 있는 접수번호(대체 여부 무관)를 제외한다. 없는 값은 "—"와 sr-only 사유다(그룹 지분율을 고를 수 없을 때는 사유가 눈에도 보인다).
- 출처 링크: 저장된 공시는 `/filings/{rceptNo}`, 아니면 `DART_VIEWER_URL_TEMPLATE`의 외부 링크(`target=_blank rel="noopener noreferrer"`)이며 페이지마다 "출처: 금융감독원 DART"를 표시한다.
- 클라이언트: `OwnershipRefreshButton`(관리자·활성 회사만 렌더링, `corpCode`·`corpName`·`pending`·`fallbackFocusId` 스칼라만, 202 → `ResultDialog`, 409 → 새로고침)과 `OwnershipPoller`(대기 중일 때만, 숨겨진 탭 제외, ADR-072 패턴). 모든 외부 문자열은 React 텍스트 노드다.
- 방문자 요청은 OpenDART 호출·작업 생성·쓰기가 없다. 내비게이션에 공개 항목 "지분 현황"(`/ownership`, 상세에서도 활성)이 있다.

### 지분 추세 차트·CSV·링크 (P4-M3, 2026-12-17, [ADR-125](DECISIONS.md) ~ [ADR-128](DECISIONS.md))

```mermaid
flowchart LR
  V[방문자·관리자] --> P2[/ownership/corpCode 서버 컴포넌트]
  V --> EXP[GET /api/ownership/export]
  V --> ALR[알림 행·공시 상세]
  P2 --> Q2[getOwnershipDetail]
  EXP --> Q2
  Q2 --> TX[(REPEATABLE READ READ ONLY 스냅샷 1개)]
  Q2 --> VM[buildOwnershipDetailView: trend 점]
  VM --> CH[ownership-chart: BigInt 좌표] --> SVG[OwnershipTrendChart SVG]
  VM --> CSV[ownership-csv: 13열 긴 형식]
  EXP --> CSV
  ALR --> AV[ownershipAvailableSql 열] --> HREF[ownershipHref 또는 null]
```

- 차트: 뷰 모델 `OwnershipMajorSectionView.trend`가 저장된 `ok` `hyslr` 보고마다 점 하나(연도 오름차순)를 만든다. 점은 요약 표와 같은 `pickGroupTotal` 결과이며 값이 없으면 사유(`gapReason`)가 있는 틈이다. `src/lib/ownership-chart.ts`가 BigInt 고정소수점으로 좌표를 계산하고(`Number(` 없음, x는 연도 비례, 틈에서 선 끊김, 좌표 0 이상으로 자름) `OwnershipTrendChart`(서버 컴포넌트, `style=` 없음)가 `<figure>` 안의 `<svg role="img">`로 그린다. 요약 표 바로 뒤에 놓고 그릴 점이 없으면 안내만 보인다.
- CSV: `GET /api/ownership/export`는 `runRoute` → `assertSameOrigin` → `isCorpCode` → `getOwnershipDetail` → `buildOwnershipDetailView(dto, {isAdmin:false})` → `ownershipCsvRecords` → `buildOwnershipCsv`다. `ownershipCsvRecords`가 화면과 같은 병합·300건 상한(`okPeriodReports`, `ownershipTimelineEntries`)으로 구획 네 개를 만들며 `compare-csv`의 `CSV_BOM`·`CSV_EOL`·`csvLine`(ADR-108 수식 방어)을 그대로 쓴다. 화면의 CSV 링크 조건(`hasOwnershipCsvRecords`)은 라우트의 200 조건과 같다. 쓰기·작업·외부 호출이 없다.
- 링크: `ownershipAvailableSql(corpExpr, corpPresentExpr?)`(`src/server/queries/ownership.ts`)는 상세 화면이 `ok`로 열리는 조건(`corp` 행 + 활성 회원 또는 `own_source_state` 또는 `own_period_report` 11011)을 SQL 불리언으로 만든다. 알림 행 쿼리(`getAlerts`)와 공시 상세 행 쿼리(`getFilingDetail`)가 이를 열로 인라인하므로 문장 수가 늘지 않으며, 둘 다 `corp`와 이미 조인하므로 `c.corp_code IS NOT NULL`을 넘긴다. `ownershipHref`는 평범한 링크이고 읽음 표시·분류·전송은 건드리지 않는다.
- 골든 평가 도구(로컬 전용, CI 아님): `scripts/eval/own-golden.ts`와 순수 `own-golden-lib.ts`(`pnpm eval:own`). 평가 DB `dart_api_eval`(`localhost:54339`)에 실제 `runOwnershipRefresh`로 적재하고 사업보고서 `document.xml`의 최대주주·주식 총수 절과 대조한다. OpenDART는 원장 우선 가드(`attempts.jsonl`)와 누적 상한 100회 아래에서만 호출한다. 구조와 결과는 [연구 기록](research/2026-12-17-p4-m3-own-golden.md).
- 계획기 변경(결정 8): `targetOwnershipItems`가 `hyslr`을 L…L−4 모두 낸다(`isHolderYear` 제거). `refresh`·`sweep`은 항목·연도를 이 함수에서 받으므로 변경이 없고, 배포 뒤 첫 스윕에서 기존 회사는 `hyslr|L−1`·`hyslr|L−3`이 `initial`이다. 주식 종류 라벨은 `isCommonStockKind`·`isPreferredStockKind`(NFKC·공백 제거 뒤 `의결권있는보통주`·`의결권없는우선주` 포함, ADR-124 갱신)로 정규화한다.

### Slack 전송 (최대 1회, M4 구현, [ADR-040](DECISIONS.md))

```mermaid
sequenceDiagram
  participant P as poll.run (dart 레인)
  participant DB as PostgreSQL
  participant S as 스케줄러 tick
  participant N as notify.slack (side 레인)
  participant SL as Slack Webhook
  P->>DB: 한 트랜잭션: alert INSERT, notification_delivery(pending) INSERT, notify.slack enqueue
  N->>N: 페이서 대기 (프로세스당 1.1초 간격)
  N->>DB: SELECT ... FOR UPDATE, pending → sending, attempts+1 커밋
  N->>SL: POST (redirect 'manual', 10초 타임아웃)
  SL-->>N: 응답 또는 오류
  N->>DB: 펜싱된 UPDATE (status='sending' AND attempts=n) → sent / pending / failed / unknown
  S->>DB: 15분 넘게 멈춘 pending/sending 정리 (활성 job 없을 때만)
```

- **아웃박스**: `createAlertOutboxHook`(`src/core/notifications/outbox.ts`)이 `onAlertCreated` 이음새에 연결되어 알림 INSERT와 같은 트랜잭션에서 `notification_delivery(slack, pending)` 행과 `notify.slack` 작업(dedupe 키 `notify.slack:{alertId}`, `max_attempts = SLACK_MAX_RETRIES + 2`)을 만든다. 웹훅이 없으면 `skipped`/`webhook_unset` 행만 만들고 작업은 만들지 않는다. 훅 오류는 해당 공시와 알림을 롤백하고 다음 폴링이 다시 처리한다. 훅은 `poll.run`에만 연결되며 백필은 알림을 만들지 않으므로 호출되지 않는다. **M4 이전에 만들어진 알림에는 행이 없으므로 Slack으로 보내지 않는다**(사용자 결정 D8).
- **개별 전송**: 인박스에 들어가는 모든 알림을 묶음/요약 없이 한 건씩 보낸다(D2). 다운타임 뒤 폭주는 워커 프로세스 전체에서 공유하는 페이서(`createSlackPacer`, 최소 1100ms 간격)와 429 `Retry-After`로 처리한다.
- **상태 기계**(`deliverSlackAlert`, `src/core/notifications/slack-delivery.ts`): `pending`만 보낼 수 있다. 행 잠금 아래에서 `sending`으로 바꾸고 `attempts`를 올려 **POST 전에** 커밋한다. 이후 모든 전이는 `WHERE id AND status='sending' AND attempts=n`으로 펜싱하며 0행이면 `slack.delivery_fence_lost` 경고만 남긴다.
  - 2xx → `sent`(`sent_at`, `last_error` null).
  - 재시도 가능한 확정 실패(408, 429, 5xx, 3xx, 요청 전 연결/DNS/TLS 오류 허용 목록): 예산(`1 + SLACK_MAX_RETRIES`)이 남으면 `pending`으로 되돌리고 `RetryJobError`(지연 = max(Retry-After ≤10분, 30초·2^(시도−1)) ≤10분), 소진되면 `failed`/`retries_exhausted`.
  - 영구 4xx(400, 403, 404, 410 등) → `failed`, 재시도 없음.
  - 모호한 실패(요청 후 타임아웃/중단, `ECONNRESET`, 소켓 오류, 허용 목록에 없는 모든 오류) → `unknown`, **다시 보내지 않는다**. `sending` 상태에서 재진입(충돌, lease 상실)해도 `unknown`/`lease_expired`로 바꾸고 보내지 않는다.
  - `failed`는 종결 상태다(기존 문서의 "`failed`(≤3회 재시도)"는 이 의미로 대체됨: 재시도 가능한 실패는 `pending`으로 돌아간다).
- **정리 스윕**(`sweepStaleSlackDeliveries`): 스케줄러 `tick`에서 자체 try/catch로 실행한다. `scheduleJobs`가 DART halt 중 일찍 반환하므로 스윕은 그 앞에 둬서 halt 중에도 돈다. 15분 넘게 갱신되지 않았고 `notify.slack:{id}` 활성 작업(`queued`/`running`)이 없는 `sending` → `unknown`/`lease_expired`, `pending` → `failed`/`job_exhausted`.
- **비밀 보호**: `last_error`는 고정 코드 어휘만 쓴다([데이터 모델](DATA_MODEL.md)). 웹훅 URL, 원시 오류 메시지, 응답 본문은 DB/로그/`jobs.last_error`에 남지 않는다. 로그는 `{alertId, outcome, code, attempts}`만 담고 fetch의 `err` 객체는 기록하지 않는다. `SLACK_WEBHOOK_URL`은 마스킹되는 비밀로 등록되어 있다.
- **메시지**(`src/core/notifications/slack-format.ts`): 회사명, 카테고리 라벨, 정정 표시, 보고서명, 접수일, DART 원문 링크, `{APP_BASE_URL}/filings/{rceptNo}` 상세 링크(D1). `&`, `<`, `>` 이스케이프와 제어문자 정리를 모든 텍스트 필드에 적용하고 `unfurl_links`/`unfurl_media`는 false다. 역할, 제출인, LLM 요약은 보내지 않는다. `APP_BASE_URL` 기본값이 `http://localhost:3000`이라 Slack 상세 링크는 로컬에서만 열린다.
- **상태 보고**: 워커가 부팅 때 `system_state['slack_notify'] = {enabled, maxRetries, reportedAt}`을 기록하고(URL은 저장하지 않음, 실패해도 부팅은 계속) 상태 페이지가 읽는다. 전역 `slack_disabled` 배너는 만들지 않았다.
- **웹/워커 경계**: ESLint가 `src/app/api`, `src/server`, `src/proxy.ts`의 `core/notifications` import(`@/`, `../`, `proxy.ts`의 `./`, 동적 import 포함)를 금지한다. `src/proxy.ts`는 `src/` 바로 아래라 `./core/...`와 `./worker`를 막는 전용 규칙 블록이 따로 있다. 정적 테스트가 웹 코드의 `SLACK_WEBHOOK_URL`/`hooks.slack.com` 참조도 막는다.

### LLM 설정 흐름 (M3 구현)

```mermaid
sequenceDiagram
  participant UI as 관리자 UI
  participant Web as 웹 Route Handler
  participant DB as PostgreSQL
  participant WK as 워커 (side 레인)
  participant LLM as Ollama / Anthropic / OpenAI
  UI->>Web: PUT api-key (평문, 1회)
  Web->>DB: AES-256-GCM 암호문 + last4 저장 (revision+1, 테스트 결과 삭제)
  UI->>Web: POST test / models/refresh
  Web->>DB: jobs enqueue (provider 또는 reason만)
  WK->>DB: claim, 설정 읽기 (revision R)
  WK->>WK: 복호화 (markWorkerProcess 후에만)
  WK->>LLM: 최소 호출 1회 (redirect 거부, 타임아웃)
  WK->>DB: 결과 기록 (revision = R, job id 단조)
  UI->>Web: GET settings (1.5초 폴링, 최대 90초)
  Web->>DB: 읽기 (활성 job 먼저, 결과 나중)
```

- 우선순위: 활성 제공자/모델/키는 DB가 env보다 우선(`src/core/llm/resolve.ts`의 `resolveProviderConfig`, M5 요약이 재사용). Ollama 기본 URL은 env(`OLLAMA_BASE_URL`) 전용이며 UI/API로 바꿀 수 없다.
- 모듈 경계: `src/core/llm-settings/`(`secret-box.ts` 암호화 전용, `repository.ts` DB 접근)는 웹과 워커가 함께 쓴다. `src/core/llm/`(`decrypt.ts`, `resolve.ts`, `ollama.ts`, `connection-test.ts`, `jobs.ts`, `errors.ts`, `runtime.ts`)는 워커 전용이다. 웹 코드는 `@/core/llm`을 import할 수 없고(ESLint `no-restricted-imports`, `/./`/`/../`/`//` 우회 경로도 금지, 정적 테스트), `openApiKey`는 `markWorkerProcess()`가 호출된 프로세스에서만 동작한다(런타임 가드).
- 읽기 순서: `buildLlmSettingsDTO`는 활성 작업(`findActiveByDedupeKey`) 4건을 먼저 읽고 그 뒤에 제공자 설정/모델 목록을 읽는다. 작업이 비활성으로 보이면 커밋된 결과도 보이게 하기 위해서다(워커는 결과를 커밋한 뒤 `complete()`를 호출).
- 중단 처리: 워커 종료(SIGTERM)나 lease 상실로 `ctx.signal`이 중단되면 결과를 쓰지 않고 고정 문구(`aborted: worker shutdown or lease lost`)로 실패한다(`jobs.last_error`에 벤더 메시지가 남지 않음). UI는 "결과를 받지 못함" 안내를 보여준다.
- 연결 테스트/모델 갱신은 `llm_call`과 `LLM_DAILY_CAP`에 집계되지 않는다(ADR-032). 워커 부팅은 제공자 키/모델 env가 없어도 성공하며, 누락은 사용 시점에 `missing_key`/`missing_model`로 보고된다.

### 인증 및 인가 (M1 구현)

- `POST /api/auth/login`: `ADMIN_USERNAME`과 `ADMIN_PASSWORD_HASH`(scrypt, 상수 시간 비교). scrypt 검증은 전역 동시성 2건으로 제한하고 초과 시 503 `server_busy`(ADR-024).
- 세션: 32바이트 랜덤 토큰, HttpOnly, SameSite=Strict 쿠키(`APP_BASE_URL`이 https이면 Secure), TTL `SESSION_TTL_HOURS`. DB에는 `HMAC-SHA256(SESSION_SECRET, 토큰)`만 저장(ADR-021). 로거는 세션 토큰 계열 키를 마스킹한다.
- `requireAdmin(req)`: 세션 없음/무효 → 401. CSRF: `Sec-Fetch-Site`/`Origin`이 동일 출처가 아니면 403, GET/HEAD가 아닌 요청은 `X-Requested-With: fetch` 헤더가 없으면 403(로그인/로그아웃 포함, `assertSameOrigin`).
- 로그인 throttle(ADR-023): 시도는 `login_attempt`에 기록. `TRUSTED_PROXY_HOPS`(기본 0)가 0이면 `X-Forwarded-For`/`X-Real-IP`를 무시하고 상수 키 `direct` → IP별 제한 없이 전역 15분 100회 실패 상한만 적용. ≥1이면 XFF 오른쪽에서 N번째 항목(`net.isIP` 검증, 실패 시 `unknown`)의 HMAC 해시 기준 IP별 15분 5회 + 전역 100회. 초과 시 429 `too_many_attempts` + `Retry-After`, 로그 `auth.login_throttled`에 `scope: 'ip'|'global'`.
  - 트레이드오프: 로그인 엔드포인트에 접근 가능하면 전역 상한 소진으로 관리자 잠금(DoS)이 가능하다. 로컬 우선에서는 허용하고 break-glass `pnpm auth:clear-throttle [--all]`로 해제한다. 공개 노출 전에 IP 허용 목록 또는 MFA를 추가해야 한다.
  - 워커 tick이 만료된 `admin_session`과 24시간 지난 `login_attempt`를 삭제한다.
- 부팅 시 웹 env 검증: `src/instrumentation.ts`의 `register()`가 Node 런타임에서 `getWebEnv()`를 호출한다. 잘못된 env(예: 형식이 잘못된 `ADMIN_PASSWORD_HASH`, 짧은 `SESSION_SECRET`)이면 값을 출력하지 않고 오류를 로깅한 뒤 `process.exit(1)`. `next build`는 런타임 env를 요구하지 않는다(서버 시작 시에만 검증).
- 보안 헤더(`src/proxy.ts`, Next 16 proxy 규약): 요청별 nonce CSP, `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy`, `APP_BASE_URL`이 https이면 `Strict-Transport-Security: max-age=31536000`. `pnpm start`는 `next start -H 127.0.0.1`로 loopback에만 바인딩한다.
- 모듈 경계(ESLint `no-restricted-imports`, M1 구현): `src/app/api`, `src/server`, `src/proxy.ts`는 `@/core/opendart`, `@/core/llm`, `@/core/notifications`, `@/worker`를 import할 수 없다(웹은 외부 호출 금지, AC27, M4에서 `core/notifications` 추가). 정적 테스트 `tests/unit/server/no-outbound-static.test.ts`가 추가로 확인한다.

### 수집 구현 (M2)

- 분류(`src/core/classify`): `report_nm` 정규화(trim, 공백 정리, NFC, 가운뎃점 변형) → 대괄호 접두를 먼저 제거한 뒤 패딩 분리(접미는 `report_nm_detail`, ADR-014) → 순서 있는 규칙 표(첫 일치 우선, 불일치는 `기타`, `CLASSIFIER_VERSION` 1). 정정 접두 `[기재정정]/[첨부정정]/[첨부추가]/[정정명령부과]`, 종속회사 변형 플래그. `treasury_stock`은 결정 공시만(ADR-031). 정정 원본 = 같은 `corp_code`+기본 보고서명의 직전 비정정 공시.
- 수집(`src/core/ingestion`): `poll.run`(스케줄러 슬롯, 백필 완료 회원만), `backfill.company`(90일, `is_backfill=true`, 알림 없음, 소프트 상한 시 `paused_cap` 후 재개), 항목별 한 트랜잭션 영속화(`filing` `ON CONFLICT DO NOTHING`, 알림 자격이면 `alert` 행). `onAlertCreated` 이음새는 M2에서는 연결되지 않았고 M4에서 Slack 아웃박스 훅이 `poll.run`에 연결되었다(요약 enqueue는 M5에서 `composeAlertHooks`로 추가). `rcept_dt`는 API 값을 신뢰하고 정렬은 자체 수행(ADR-016). `total_count`가 페이징 중 바뀌면 1페이지 재조회. 회사별 재시도 ≤3회, 다른 회사 계속.
- 스케줄러 tick(`src/worker/scheduler.ts`): `clearExpiredDartHalt`(ADR-022), Slack 정리 스윕(M4, halt 중에도 실행), 슬롯 도래 시 `poll.run`, `master.sync` 자동, 시장 구분 일괄 갱신, 멈춘 백필 재개(최근 dead/failed가 있으면 15분 → 1시간 → 6시간 → 24시간 백오프).
- 시장 구분 일괄 갱신(`src/core/master/market-sync.ts`, ADR-025): Phase A `list.json` 시장 전체(`pblntf_ty=A`, 89→59→29일 창) → Phase B `company.json` 개별 조회(커서 `phaseBCursor`, 실행당 `MARKET_SYNC_MAX_COMPANY_CALLS`). `master.sync` 성공 후와 주기(`MARKET_SYNC_INTERVAL_DAYS`) 초과 시 enqueue, 폴링에 양보(priority −10), 소프트 상한/halt 존중. 상태는 `system_state['market_sync']`.

```mermaid
flowchart LR
  S[스케줄러 tick] -->|슬롯 도래| P[poll.run]
  S -->|주기 7일 / master.sync 성공 후| M[master.market_sync]
  A[관리자 POST market-sync] -->|enqueue 202| M
  M --> PA[Phase A: 시장 전체 list.json] --> PB[Phase B: company.json 커서]
  P --> DB[(Postgres: filing, alert)]
  PA --> DB2[(corp.corp_cls)]
  PB --> DB2
```

### 읽기 모델

- RSC 페이지가 `src/server/queries/*`를 직접 호출(M2: `/feed`는 `getFeed`, URL 필터는 `src/lib/feed-query.ts`, 비정규 URL은 정규 형태로 리다이렉트). 피드 정렬 `rcept_dt DESC, rcept_no DESC`, 페이지당 50건, 오프셋 페이지네이션.
- 피드는 기본으로 활성 관심 회사만 표시하고 `former=1`이면 종료된 회사("이전 관심 회사", `isFormer`)를 포함한다. 역할 필터는 없다(2026-12-03).
- 알림함(M4, `/`): `getAlerts`는 이전 관심 회사의 알림을 **항상 포함**하고(사용자 결정 D7) `created_at DESC, id DESC` 50건씩 보여준다. 읽음 상태는 단일 전역 상태이며 관리자에게만 보인다(D3): 서버가 `includeReadState=false`면 `readAt`/`unreadCount`를 `null`로 만들고 `?unread=1`을 무시한다. 헤더 배지 개수(`getUnreadCount`)는 읽지 않은 알림 **전체**이고(이전의 "현재 활성 회원의 미읽음 알림" 문장은 대체됨, [ADR-041](DECISIONS.md)) 관리자에게만 렌더링되며 60초마다 `GET /api/admin/alerts/unread-count`를 폴링한다(숨김 탭 중지, 401이면 중지).
- 공시 상세(M4, `/filings/[rceptNo]`): 저장된 모든 공시에 대해 회사, 카테고리, 제목, 접수일, 제출인, 정정 원공시 링크, DART 링크, 알림 상태를 보여준다. 요약 섹션은 M5까지 숨긴다(D6). 관리자가 읽지 않은 알림의 상세를 열면 클라이언트가 읽음 POST를 한 번 보낸다(`MarkReadOnView`, RSC 부작용이 아니라 링크 prefetch가 읽음 처리하지 않는다).
- 날짜 표시는 `src/lib/kst-format.ts`(`Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul'})`)로 통일.

### M6 구조 변경 (2026-12-10)

- **상태 읽기 모델의 공개 범위 분리**([ADR-047](DECISIONS.md)): `getStatus`/`getBanners`는 `{ includeAdminDetails }`를 받으며 기본값이 방문자 형태다. 방문자에게 항목별 진단(`dartMessage`, 회사별 오류 코드/라벨, Slack `recentIssues`)을 쿼리 계층에서 비워 RSC 페이로드에도 새지 않게 한다. 클라이언트 컴포넌트(`AdminStatusActions`)는 스칼라 props만 받는다. `src/app/layout.tsx`는 `session.isAdmin`을 `getBanners`에 넘겨 배너 공개 범위(`BANNER_AUDIENCE`)를 적용한다.
- **`poll_stale` 계산**([ADR-048](DECISIONS.md)): 순수 함수를 `src/core/shared/poll-schedule.ts`에 두고(웹이 `core/ingestion`을 임포트할 수 없다는 정적 가드 때문) `src/core/ingestion/schedule.ts`가 재수출한다. 배너 쿼리는 활성 회원 집계 하나(활성 여부, 백필 완료 대상, 마지막 성공, 가장 이른 백필 완료, 전체 마지막 성공)로 합쳐 페이지당 4개다.
- **웹 쓰기 모듈 `src/server/system.ts`**(`server-only`, `src/server/alerts.ts`와 같은 모양): `enqueueManualPoll`, `clearConfigErrorHalt`가 각각 한 트랜잭션에서 DB만 쓴다(`system_state`, `jobs`, `admin_audit_log`). 웹은 `src/core/opendart/**`를 임포트할 수 없으므로 중단 상태는 `src/db/schema/ops`의 `systemState`, `parseDartHaltValue`, `isDartHaltActive`로 직접 읽는다. 외부 호출 없음. 라우트: `src/app/api/admin/poll/run-now/route.ts`, `src/app/api/admin/system/clear-halt/route.ts`([ADR-049](DECISIONS.md)). 워커는 변경 없이 수동 `poll.run`을 처리하며 수동 실행은 예정 슬롯을 소비하지 않는다.
- **뷰어 창**([ADR-050](DECISIONS.md)): `getSource`가 길이만 먼저 읽고(`src/server/queries/source-window.ts`의 순수 `computeParagraphWindow`) 창 범위의 텍스트만 읽는다. `generateMetadata`는 `getSourceTitle`을 사용한다.
- **하드닝**([ADR-051](DECISIONS.md)): 스윕은 잠금 순서가 고정된 트랜잭션(`llm_call` → `filing_summary`, `filing_document` → `filing_summary`), `persistExtraction`은 `FOR UPDATE` + 상태 재확인, 추출기는 스트리밍 문단 예산, `loadSource`는 누적 길이 접두 읽기(이슈 #50: 좁은 행에서 누적 합을 계산하고 선택된 문단의 `text`만 PK로 읽음), `createHandlers`는 `summary`만 있고 `llm`이 없으면 부팅 시 실패, `getAlerts`는 `REPEATABLE READ READ ONLY` 스냅샷(이슈 #50: 알림 목록은 `ALERT_ITEM_COLUMNS`의 상수 `has_alert`를 쓰고 피드/상세는 `EXISTS` 유지), `/settings`는 `getMasterMarketStatus`로 마스터/시장 필드만 조회.
- **인덱스**([ADR-052](DECISIONS.md)): 마이그레이션 `0006`(`jobs_dedupe_key_terminal_idx`, `alert_created_id_idx`, [데이터 모델](DATA_MODEL.md)).
- **화면 간 감사 스위트**: Playwright 교차 스펙(`a11y`, `responsive`, `auth-mutations`, `key-leak`, `xss`)과 공유 헬퍼 `tests/e2e/support/audit.ts`. E2E 웹 서버는 워커 전용 키(`OPENDART_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `SLACK_WEBHOOK_URL`)에 합성 센티널을 주입하고 번들/응답에서 스캔한다([테스트 전략](TESTING.md)).

## 레이어 구조와 컨벤션

- `src/core/**`: 도메인(서버 전용). `src/app`, `src/components`, `src/server`를 import하면 안 됨.
- `src/db/**`: Drizzle 스키마/클라이언트. `src/lib/**`는 `src/core`, `src/db`를 import하면 안 됨.
- `src/components`, `src/app`(api 제외)은 `src/server/queries`, `src/server/auth/session`(getSession), `src/server/contracts`, `src/lib`만 import 가능. ESLint `no-restricted-imports`로 강제(M1 구현).
- 변경은 Route Handler만 사용(Server Action 미사용): 실제 401/403 상태 코드와 안정적인 JSON 계약.
- 모든 HTTP 클라이언트는 `fetch`를 주입받음(테스트에서 가짜 fetch 교체). 시계/sleep도 주입.
- 오류 본문 공통 형식: `{ "error": { "code": string, "message": string }}`(메시지는 한국어). 입력/응답/LLM 출력은 zod로 검증.
- 로깅: 자체 JSON 로거(`src/core/shared/logger.ts`)에 비밀값 마스킹을 한 곳에 집중(AC30). `react/no-danger: error`로 XSS 방지.
- 마이그레이션: SQL을 `drizzle/`에 커밋, 전진 전용, 이후 변경은 expand → migrate → contract.
- Phase 확장: Phase 2는 `document_chunk`/`qa_*` 테이블과 pgvector 활성화, 제네릭 `citation` 재사용. Phase 3은 `fin_raw_statement` + `fin.normalize` 큐와 선택적 Python 워커. Phase 4는 `ownership_report`와 DS004/DS002 클라이언트 메서드. 대체됨 (2026-12-17, [지분·주주 데이터 적재](#지분주주-데이터-적재-p4-m1-2026-12-17-adr-120--adr-123)): ~~`ownership_report`~~ 실제 테이블은 `own_*` 7개이고 클라이언트 메서드는 `getMajorStock`·`getMajorHolders`·`getMajorHolderChanges`·`getStockTotals`다.

### 작업 큐(jobs) 프로토콜 (M0 구현)

- `attempts`는 claim마다 증가하는 per-claim 펜싱 토큰이다. `extendLease`, `complete`, `fail`은 `workerId`와 `attempt`를 모두 요구하며 일치하지 않으면 거부된다(lease를 잃은 워커의 늦은 쓰기 방지).
- reaper는 유예 30초를 둔다: `locked_until < now − grace`인 `running` job만 회수한다. 소비자(워커)는 NTP로 동기화된 시계를 사용해야 한다.
- heartbeat 주기(`heartbeatMs`)는 주입 가능하다(테스트용).
- 보존 정책: 성공 job 14일, 실패/dead job 60일(`JOB_RETENTION_SUCCEEDED_DAYS`, `JOB_RETENTION_FAILED_DAYS`). 스케줄러 tick(30초)마다 최대 1000건씩 배치 삭제한다.
- 백필 dedupe 키는 `backfill:<memberId>`이다. M1의 백필 핸들러는 `memberId`가 더 이상 활성 회원이 아니면 아무 작업도 하지 않아야(no-op) 한다.
- 양보(P2-M2, [ADR-060](DECISIONS.md)): 핸들러가 `YIELD_JOB`을 반환하면 `yieldJob`이 같은 임대 펜싱으로 작업을 `queued`로 되돌리고 `max_attempts`를 1 올린다(실패 예산을 쓰지 않고 dedupe가 유지됨). `failureOrdinal`은 양보를 뺀 실패 순번을 구한다. `report.index`만 이 순번으로 백오프를 정한다.
- 인덱스는 [데이터 모델](DATA_MODEL.md) 참고.

### OpenDART 클라이언트 코어 (M1 구현, 워커 전용)

`src/core/opendart/{client,status-codes,guard,ledger,retry,types,mask}.ts`. `fetch`/시계/sleep 주입. 모든 호출은 guard(`dart_halt` 확인 + `backfill`/`document` 소프트 상한)를 통과하고 HTTP 시도마다 `api_call_ledger` 1행을 기록한다(용도는 코드에서 검증). `900`/5xx/네트워크 오류는 `DART_MAX_RETRIES`까지 재시도. 키는 `crtfc_key=***`로 마스킹. ZIP 매직이 아닌 응답은 XML/JSON 상태로 파싱. `clearExpiredDartHalt`는 M2에서 스케줄러 tick에 연결되었다. 원장 purpose `market_sync`는 소프트 상한이 백필/문서와 같이 차단한다.

### 회사 마스터와 워크스페이스 (M1 구현)

- `master.sync` 작업(워커 `dart` 레인): corpCode ZIP(fflate) → CORPCODE.xml SAX 파싱(htmlparser2) → sha256이 직전 성공과 같으면 건너뜀, 아니면 1,000건 배치 upsert(`IS DISTINCT FROM`), 삭제 없음. 1시간 넘게 `running`인 행은 `abandoned`로 실패 처리.
- 검색(`src/core/master/search.ts`): 이름 ILIKE(trigram) + 6자 영숫자 종목코드 정확 일치, 최대 20건. 쿼리 계획 테스트로 trigram/`stock_code` 인덱스 사용 확인.
- 워크스페이스(`src/core/workspace/service.ts`, 2026-12-03 ADR-033): `pg_advisory_xact_lock(hashtext('workspace'))` 하에서 `addCompany`/`removeCompany`/`setLargeHoldingAlert`를 수행한다. 추가 검사 순서는 회사 존재(404) → 이미 활성(409 `already_watched`) → 활성 수 ≥ `MAX_WATCHED_COMPANIES`(11, 409 `watchlist_limit_reached`) → 삽입 + `backfill.company`를 `backfill:<memberId>` dedupe로 enqueue(같은 트랜잭션). 한도는 추가 시에만 검사하고 기존 행은 줄이지 않는다. 설정 변경은 값이 바뀔 때만 쓰고 `workspace.large_holding_alert_set`을 로깅(멱등). 로그 이벤트: `workspace.company_added`, `workspace.company_removed`. 폴링 대상은 활성 + 백필 완료 회사를 `effective_from, id` 순으로 조회한다. (이전의 우리 회사 교체/경쟁사 규칙은 대체됨)
- 데모 시드(`demo-seed.ts`): 상장사 중 정확한 이름으로 해석한 6개 동등 회사(엘앤에프, 에코프로비엠, 포스코퓨처엠, 코스모신소재, 에코프로, LG화학), 모두 기본값(대량보유 알림 꺼짐).

### 보안 구현 메모 (M0)

- 관리자 비밀번호 해시 형식: `scrypt:N:r:p:salt:hash`(salt/hash는 base64url). 기본값 N=2^17, r=8, p=1. 형식 파싱과 경계 검사는 공유 모듈 `src/core/shared/scrypt-format.ts`에 있다.
- `esbuild` 취약점 GHSA-67mh-4wv8-2f99는 pnpm override로 처리했고 `pnpm audit`는 깨끗하다.
- 로거는 `isSensitiveKey`로 비밀 키 필드를 마스킹한다. 사용량 토큰 카운터(input/output tokens)는 마스킹 대상이 아니다.

### UI 알림 규약 (M2)

사용자 동작 결과는 `src/components/ui/ResultDialog.tsx`(네이티브 `<dialog>`)로 표시한다(ADR-029). 인라인은 로그인 오류, 배너, 빈 상태, 페이지 알림에만 쓴다.

## 외부 연동 경계

| 서비스    | 호출 방식                                                                                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenDART  | 워커의 `src/core/opendart` 클라이언트만 사용. 호출 전 가드(halt + soft cap) 통과, 시도마다 `api_call_ledger` 1행(키는 저장하지 않음). P3-M1: `fnlttMultiAcnt.json`(`getMultiAccounts`, 목적 `fin_bulk`, 소프트 상한 대상, 응답 상한 10 MiB, 파라미터는 호출 전 검증). P3-M3: `fnlttSinglAcntAll.json`(`getFullStatement`, 목적 `fin_full`, 소프트 상한 대상, 단일 회사 호출이라 원장에 `corp_code` 기록, 응답 상한 10 MiB, HTML-200은 `DartUnparseableResponseError`, 호출 전 `fs_div` 등 파라미터 검증) |
| LLM(M3 설정/연결 테스트) | `src/core/llm/*`(워커 전용): Anthropic/OpenAI는 SDK에 `fetch`, 명시적 `baseURL`, `maxRetries: 0`, 타임아웃 30초를 주입. Ollama는 주입된 `fetch`로 `/api/tags`, `/api/show`, `/api/chat`을 호출(`redirect: 'error'`, 응답 크기 상한). 벤더 오류 본문은 저장하지 않고 고정 코드만 저장 |
| LLM(요약, M5)       | `src/core/summaries/provider.ts` 인터페이스: `generateSummary(req) → {json, modelUsed, stopReason, usage}`. 어댑터 anthropic/openai/ollama/mock. SDK `maxRetries: 0` |
| 임베딩(P2-M2) | `src/core/llm/embed-ollama.ts`(워커 전용): 주입된 `fetch`로 `POST {OLLAMA_BASE_URL}/api/embed`(`redirect: 'error'`, 요청당 60초, 응답 2 MiB 상한, 입력 1–16개, `truncate: true`, `keep_alive: '5m'`). 개수·차원(1024)·유한값·float4 범위를 검증하고 위반은 `embedding_invalid_response`. `llm_call`에 기록하지 않는다(ADR-062) |
| Q&A 생성(P2-M3) | 워커의 `src/core/qa/answer.ts`만 호출: 질문 임베딩은 위 임베딩 클라이언트(`OLLAMA_EMBED_MODEL`), 답변 생성은 요약과 같은 제공자 중립 `StructuredGenerateFn`(스키마 이름 `report_qa`, 도구·함수 없음). 호출 전에 `llm_call`을 `pending`으로 기록하고 질문당 최대 1회, 자동 재시도 없음. 제공자 오류 문구는 저장·로그하지 않고 고정 코드만 쓴다 |
| Slack     | `SLACK_WEBHOOK_URL`이 있을 때만. 워커의 `src/core/notifications`만 호출(주입된 `fetch`, `redirect:'manual'`, 10초 타임아웃, 응답 본문 1 KiB 상한). 없으면 delivery는 `skipped`/`webhook_unset` |
| DART 뷰어 | 링크만 제공(`DART_VIEWER_URL_TEMPLATE`)                                                                                                                              |

P4-M1 OpenDART 지분 호출: 목적 `ownership`(소프트 상한 대상), 응답 상한 10 MiB, 파라미터 `corp_code`(DS002는 `bsns_year`·`reprt_code` 추가). DS002 세 엔드포인트에서만 5xx이면서 JSON 본문에 `resultCode`가 있는 비표준 503을 `DartHttpError(retryable:false, errorClass:'dart_db_error')`로 바꿔 재시도하지 않는다([ADR-118](DECISIONS.md), `reprt_code` 허용 목록으로 호출 전에 막는다).

OpenDART 상태 코드 처리:

| 코드                    | 처리                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| `000`                   | 정상                                                                                                          |
| `013`                   | 성공, 빈 목록(AC13)                                                                                           |
| `014`                   | 문서 없음(NotFound)                                                                                           |
| `020`                   | `dart_halt{rate_limited}`, `now` 이후 처음 도래하는 KST `DART_QUOTA_RESET_HOUR_KST`:00 + 5분까지 모든 호출 거부(AC14, ADR-022)         |
| `800`                   | `maintenance` halt, 10분 후 재개(AC15, ADR-022)                                                               |
| `010`/`011`/`012`/`901` | `config_error` halt(만료 없음), 배너 "OpenDART 인증키 설정 오류 — 관리자 확인 필요", 메시지에 키 미포함(AC16) |
| `021`/`100`/`101`       | 해당 회사의 재시도 불가 요청 오류                                                                             |
| `900`/5xx/네트워크      | 재시도 가능                                                                                                   |

소프트 상한(`DART_DAILY_SOFT_CAP`)은 오늘 KST 일자의 원장 전체 용도 합계를 기준으로 `backfill`과 `document` 용도만 차단한다. 폴링은 `020`까지 계속된다(AC18).

대체됨 (2026-12-09, [ADR-045](DECISIONS.md)): ~~Anthropic 어댑터 요청 형태: `client.beta.messages.stream`, `model`=`ANTHROPIC_MODEL`, 단일 user 메시지(assistant prefill 금지), `output_config: { effort, format: json_schema }`, `betas: ["server-side-fallback-2026-07-01"]`, `fallbacks: "default"`; `thinking:{type:"disabled"}`와 `budget_tokens`는 보내지 않음; `stop_reason === "refusal"`을 먼저 확인한 뒤 `max_tokens`, 그다음 텍스트 블록 파싱. 이 조합은 스파이크 S5로 확인 필요. OpenAI는 Responses API(`text.format` strict json_schema), Ollama는 `/api/chat`(`stream:false`, `format`, `options.num_ctx`).~~

M5 구현 요청 형태([ADR-045](DECISIONS.md)): Anthropic은 GA `client.messages.create` 비스트리밍 + `output_config: { effort, format: json_schema }`이며 서버 폴백 베타(`betas`, `fallbacks`)는 `ANTHROPIC_SERVER_FALLBACKS=true`일 때만 `client.beta.messages.create`로 쓴다(기본 false). OpenAI는 Responses API 엄격 JSON 스키마 + `store:false`, Ollama는 `/api/chat`(`stream:false`, `think:false`, `format`, `options.num_ctx/num_predict/temperature:0`). 세 요청 모두 도구가 없다. Anthropic/OpenAI의 실제 형태는 아직 실호출로 검증하지 않았다.

## 배포 구조

대체됨 (2026-12-17, [ADR-129](DECISIONS.md)): ~~미확정. 같은 이미지에서 `next start`와 `node dist/worker.js`를 실행하는 구조를 염두에 두었으나 검증되지 않았다.~~ 이슈 #120에서 로컬 Docker Compose 배포를 구현했다. 공개 호스팅·운영 배포는 여전히 정하지 않았다.

### 로컬 Docker Compose 배포 (이슈 #120, 2026-12-17, [ADR-129](DECISIONS.md))

`docker compose up -d` 하나로 DB, 마이그레이션, 웹, 워커가 시작된다. 기록: [기능 기록](features/2026-12-17-local-docker-deploy.md).

```mermaid
flowchart LR
  user[브라우저 127.0.0.1:3000] --> web
  subgraph compose[Docker Compose 프로젝트]
    db[(db: pgvector/pgvector:pg17<br/>볼륨 dart_api_pgdata)]
    migrate[migrate: node dist/migrate.js --guard<br/>일회성]
    web[web: Next.js standalone]
    worker[worker: node dist/worker.js]
  end
  migrate -->|db healthy 뒤| db
  web -->|migrate 성공 뒤| db
  worker -->|migrate 성공 뒤| db
  worker -->|host.docker.internal:11434| ollama[호스트 Ollama]
  worker -->|HTTPS| ext[OpenDART / LLM / Slack]
```

- 서비스와 시작 순서: `db`(healthy) → `migrate`(종료 코드 0, `restart: "no"`) → `web`·`worker`. 개발용 `docker compose up -d db`는 여전히 DB만 시작하고 포트 54339, `docker/initdb`, 테스트 DB는 그대로다.
- 이미지: `Dockerfile` 하나(다단계)에서 `web`(Next.js standalone, `node server.js`, `HOSTNAME=0.0.0.0`)과 `worker`(prod `node_modules`, `dist/`, `drizzle/`; `migrate`와 `hash-password` 도구도 이 이미지에서 실행) 두 대상을 만든다. 기반 `node:24-bookworm-slim`은 다이제스트로 고정. 비루트 `node` 사용자, `ARG`·비밀 값 없음. 이미지 이름은 `dart-api-web:${DART_IMAGE_TAG:-local}`, `dart-api-worker:${DART_IMAGE_TAG:-local}`.
- 빌드 토글: standalone 출력은 `DART_NEXT_STANDALONE=1`일 때만이다. `pnpm dev`·`pnpm build`·E2E(`next start`)는 그대로다.
- 네트워크: 웹만 `127.0.0.1:${DART_WEB_PORT:-3000}`에 게시한다(워커·마이그레이션은 포트 없음). 컨테이너 안 DB 주소는 `db:5432`로 compose가 덮어쓴다. `APP_BASE_URL`은 `http://127.0.0.1:${DART_WEB_PORT:-3000}`로 고정해 같은 출처 검사와 Slack 링크가 맞는다(그래서 `localhost`로 열면 로그인이 403이다).
- 비밀 값: 이미지에 들어가지 않는다. 실행 시 필수 `env_file`(`${DART_ENV_FILE:-.env}`)에서 읽는다. 호스트의 모든 `docker compose` 명령(`up -d db` 포함)에 이 파일이 필요하다.
- 헬스체크: 웹은 `GET /api/health`([API](API.md)), 워커는 `WORKER_HEARTBEAT_FILE`(`/tmp/dart-worker-heartbeat`)의 mtime이 300초 이내인지 본다. 헬스체크는 참고용이고 복구는 `restart: unless-stopped`가 한다. 워커는 `stop_grace_period: 40s`(워커 종료 유예 25초 이상).
- Ollama: compose 밖 호스트 네이티브를 쓰며 `DART_OLLAMA_BASE_URL`(기본 `http://host.docker.internal:11434`)로 연결한다. Linux에서는 Ollama가 도커 브리지에서 닿아야 한다(미검증).
- 보호된 마이그레이션: [ADR-129](DECISIONS.md). 빈 DB는 자동 적용, 최신이면 무동작, 데이터가 있는 DB에 미적용 마이그레이션이 있거나 DB가 이미지 저널보다 앞서 있으면 종료 코드 3으로 거부한다. 웹·워커는 `migrate` 성공 뒤에만 시작한다.
- 공존 규칙: 같은 DB 볼륨(`dart_api_pgdata`)을 쓰므로 `pnpm dev`·`pnpm dev:worker`와 배포 `web`·`worker`는 한 번에 하나만 실행한다. `docker compose down -v`는 금지한다.
- 요청 경로 검증: `src/proxy.ts`는 깨진 퍼센트 인코딩 경로를 보안 헤더를 붙인 평문 400으로 거절한다(렌더링 전).

## 미해결 질문

- 운영 배포 방식과 공개 호스팅 여부(이용약관 G10 확인 결과에 의존).
