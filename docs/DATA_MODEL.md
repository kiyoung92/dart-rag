# 데이터 모델

최종 수정: 2026-12-10

상태: 2026-12-10 P2-M1로 마이그레이션 `0007_p2_reports` 추가(`vector` 확장 생성, `report`·`report_discovery_state` 테이블, `filing.origin` 열). 2026-12-10 M6로 마이그레이션 `0006_m6_indexes` 추가(인덱스만: `jobs_dedupe_key_terminal_idx`, `alert_created_id_idx`, `alert_created_idx` 대체). 2026-12-03 하드닝 배치로 마이그레이션 `0005_audit_rate_limit` 추가(`admin_audit_log`, `rate_limit_bucket`, [ADR-034](DECISIONS.md), [ADR-035](DECISIONS.md)). 2026-12-03 관심 회사 전환으로 마이그레이션 `0004_watchlist` 추가(`workspace_member.large_holding_alert` 추가, `role`/`role_at_detection` 삭제, [ADR-033](DECISIONS.md)). M3에서 마이그레이션 `0003_llm_settings` 추가(`llm_settings`, `llm_provider_config` 2개 테이블 + `system_state` 키 `llm_ollama_models`). M2는 마이그레이션 없음. M1에서 전체 Phase 1 스키마(`drizzle/0002_phase1_schema.sql`, 20개 테이블 + M0의 `jobs`) 구현 완료. 아래 제약/인덱스는 구현 기준이며 계획과의 차이는 [ADR-019](DECISIONS.md)에 기록했다. 모든 테이블은 M1에서 일괄 생성한다(ADR-010; M3의 LLM 설정 테이블 2개 제외). 모든 타임스탬프는 UTC `timestamptz`, 영업일 날짜는 KST 기준 `date`. LLM 설정 테이블은 ER 다이어그램에 관계가 없다(독립 테이블).

## ER 다이어그램

```mermaid
erDiagram
  corp ||--o{ workspace_member : "corp_code"
  corp ||--o{ filing : "corp_code"
  filing ||--o| alert : "rcept_no UNIQUE"
  alert ||--o{ notification_delivery : "alert_id"
  filing ||--o| filing_document : "rcept_no"
  filing_document ||--o{ document_file : "rcept_no"
  document_file ||--o{ document_paragraph : "rcept_no,file_name"
  filing ||--o| filing_summary : "rcept_no UNIQUE"
  filing_summary ||--o{ summary_bullet : "summary_id"
  summary_bullet ||--o{ citation : "owner_type,owner_id"
  poll_run ||--o{ poll_company_run : "poll_run_id"
  corp ||--o| company_poll_state : "corp_code"
```

## 엔티티

### 회사/워크스페이스

- `corp`: `corp_code char(8) PK`, `corp_name`, `corp_name_eng`, `stock_code char(6) null`(영숫자 6자, 예: `0001A0`; 공백은 null, ADR-013), `corp_cls char(1) null`(`Y/K/N/E`; corpCode.xml에 시장 정보가 없어 M2에서 폴링/백필의 `list.json` 항목과 `master.market_sync` 배치(ADR-025)로 채움, `IS DISTINCT FROM` 갱신), `modify_date date`, `first_seen_at`, `last_seen_at`(의미: **마지막으로 변경된 시각**, ADR-019). 체크: `corp_corp_code_chk`(`^[0-9]{8}$`), `corp_stock_code_chk`(null 또는 `^[0-9A-Z]{6}$`), `corp_corp_cls_chk`. 인덱스: `corp_stock_code_idx`(btree), `corp_name_trgm_idx`(GIN `corp_name gin_trgm_ops`). 검색: 이름 `ILIKE '%q%'`(trigram), 6자 영숫자이면 `stock_code` 대소문자 무시 정확 일치를 OR로 추가, 정확 일치 > 접두 > 포함 순, 상장사 우선, 최대 20건.
- `corp_master_sync`: `id`, `started_at`, `finished_at`, `status`(체크 `running/success/skipped/failed`), `source_sha256`, `rows_total`, `inserted`, `updated`, `error_code`. 멱등(AC2): 직전 성공 sha256과 같으면 건너뛰고, 아니면 1,000건 배치 `ON CONFLICT (corp_code) DO UPDATE ... WHERE (cols) IS DISTINCT FROM (excluded cols)`. 파일에서 사라진 회사도 삭제하지 않는다. 1시간 넘게 `running`인 행은 다음 동기화 시작 시 `failed`(`error_code='abandoned'`)로 표시한다. 인덱스 `corp_master_sync_status_started_idx`.
- `workspace_member`(관심 회사 멤버십, 2026-12-03 `0004` 이후): `id`, `corp_code`(FK corp), `large_holding_alert boolean NOT NULL DEFAULT false`(5% 대량보유 알림 설정, 멤버십 행에 저장. 제외 후 재추가하면 새 행이라 기본값으로 초기화), `effective_from`, `effective_to null`, `backfill_status`(`pending`,`running`,`done`,`paused_cap`), `backfill_completed_at`, `created_by`. 역할(`role`) 컬럼은 없다. 제약:
  - 부분 유니크 `workspace_member_active_corp_uq`: `(corp_code) WHERE effective_to IS NULL` (같은 회사 중복 활성 금지)
  - 체크 `workspace_member_effective_range_chk`: `effective_to IS NULL OR effective_to >= effective_from`(계획은 `>`, ADR-019), `workspace_member_backfill_status_chk`
  - 인덱스 `workspace_member_corp_idx`: `(corp_code, effective_from)`. "t 시점에 활성" 조회는 반개구간 `effective_from <= t AND (effective_to IS NULL OR t < effective_to)`.
  - FK `corp_code → corp`(NO ACTION)
  - "활성 관심 회사 ≤11"은 `pg_advisory_xact_lock(hashtext('workspace'))` 하의 서비스 트랜잭션에서 **추가 시에만** 강제(AC3, `MAX_WATCHED_COMPANIES`). 기존 행은 자동으로 줄이지 않는다. 이력은 삭제하지 않고 `effective_to`로 종료.
  - 삭제된 객체(`0004`): 컬럼 `role`, 체크 `workspace_member_role_chk`, 부분 유니크 `workspace_member_active_our_uq`(대체됨, ADR-019 항목).

### 공시/알림

- `filing`(`rcept_dt`는 API 값을 사용하며 `rcept_no`에서 유도하지 않음 — ADR-016; `corp_cls`는 `list.json`/`company.json`에서 취득 — ADR-013): `rcept_no char(14) PK`(체크 `filing_rcept_no_chk` `^[0-9]{14}$`), `corp_code`(체크 8자리 숫자; **corp FK 없음**, ADR-019), `corp_name`, `stock_code char(6) null`(corp와 같은 체크; 수집 시 공백은 NULL로 정규화해야 함), `corp_cls`(체크 `Y/K/N/E`), `report_nm`(원문), `report_nm_detail text null`(패딩 뒤 자유 텍스트 접미, ADR-014), `base_report_nm`, `prefixes text[]`, `is_amendment bool`, `original_rcept_no null`(휴리스틱, 값이 있으면 14자리 숫자 체크), `category text`, `classifier_version`, `flr_nm`, `rcept_dt date`, `rm`, `is_backfill bool`, `first_seen_at`, `first_seen_poll_run_id`(FK `poll_run`, ON DELETE SET NULL), `raw jsonb`, `origin text NOT NULL DEFAULT 'list'`(`0007`, 체크 `filing_origin_chk` `origin IN ('list','report_discovery')`). 인덱스: `filing_feed_idx` `(rcept_dt DESC, rcept_no DESC)`, `filing_corp_feed_idx` `(corp_code, rcept_dt DESC, rcept_no DESC)`, `filing_corp_base_nm_idx` `(corp_code, base_report_nm, rcept_no)`, `filing_category_idx` `(category)`, `filing_first_seen_poll_run_idx` `(first_seen_poll_run_id)`. 피드 쿼리는 `corp`에 LEFT JOIN하거나 `filing.corp_name`을 사용한다.
  - `origin`(P2-M1): `list`는 Phase 1 수집(폴링·백필)이 목록에서 본 공시, `report_discovery`는 사업보고서 탐색(`report.discover`)만 넣은 숨은 공시다. **피드 불변식: 공시는 Phase 1 수집이 목록에서 본 경우에만 /feed에 보인다.** `getFeed`의 조건과 `getFeedCompanies`의 `filing_count`가 `f.origin = 'list'`로 거른다. 숨은 행은 `is_backfill = true`로 저장되어 알림이 없고, 상세·원문 화면은 rcept_no 조회라 그대로 열린다. 승격: 폴링·백필이 같은 rcept_no를 저장하려다 충돌하면 같은 트랜잭션에서 `origin='list'`, `is_backfill`=이번 수집 값, `first_seen_poll_run_id`=비어 있을 때만 채움으로 바꾼다(`first_seen_at` 유지, 알림 없음, `inserted:false`). 탐색은 사업보고서(`periodic_report`, 알림 비대상)만 넣으므로 승격이 알림을 놓치지 않는다.
- `alert`: `id`, `rcept_no UNIQUE`(FK filing, AC7), `corp_code`, `category`, `created_at`, `read_at null`(워크스페이스 단위 읽음 상태, M4에서 사용 시작: 단일 전역 읽음 상태로 관리자에게만 보인다. `markAlertRead`는 `COALESCE(read_at, now)`로 최초 읽은 시각을 유지하고, `markAllAlertsRead`는 `WHERE read_at IS NULL [AND id <= upToId]`로 갱신한다. 방문자 응답에서는 서버가 `readAt`을 `null`로 만든다). `role_at_detection` 컬럼과 체크 `alert_role_chk`는 `0004`에서 삭제되었다(감지 시점 역할 기록 없음). 알림 생성 자격은 처리 시점의 멤버십 `large_holding_alert`로 판정하며 기존 알림은 재평가하지 않는다. 인덱스 `alert_rcept_no_uq`(유니크), `alert_created_id_idx` `(created_at DESC NULLS FIRST, id DESC NULLS FIRST)`(`0006`부터. 기존 `alert_created_idx`는 `NULLS LAST`라 `ORDER BY created_at DESC`에 쓰이지 못해 대체됨), `alert_unread_idx` `(created_at DESC) WHERE read_at IS NULL`(ADR-019), `alert_corp_idx`. FK `rcept_no → filing`.
- `notification_delivery`: `id`, `alert_id`, `channel`(`slack`), `status`(`pending`,`sending`,`sent`,`failed`,`unknown`,`skipped`), `attempts`, `last_error`, `sent_at`. `UNIQUE (alert_id, channel)`(`notification_delivery_alert_channel_uq`). 체크: `channel='slack'`, status 집합. FK `alert_id → alert` ON DELETE CASCADE.
  - M4 상태 기계(마이그레이션 없음, 코드 수준, [ADR-040](DECISIONS.md)): 행은 새 알림과 같은 트랜잭션에서만 생긴다(`pending`, `attempts=0`, `created_at=updated_at=알림 created_at`. 웹훅이 없으면 `skipped`/`webhook_unset`). M4 이전 알림에는 행이 없고 만들어지지도 않는다. 전이: `pending → sending`(`attempts+1`, POST 전에 커밋) → `sent` | `pending`(재시도 가능한 확정 실패, 예산 `1 + SLACK_MAX_RETRIES` 이내) | `failed`(영구 4xx 또는 예산 소진, 종결) | `unknown`(모호한 실패나 `sending` 재진입, 다시 보내지 않음). `sent`, `failed`, `unknown`, `skipped`는 종결 상태이며 `pending`만 전송할 수 있다. 전송 후 전이는 `WHERE id AND status='sending' AND attempts=n`으로 펜싱한다.
  - `last_error`는 고정 코드만 담는다: `http_<3자리>`, `http_<3자리>:<[a-z_]{1,40}>`(Slack 응답 토큰), `network:<[A-Z0-9_]{1,40}>`(코드를 알 수 없으면 `network:UNKNOWN`), `timeout`, `aborted`, `lease_expired`, `job_exhausted`, `retries_exhausted`, `webhook_unset`. URL, 원시 오류 메시지, 응답 본문은 저장하지 않는다. 재시도 예산이 소진되면 `last_error`가 `retries_exhausted`로 **덮어쓰여** 마지막 HTTP/네트워크 코드는 경고 로그 `slack.delivery_last_error`에만 남는다(수용).
  - 인덱스는 PK와 `(alert_id, channel)` 유니크뿐이다. 정리 스윕(30초 tick마다)과 상태 페이지 집계는 작은 테이블 전체 스캔이며, 행이 크게 늘면 M6에서 `(updated_at) WHERE status IN ('pending','sending')` 부분 인덱스를 검토한다(DB 리뷰 LOW).

### 폴링 상태

- `poll_run`: `id`, `kind`(`scheduled`,`manual`,`backfill`), `slot_start`, `started_at`, `finished_at`, `status`(`running`,`success`,`partial`,`halted`,`maintenance`,`failed`; 체크 `poll_run_kind_chk`, `poll_run_status_chk`). 인덱스 `poll_run_started_idx`.
- `poll_company_run`: `poll_run_id`, `corp_code`, `status`, `pages`, `items_seen`, `items_new`, `attempts`, `error_class`, `dart_status`. PK `(poll_run_id, corp_code)`, FK `poll_run` ON DELETE CASCADE, 인덱스 `poll_company_run_corp_idx`.
- `company_poll_state`: `corp_code PK`, `last_success_at`, `last_attempt_at`, `last_error_class`, `consecutive_failures`, `last_dart_status`(마지막 OpenDART 상태 코드, M2부터 폴링이 기록). FK `corp_code → corp`. 폴링이 회사별로 갱신한다(013은 성공/빈 결과).

### 문서

- `filing_document`: `rcept_no PK`, `status`(`pending`,`fetched`,`not_found`,`extract_failed`,`deferred_cap`), `zip_sha256`, `zip_bytes bytea`(M6 결정 Q6: 영구 보관, `/status`에 `zip_bytes IS NOT NULL`인 행의 `zip_size` 합계와 개수를 표시, [ADR-051](DECISIONS.md)), `zip_size`, `fetched_at`, `not_found_attempts`, `extractor_version`, `error`. 체크: status 집합, `not_found_attempts >= 0`(ADR-015 백오프용). FK `rcept_no → filing`.
- `document_file`: `rcept_no`, `file_name`, `seq`, `encoding`, `text_sha256`, `char_count`. PK `(rcept_no, file_name)`, FK `filing_document` ON DELETE CASCADE.
- `document_paragraph`: `rcept_no`, `file_name`, `para_id`(예 `p00042`), `seq`, `kind`(`heading`,`para`,`table_row`), `text`(공백 정규화), `char_start`, `char_end`(파일 정규화 텍스트 기준), `section_path text[]`. PK `(rcept_no, file_name, para_id)`, 복합 FK `document_file` ON DELETE CASCADE, 체크 `kind` 집합과 `char_start >= 0 AND char_end >= char_start`. 같은 바이트와 `EXTRACTOR_VERSION`이면 `para_id`는 결정적.

### 사업보고서 (P2-M1, 마이그레이션 `0007`)

- `report`(색인 대상, 사업보고서 버전 1개당 1행): `id bigserial PK`(P2-M2 청크가 참조), `rcept_no char(14) NOT NULL`(유니크 `report_rcept_no_uq`, FK `filing_document(rcept_no)`, CASCADE 없음), `corp_code char(8)`(체크 `report_corp_code_chk` 8자리 숫자), `fiscal_period char(7)`(사업연도 말, 예 `2025.12`, 체크 `report_fiscal_period_chk` `^[0-9]{4}\.(0[1-9]|1[0-2])$`), `is_current boolean DEFAULT true`, `index_status text DEFAULT 'waiting_source'`(체크 `report_index_status_chk`: `waiting_source`,`queued`,`indexing`,`ready`,`failed`. P2-M1은 `waiting_source`·`queued`·`failed`만 쓰고 `indexing`·`ready`는 P2-M2용), `error_code text null`(고정 코드만: `DocumentErrorCode`와 추출·압축 해제 코드. DB CHECK 없음, `filing_document.error`와 같은 규칙), `discovered_at`, `updated_at`, `superseded_at null`. 부분 유니크 `report_current_uq` `(corp_code, fiscal_period) WHERE is_current`(회사·사업연도마다 현재 버전 1개, P2-2). 그 밖의 인덱스 없음(회사당 연 1행 규모).
  - 전이: 등록 시 원문 상태로 초기값을 정한다(`fetched` → `queued`, `not_found`/`extract_failed` → `failed` + `error_code`, 그 밖 `waiting_source`). `document.fetch`가 원문을 저장하면 `waiting_source → queued`, 원문 확정 실패면 `waiting_source → failed`. 소프트 상한·halt 보류는 `waiting_source` 유지. 정정 버전이 등록되면 이전 현재 버전은 `is_current=false`, `superseded_at` 설정(문단은 인용용으로 보존).
  - 불변식: P2-M2 색인기는 `is_current AND index_status='queued'`인 행만 고른다(대체된 이전 버전이 `queued`로 남아 있어도 색인하지 않는다).
  - 잠금 순서: `filing_document → filing_summary → report`.
- `report_discovery_state`(회사별 탐색 기록): `corp_code char(8) PK`(FK `corp`), `last_attempt_at`, `last_success_at`, `last_error_class`(`soft_cap`, `halted`, `partial_list`, DART `errorClass`, `internal_error`=예상하지 못한 비 DART 오류), `consecutive_failures integer DEFAULT 0`(체크 `>= 0`). 스케줄러 스윕이 트리거(성공 기록 없음, 재추가, 마지막 성공 이후 `origin='list'` 사업보고서)와 재시도 간격(15분/1시간/6시간/24시간)을 판단한다. 예상하지 못한 오류(`internal_error`, 오류는 그대로 전파되어 작업은 `failed`)는 연속 실패로 세어 간격이 늘어나고, 소프트 상한·halt와 취소(abort)는 연속 실패로 세지 않는다. 컬럼은 CHECK 없는 `text`다.
- `api_call_ledger.purpose`에 `report_discovery` 추가(코드 수준, DB CHECK 없음). 소프트 상한 대상이다. 보고서 원문 다운로드는 `document`로 기록한다.
- `vector` 확장은 `0007`에서 생성하지만 벡터 열은 아직 없다(청크·임베딩 테이블은 P2-M2).

### 요약/LLM

- `filing_summary`: `id`, `rcept_no UNIQUE`, `status`(`queued`,`waiting_source`,`generating`,`ready`,`no_source`,`validation_failed`,`cap_exceeded`,`failed`,`disabled`), `provider`, `model_requested`, `model_used`, `prompt_version`(`filing-summary@1`), `source_text_sha256`, `input_chars`, `truncated`, `output_raw jsonb`, `input_tokens`, `output_tokens`, `stop_reason`, `error_class`, `created_at`, `completed_at`. 체크: status 집합. 유니크 `filing_summary_rcept_no_uq`.
- `summary_bullet`: `id`, `summary_id`(FK ON DELETE CASCADE), `seq`, `text`. 유니크 `summary_bullet_summary_seq_uq` `(summary_id, seq)`.
- `citation`(제네릭): `id`, `owner_type`(`summary_bullet`; 이후 `qa_answer`), `owner_id`, `rcept_no`, `file_name`, `para_id`, `char_start`, `char_end`(문단 기준 상대), `quote`. 체크: `owner_type IN ('summary_bullet','qa_answer')`, `char_start >= 0 AND char_end >= char_start`. 인덱스 `citation_owner_idx`. 제네릭 소유자라 FK가 없으므로 재생성 시 인용을 명시적으로 삭제해야 한다(M4).
- `llm_call`: `id`, `called_at`, `kst_date`, `purpose`, `rcept_no`, `provider`, `model`, `status`, `input_tokens`, `output_tokens`, `error_class`. 부분 유니크 `llm_call_filing_summary_uq` `(rcept_no) WHERE purpose='filing_summary'`로 DB에서 rcept_no당 호출 ≤1 강제(AC22). 체크: `llm_call_filing_summary_rcept_chk`(`purpose <> 'filing_summary' OR rcept_no IS NOT NULL`), `llm_call_status_chk`(`pending/succeeded/failed`). `purpose`에는 닫힌 CHECK가 없다(Phase 2 확장). 인덱스 `llm_call_kst_date_purpose_idx`. M4 규약은 [ADR-020](DECISIONS.md).

### M5 사용 규약 (스키마 변경 없음, [ADR-042](DECISIONS.md) ~ [ADR-044](DECISIONS.md))

- `filing_document`: 알림 훅이 `pending`으로 만들고 `document.fetch`가 `fetched`/`not_found`/`extract_failed`/`deferred_cap`으로 바꾼다. 014 재시도는 `not_found_attempts`가 기준이다(`pending` + `error='dart_014'`). 소프트 상한이면 `deferred_cap`(`error='soft_cap'`), halt면 `pending`(`error='halted'`). `error`는 고정 코드(`dart_013`, `dart_014`, `dart_<status>`, `fetch_failed`, `invalid_response`, `too_large`, `zip_corrupt`, `too_many_entries`, `unzipped_too_large`, `unsafe_entry_name`, `no_entries`, `no_paragraphs`, `too_many_paragraphs`, `abandoned`)만 쓴다. 성공 시 `zip_sha256`, `zip_size`, `zip_bytes`, `extractor_version`을 저장하고 `zip_bytes`는 영구 보관한다.
- `document_file`/`document_paragraph`: 성공 트랜잭션에서 기존 파일 행을 지우고(문단은 CASCADE) 다시 넣는다(멱등). `para_id`는 파일별 `p00000`부터, 파일 텍스트는 정규화된 문단을 `\n`으로 이은 것이며 `char_start/char_end`는 그 안의 오프셋이다. `section_path`는 v1에서 빈 배열이다. 파일 순서 `seq`는 해제 크기 내림차순 → 이름 오름차순.
- `filing_summary`: 알림 훅이 `queued`(제공자 `none`이면 `disabled`, `completed_at` 설정)로 만들고 상태가 `queued → waiting_source/generating → ready | validation_failed | no_source | failed | cap_exceeded`로 바뀐다. `error_class`는 고정 어휘(`src/core/summaries/codes.ts`)만 쓴다. `output_raw`(jsonb)는 `{v:1, text(≤65,536자), validation:{droppedCitations, droppedBullets, failure}}` 봉투이며 웹 쿼리는 `validation`의 두 정수만 읽고 `text`는 선택하지 않는다. M5 이전 알림과 `none` 상태에서 만들어진 알림은 행이 없을 수 있다(P3).
- `summary_bullet`/`citation`: `ready`일 때만 저장. 저장 전 방어적으로 기존 `citation`(`owner_type='summary_bullet'`)과 `summary_bullet`을 명시적으로 지운다(ADR-020의 명시적 삭제 규칙, 재생성은 없지만 안전장치). 인용은 입력 순서상 첫 출현 문단에 매핑한다.
- `llm_call`: `purpose='filing_summary'` 행을 제공자 호출 **전** `pending`으로 삽입(부분 유니크로 `rcept_no`당 1건), 응답이 오면 `succeeded`(검증 실패여도), 전송 오류면 `failed`, 스윕이 멈춘 `pending`을 `failed/lease_expired`로 바꾼다. `llm_call.model`은 요청한 모델이고 실제 모델은 `filing_summary.model_used`에만 있다. 오늘(KST) 행 수가 `LLM_DAILY_CAP` 이상이면 새 호출을 만들지 않는다(`pg_advisory_xact_lock`으로 직렬화).

### 운영

- `api_call_ledger`: `id bigserial`, `called_at`, `kst_date`, `endpoint`, `purpose`(코드에서 검증하는 TS 유니온: `poll`,`backfill`,`document`,`master`,`market_sync`(M2 추가, 소프트 상한이 차단),`spike`; DB CHECK 없음, ADR-019), `corp_code`, `rcept_no`, `http_status`, `dart_status`, `duration_ms`, `error_class`. HTTP 시도마다 1행(재시도 포함). 인덱스 `api_call_ledger_kst_date_purpose_idx` `(kst_date, purpose)`, `api_call_ledger_called_idx` `(called_at DESC)`. 키는 저장하지 않는다.
- `system_state`: `key PK`, `value jsonb`, `updated_at`. 키: `dart_halt` = `{reason: rate_limited|config_error|maintenance, until(ISO 또는 null), dartStatus, dartMessage(마스킹됨), keyFingerprint, setAt}`(JSON 키는 camelCase)(지문은 sha256(key) 앞 8 hex, 시작 시 지문이 다르면 `config_error` 자동 해제), `soft_cap_paused_date`, `market_sync`(M2, 아래), `slack_notify`(M4, 아래).
  - `slack_notify` 값(camelCase, M4): `{enabled: boolean, maxRetries: 0–10 정수, reportedAt: ISO}`(`SYSTEM_STATE_KEYS.slackNotify`, 타입 `SlackNotifyStateValue`, `src/db/schema/ops.ts`). 워커가 부팅 때 최선 노력으로 upsert하며 웹훅 URL은 절대 저장하지 않는다. `parseSlackNotifyStateValue`는 잘못된 값에 `null`을 돌려주고 추가 키를 버린다. 웹은 이 값으로 상태 페이지의 Slack 사용 여부를 보여주고(`null`이면 "워커 보고 없음") 전역 배너는 만들지 않는다.
  - `market_sync` 값(camelCase): `{status(running|success|partial|halted|failed), startedAt, finishedAt|null, updatedCount, remainingUnknown|null, error(고정 코드 또는 null), lastSuccessAt|null, phaseAPages?, phaseAUpdated?, phaseBCalls?, phaseBUpdated?, phaseACompletedAt?, phaseBCursor?}`(타입 `MarketSyncStateValue`, `src/db/schema/ops.ts`). `error`는 `src/lib/market-sync-errors.ts`의 `MARKET_SYNC_ERROR_CODES`(`soft_cap`, `rate_limited`, `config_error`, `maintenance`, `aborted`, `yielded_to_poll`, `call_limit_reached`, `phase_a_failed`, `phase_b_failed`, `internal_error`)만 기록. `phaseACompletedAt`이 `MARKET_SYNC_INTERVAL_DAYS` 이내이면 재시도에서 Phase A 생략, `phaseBCursor`(마지막 시도 `corp_code`) 다음부터 Phase B 재개.
- `jobs`: `id bigserial`, `queue`, `payload jsonb`, `status`(`queued`,`running`,`succeeded`,`failed`,`dead`), `priority int`, `run_after`, `attempts`, `max_attempts`, `locked_by`, `locked_until`, `dedupe_key null`, `last_error`, 타임스탬프. 부분 유니크 `(dedupe_key) WHERE status IN ('queued','running')`, 인덱스 `(queue, status, run_after, priority)`. 소비자는 `FOR UPDATE SKIP LOCKED`로 명시된 큐 목록만 claim. `priority` 사용(M2): `poll.run` 10, `master.market_sync` −10, 나머지 0. 백필 재개는 dedupe 키 `backfill:<memberId>`이며 최근 dead/failed가 있으면 15분/1시간/6시간/24시간으로 재큐 지연을 늘린다.
- `admin_session`: `token_hash char(64) PK`(= HMAC-SHA256(`SESSION_SECRET`, 토큰), ADR-021), `created_at`, `expires_at`, `last_seen_at`. 인덱스 `admin_session_expires_idx`. 만료 세션은 워커 tick이 삭제.
- `login_attempt`: `id`, `ip_hash`(HMAC 해시; `TRUSTED_PROXY_HOPS=0`이면 상수 `direct` 키의 해시), `attempted_at`, `success`. 인덱스 `login_attempt_ip_time_idx` `(ip_hash, attempted_at)`, `login_attempt_failed_time_idx` `(attempted_at) WHERE success = false`(전역 상한/정리용). 24시간 지난 행은 워커 tick이 삭제.

### 감사/요청 제한 (하드닝 배치, 마이그레이션 `0005`)

- `admin_audit_log`(`0005`): 관리자 설정 변경 감사 기록. `id bigserial PK`, `occurred_at timestamptz NOT NULL`(앱 시계), `actor text NOT NULL`(현재 라우트는 `'admin'`), `action text NOT NULL`(TS 유니온 `ADMIN_AUDIT_ACTIONS`, DB CHECK 없음; 현재 `workspace.large_holding_alert_set`, M6부터 `poll.run_now`, `dart_halt.clear`(TS 유니온 확장만, DDL 없음)), `target text NULL`(회사 코드 등 공개 식별자), `detail jsonb NOT NULL DEFAULT '{}'`(현재 `{memberId, from, to}`). 인덱스 `admin_audit_log_occurred_idx` `(occurred_at DESC NULLS LAST)`. FK 없음(멤버십 이력보다 오래 남도록 의도). 비밀값, IP, 세션 정보는 저장하지 않는다. 쓰기는 `recordAdminAudit`(`src/core/audit/admin-audit.ts`)가 **같은 트랜잭션**에서 수행한다. `setLargeHoldingAlert`는 워크스페이스 advisory lock 안에서 값이 실제로 바뀔 때만 1행을 쓴다(동일 값, 404, 롤백이면 0행). 읽기 화면과 보존 삭제는 없다(실제 토글당 1행이라 증가량이 작다). `llm.active_provider_changed`를 이 테이블로 옮기는 작업은 보류했다.
- `rate_limit_bucket`(`0005`): DB 기반 고정 창 요청 제한 카운터. `bucket text PK`(닫힌 TS 유니온 `RateLimitBucket`: `admin.mutation` 또는 `llm.connection_test:<provider>`, 요청 입력으로 행이 생기지 않음), `window_start timestamptz NOT NULL`, `window_end timestamptz NOT NULL`, `count integer NOT NULL`. 체크 `rate_limit_bucket_count_chk`(`count >= 1`), `rate_limit_bucket_window_chk`(`window_end > window_start`). 최대 행 수는 버킷 종류 수(전역 1 + 제공자 3)로 매우 작다. 타임스탬프는 호출 프로세스의 앱 시계(`now`, `now + windowMs`)가 기준이다. `consumeRateLimit`(`src/core/rate-limit/bucket.ts`)는 단일 `INSERT ... ON CONFLICT (bucket) DO UPDATE ... RETURNING`으로 원자적 증가한다: `window_end <= now`이면 창을 그 자리에서 재시작(`count=1`), 아니면 `LEAST(count + 1, limit + 1)`(상한 캡). `count <= limit`이면 허용. 거부 시 `Retry-After`는 `max(1, ceil((window_end - now)/1000))`초. 자동 커밋 단일 문장이라 행 잠금은 한 문장 동안만 유지된다. 워커 스케줄러 tick이 `purgeExpiredRateLimits`(`DELETE ... WHERE window_end <= now`)로 만료 행을 삭제하며 실패는 자체 try/catch로 격리한다. 테이블이 없거나 DB 오류면 오류가 그대로 전파되어 관리자 변경 요청이 500(fail closed)이 된다. 비상 해제: `DELETE FROM rate_limit_bucket;`(README "Request limits").

### LLM 설정 (M3, 마이그레이션 `0003`)

- `llm_settings`: 활성 제공자 싱글턴. `id smallint PK DEFAULT 1`, `active_provider text NOT NULL`, `updated_at timestamptz`. 체크 `llm_settings_singleton_chk`(`id = 1`), `llm_settings_active_provider_chk`(`none/ollama/anthropic/openai`, `mock`은 저장 불가). 행이 없으면 env `LLM_PROVIDER`가 유효 값이다(M2 동작과 동일).
- `llm_provider_config`: 제공자별 설정(최대 3행). `provider text PK`(`ollama/anthropic/openai`), `model text null`(null이면 env/기본값), `revision integer NOT NULL DEFAULT 0`, 암호화 키 컬럼 `api_key_ciphertext`, `api_key_iv`, `api_key_tag`(bytea), `api_key_version smallint`, `api_key_key_id text`, `api_key_last4 text`, `api_key_updated_at`, 마지막 테스트 컬럼 `last_test_job_id bigint`(FK 없음: `jobs` 행은 보존 정책으로 삭제됨), `last_test_ok`, `last_test_error_code`, `last_test_http_status`, `last_test_latency_ms`, `last_test_model`, `last_test_key_source`, `last_test_at`, `updated_at`.
  - 체크: `llm_provider_config_provider_chk`, `llm_provider_config_model_len_chk`(1~200자), `llm_provider_config_revision_chk`(≥0), `llm_provider_config_api_key_all_or_none_chk`(키 컬럼 7개 `num_nulls` ∈ {0,7}), `llm_provider_config_api_key_shape_chk`(IV 12바이트, 태그 16바이트, 암호문 20~512바이트, 버전 1, `key_id ~ '^[0-9a-f]{16}$'`, last4 4자), `llm_provider_config_ollama_no_key_chk`, `llm_provider_config_test_all_or_none_chk`(`last_test_job_id`, `last_test_ok`, `last_test_at` ∈ {0,3}), `llm_provider_config_test_key_source_chk`(`db/env`), `llm_provider_config_test_latency_chk`(≥0).
  - 인덱스는 PK만(테이블이 최대 1~3행). `last_test_error_code`는 DB CHECK 없이 TS 집합 `LLM_ERROR_CODES`로 검증한다(`market_sync`와 같은 규약, ADR-025).
  - `revision`(낙관적 가드): 관리자의 모델 변경, 키 저장/삭제는 한 UPDATE에서 `revision = revision + 1`로 올리고 `last_test_*`를 모두 비운다. 워커는 행을 읽은 revision R로 네트워크 호출(트랜잭션 없음)을 한 뒤 `WHERE provider = P AND revision = R`로만 결과를 기록한다. 0행이면 폐기(stale)한다.
  - 테스트 결과 쓰기 가드: `revision` 일치에 더해 `last_test_job_id IS NULL OR last_test_job_id <= :jobId`(job id 단조 증가)일 때만 기록되어 오래된 작업이 새 결과를 덮지 못한다.
  - `updated_at`의 의미: 관리자가 설정(활성 제공자, 모델, 키)을 마지막으로 바꾼 시각이다. 워커의 테스트 결과 기록은 `updated_at`을 갱신하지 않는다(테스트 시각은 `last_test_at`).
  - 봉인 형식과 암호화는 [ADR-027](DECISIONS.md), [ADR-032](DECISIONS.md) 참고. 평문 키는 어떤 컬럼에도 저장되지 않는다.
- `system_state` 키 `llm_ollama_models`(`SYSTEM_STATE_KEYS.llmOllamaModels`): `{status: success|failed, jobId, refreshedAt(ISO), lastSuccessAt(ISO|null), error(LlmErrorCode|null), models:[{name, parameterSize|null, family|null, sizeBytes|null}], excluded:[{name, reason: no_completion|unknown_capabilities}]}`. 방어적 파서 `parseLlmOllamaModelsValue`(`src/db/schema/llm.ts`), 배열 최대 200개, 이름은 Ollama 이름 정규식. 실패 시 이전 `models`/`lastSuccessAt`을 유지한다. 쓰기는 job id 단조 가드(저장된 `jobId`가 NULL이거나 새 `jobId` 이하일 때만 갱신)로 오래된 갱신 작업이 새 목록을 덮지 못한다.

### 이후 단계 (계획, Phase 1 범위 밖)

Phase 2: `document_chunk`(+ `embedding vector`, P2-M2), `qa_question`, `qa_answer`(`report`와 `report_discovery_state`는 P2-M1 `0007`에서 추가됨). Phase 3: `fin_raw_statement`, `account_mapping`, `fin_normalized_metric`. Phase 4: `ownership_report`.

## 마이그레이션 이력

커밋된 마이그레이션 파일은 앞으로 절대 수정하지 않는다(변경은 새 마이그레이션으로). `0002`는 M1 리뷰 수정 때문에 미커밋 상태에서 제자리 재생성했다(커밋 후에는 수정 금지).

| 날짜       | 파일                          | 변경 내용                                                       | 롤백 가능                                                  |
| ---------- | ----------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------- |
| 2026-12-01 | `drizzle/0000_extensions.sql` | 커스텀: `CREATE EXTENSION IF NOT EXISTS pg_trgm`                | 전진 전용                                                  |
| 2026-12-01 | `drizzle/0001_jobs_queue.sql` | `jobs` 테이블과 인덱스(아래 참고)                               | 전진 전용 (로컬은 `docker compose down -v`로 재생성)       |
| 2026-12-02 | (M2) 없음 | M2는 스키마 변경 없음. `api_call_ledger.purpose`에 `market_sync` 값과 `system_state` 키 `market_sync` 추가는 코드 수준 | 해당 없음 |
| 2026-12-02 | `drizzle/0002_phase1_schema.sql` | 나머지 전체 Phase 1 스키마(20개 테이블, 체크/부분 유니크/trigram 인덱스) | 전진 전용 (로컬은 `docker compose down -v`로 재생성) |
| 2026-12-02 | `drizzle/0003_llm_settings.sql` (+ `drizzle/meta/0003_snapshot.json`, 저널 항목 1개) | 신규 테이블 `llm_settings`, `llm_provider_config`(CHECK 포함). 기존 테이블 잠금/백필 없음, 빈 테이블이면 M2 동작(env 폴백) | 전진 전용. 수동 롤백: `DROP TABLE llm_provider_config, llm_settings; DELETE FROM system_state WHERE key='llm_ollama_models';` + 코드 되돌리기. UI로 저장한 API 키는 사라지며 다시 입력해야 한다(env 키는 폴백으로 유지). 로컬은 `docker compose down -v`도 가능 |
| 2026-12-03 | `drizzle/0004_watchlist.sql` (+ `drizzle/meta/0004_snapshot.json`, 저널 항목 1개) | `workspace_member.large_holding_alert boolean NOT NULL DEFAULT false` 추가 → `UPDATE ... SET large_holding_alert = true WHERE role='our'`(종료된 이력 포함, `peer`는 기본값 false) → `workspace_member_active_our_uq`, `workspace_member_role_chk`, `workspace_member.role`, `alert_role_chk`, `alert.role_at_detection` 삭제. 모든 행 보존. 한 트랜잭션(drizzle `migrate()`). 테이블이 작아 잠금 부담 낮음 | 전진 전용. 1차 롤백: 마이그레이션 전 `pg_dump` 복원 + 이전 커밋(업그레이드 순서: 웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작). 로컬 대안: `docker compose down -v` 후 재마이그레이션. 수동 롤백 SQL은 아래(손실 있음, 통합 테스트로 검증됨) |
| 2026-12-03 | `drizzle/0005_audit_rate_limit.sql` (+ `drizzle/meta/0005_snapshot.json`, 저널 항목 1개, `when` = `1796237186700`) | 신규 테이블 `admin_audit_log`(+ 인덱스 `admin_audit_log_occurred_idx`), `rate_limit_bucket`(PK + CHECK 2개). 순수 추가(기존 테이블 변경, 데이터 이전, FK 없음). 빈 테이블이라 기존 테이블 잠금 없음. 한 트랜잭션(drizzle `migrate()`). **새 코드는 이전 스키마와 호환되지 않는다**: 테이블이 없으면 관리자 변경 요청이 500(fail closed)이고 워커가 `scheduler.rate_limit_purge_failed`를 경고하므로 반드시 새 코드 시작 전에 `pnpm db:migrate` 실행 | 전진 전용. 1차 롤백: `pg_dump` 복원 + 이전 커밋. 수동 롤백 SQL은 아래(감사 행과 카운터 손실, 통합 테스트로 검증됨, 0004보다 먼저 실행) |
| 2026-12-05 | (M4) 없음 | M4는 스키마 변경이 없다(`pnpm db:generate` 변경 없음). 코드 수준 추가: `system_state` 키 `slack_notify`, `notification_delivery.last_error` 고정 코드 어휘, `failed` 종결 의미, `alert.read_at` 사용 시작 | 해당 없음(코드 되돌리기만, 남은 `notification_delivery` 행, `read_at` 값, `slack_notify` 키는 이전 코드에 무해. 선택 정리: `DELETE FROM jobs WHERE queue='notify.slack' AND status IN ('queued','running'); DELETE FROM system_state WHERE key='slack_notify';`) |
| 2026-12-10 | (M5) 없음 | M5는 스키마 변경이 없다(`pnpm db:generate` "No schema changes"). 모든 컬럼과 인덱스는 `0002`에 이미 있다. 코드 수준 사용 규약은 위 "M5 사용 규약" 참고. `jobs (dedupe_key, id)` 종료 상태 부분 인덱스는 M6의 `0006`에서 추가했다(해결됨, 아래 행) | 해당 없음 |
| 2026-12-10 | `drizzle/0006_m6_indexes.sql` (+ `drizzle/meta/0006_snapshot.json`, 저널 항목 1개, `when` = `1796833298023`) | 인덱스만 변경(컬럼, 제약, 데이터 변경 없음): `jobs_dedupe_key_terminal_idx` `(dedupe_key, id DESC NULLS FIRST) WHERE status in ('succeeded','failed','dead') AND dedupe_key IS NOT NULL` 추가(백필 재개의 종료된 잡 조회), `alert_created_id_idx` `(created_at DESC NULLS FIRST, id DESC NULLS FIRST)` 추가(`getAlerts`), `alert_created_idx` 삭제(drizzle `.desc()`는 `DESC NULLS LAST`를 내보내는데 SQL `ORDER BY ... DESC`는 기본이 `NULLS FIRST`라 플래너가 쓰지 못한다. 새 인덱스는 `.desc().nullsFirst()`). `CREATE INDEX CONCURRENTLY`는 쓰지 않는다: drizzle `migrate()`가 대기 중인 마이그레이션을 한 트랜잭션으로 실행하고 `CONCURRENTLY`는 트랜잭션 안에서 실행할 수 없으며, 0001~0005도 일반 `CREATE INDEX`다. 빌드 중 `jobs`, `alert`에 SHARE 잠금(쓰기 차단)이 걸리지만 업그레이드 순서가 웹/워커 중지 후 `pnpm db:migrate`라 영향이 없다(1M jobs / 100k alerts 일회용 DB 실측: 전체 약 1.8초). 이전 코드와 새 코드는 양방향 호환(인덱스는 계획만 바꾼다) | 전진 전용. 1차 롤백: `pg_dump` 복원 + 이전 커밋. 수동 롤백 SQL은 아래(손실 없음, 통합 테스트로 검증됨, 0005, 0004보다 먼저 실행) |
| 2026-12-10 | `drizzle/0007_p2_reports.sql` (+ `drizzle/meta/0007_snapshot.json`, 저널 항목 1개, `when` = `1796883292104`) | 생성 후 맨 앞에 손으로 `CREATE EXTENSION IF NOT EXISTS vector;`와 한글 머리 주석을 붙였다(`0000` 선례). 신규 테이블 `report`(유니크 `report_rcept_no_uq`, 부분 유니크 `report_current_uq`, CHECK 3개, FK `filing_document`), `report_discovery_state`(CHECK 1개, FK `corp`), `filing.origin text NOT NULL DEFAULT 'list'` + `filing_origin_chk`. 기존 `filing` 행은 모두 `origin='list'`. `ADD COLUMN ... DEFAULT`는 PG11+에서 메타데이터만 바꾸고(짧은 ACCESS EXCLUSIVE), CHECK 추가는 `filing`을 한 번 검사한다. 한 트랜잭션(drizzle `migrate()`): `CREATE EXTENSION vector`는 superuser가 필요하며(pgvector는 trusted 아님) 실패하면 전체가 `0006` 상태로 되돌아간다. superuser가 아닌 앱 역할은 superuser가 먼저 확장을 만든다(README). **새 코드는 이전 스키마와 호환되지 않는다**(열·테이블 없음) → 새 코드 시작 전에 `pnpm db:migrate`. 이전 코드는 새 스키마에서 동작한다(INSERT 기본값 `list`) | 전진 전용. 1차 롤백: `pg_dump` 복원 + 이전 커밋. 수동 롤백 SQL은 아래(손실 있음: 탐색으로 들어온 숨은 공시, 보고서 원문, 탐색 기록 삭제. 재마이그레이션 후 재탐색으로 복구 가능. 0006, 0005, 0004보다 먼저 실행) |

### 0004 수동 롤백 SQL (손실 있음, 통합 테스트로 검증됨)

DB 리뷰(LOW) 지적에 따라 기록한다. `tests/integration/db/migration-rollback.test.ts`가 이 문서의 SQL 블록을 마커로 추출해 일회용 DB에서 그대로 실행하며 검증한다(2026-12-03). 1차 롤백은 `pg_dump` 복원이며 이 SQL은 백업이 없을 때의 근사 복원이다. `alert.role_at_detection`의 원래 값은 복구할 수 없고 감지 시점 멤버십으로 추정한다. 이전 코드로 되돌려도 `pnpm db:migrate`가 `0004`를 다시 적용하지 않도록 마지막 단계에서 `drizzle.__drizzle_migrations`의 0004 행을 지운다. 0004 행은 저널 `when` 값인 `created_at = 1796228328349`로 식별한다(`max(id)`는 0005 이후 다른 행을 지우므로 쓰지 않는다).

**선행 조건:** 0007이 적용되어 있으면 아래 "0007 수동 롤백 SQL"을, 0006이 적용되어 있으면 "0006 수동 롤백 SQL"을, 그다음 "0005 수동 롤백 SQL"을 먼저 실행한다(순서 0007 → 0006 → 0005 → 0004). `created_at`이 더 큰 행(0005, 0006)이 남은 채 0004 행만 지우면 drizzle migrator가 그 행 때문에 0004를 다시 적용하지 않는다.

<!-- test:rollback-0004 -->
```sql
BEGIN;
-- workspace_member.role 복원: 켜짐 → 'our', 꺼짐 → 'peer'
ALTER TABLE workspace_member ADD COLUMN role text;
UPDATE workspace_member SET role = CASE WHEN large_holding_alert THEN 'our' ELSE 'peer' END;
-- 활성 'our'가 2곳 이상이면 아래 유니크 인덱스 생성이 실패한다. 하나만 남기고 직접 'peer'로 고친다.
--   SELECT id, corp_code FROM workspace_member WHERE role='our' AND effective_to IS NULL;
ALTER TABLE workspace_member ALTER COLUMN role SET NOT NULL;
ALTER TABLE workspace_member ADD CONSTRAINT workspace_member_role_chk CHECK (role IN ('our','peer'));
CREATE UNIQUE INDEX workspace_member_active_our_uq ON workspace_member (role) WHERE role = 'our' AND effective_to IS NULL;
ALTER TABLE workspace_member DROP COLUMN large_holding_alert;
-- alert.role_at_detection 복원(근사): 감지 시각에 활성이던 멤버십의 역할, 없으면 'peer'
ALTER TABLE alert ADD COLUMN role_at_detection text;
UPDATE alert a SET role_at_detection = COALESCE((
  SELECT m.role FROM workspace_member m
  WHERE m.corp_code = a.corp_code AND m.effective_from <= a.created_at
    AND (m.effective_to IS NULL OR a.created_at < m.effective_to)
  ORDER BY m.effective_from DESC, m.id DESC LIMIT 1), 'peer');
ALTER TABLE alert ALTER COLUMN role_at_detection SET NOT NULL;
ALTER TABLE alert ADD CONSTRAINT alert_role_chk CHECK (role_at_detection IN ('our','peer'));
-- 마이그레이션 기록 삭제(저널 when 으로 0004 행만 지운다)
--   SELECT id, hash, created_at FROM drizzle.__drizzle_migrations WHERE created_at = 1796228328349;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796228328349;
COMMIT;
```

위 0004 SQL의 제약/인덱스 정의는 `0002` 스키마(ADR-019)에 맞춘 것이며 실제 실행 전에 `\d workspace_member`로 이름과 식을 확인해야 한다.

### 0005 수동 롤백 SQL (손실 있음, 통합 테스트로 검증됨)

0005(`admin_audit_log`, `rate_limit_bucket` 추가)를 되돌린다. 순서: 웹/워커 중지 → 코드를 0005 이전 커밋으로 되돌리기 → 이 SQL 실행 → 시작. 0004 롤백이 필요하면 이 SQL을 먼저 실행한다. 0006이 적용되어 있으면 아래 "0006 수동 롤백 SQL"을 이보다 먼저 실행한다(0006 행이 남으면 `created_at`이 더 큰 0006 행 때문에 drizzle migrator가 0005, 0004를 다시 적용하지 않는다). 감사 로그 행과 일시적인 카운터가 사라진다. 1차 롤백은 여전히 `pg_dump` 복원이다. 0005 행은 저널 `when` 값인 `created_at`으로 식별한다.

0005 `created_at` 값 `1796237186700`은 `drizzle/meta/_journal.json`의 0005 항목 `when` 값이다. 이 SQL은 `tests/integration/db/migration-rollback.test.ts`가 실행해 검증한다.

<!-- test:rollback-0005 -->
```sql
BEGIN;
DROP TABLE rate_limit_bucket;
DROP TABLE admin_audit_log;
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796237186700;
COMMIT;
```

### 0006 수동 롤백 SQL (손실 없음, 통합 테스트로 검증됨)

0006(인덱스 2개 추가, `alert_created_idx` 교체)을 되돌린다. 순서: 웹/워커 중지 → 코드를 0006 이전 커밋으로 되돌리기 → 이 SQL 실행 → 시작. 인덱스만 바뀌므로 데이터 손실이 없다. 이전 코드는 이 SQL 없이도 동작하므로 이 롤백은 재마이그레이션 위생을 위한 것이다. 0007이 적용되어 있으면 아래 "0007 수동 롤백 SQL"을 먼저 실행한다. 실행 순서는 0007 → 0006 → 0005 → 0004다. 1차 롤백은 여전히 `pg_dump` 복원이다. 0006 행은 저널 `when` 값인 `created_at`으로 식별한다.

0006 `created_at` 값 `1796833298023`은 `drizzle/meta/_journal.json`의 0006 항목 `when` 값이다(0006을 병합 전에 다시 생성하면 이 숫자를 갱신해야 한다). 이 SQL은 `tests/integration/db/migration-rollback.test.ts`가 실행해 검증한다.

<!-- test:rollback-0006 -->
```sql
BEGIN;
-- 0006 이전 인덱스 복원 후 0006 인덱스 삭제
CREATE INDEX alert_created_idx ON alert USING btree (created_at DESC NULLS LAST);
DROP INDEX alert_created_id_idx;
DROP INDEX jobs_dedupe_key_terminal_idx;
-- 마이그레이션 기록 삭제(저널 when 으로 0006 행만 지운다)
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796833298023;
COMMIT;
```

### 0007 수동 롤백 SQL (손실 있음, 통합 테스트로 검증됨)

0007(`vector` 확장, `report`, `report_discovery_state`, `filing.origin`)을 되돌린다. 순서: 웹/워커 중지 → 코드를 0007 이전 커밋으로 되돌리기 → 이 SQL 실행 → 시작. 0006, 0005, 0004 롤백보다 **먼저** 실행한다(순서 0007 → 0006 → 0005 → 0004). 1차 롤백은 여전히 `pg_dump` 복원이다.

손실: 탐색으로만 들어온 숨은 공시(`origin='report_discovery'`), 요약이 없는 보고서 원문(`filing_document`와 연쇄 삭제되는 파일·문단), 탐색 기록이 사라진다. 이전 코드에서는 `origin` 구분이 없어 숨은 공시가 피드에 보이게 되므로 지운다. 모두 다시 마이그레이션한 뒤 재탐색으로 만들 수 있다. `api_call_ledger`의 `report_discovery` 행은 호출 기록이 사실대로 남도록 지우지 않는다(이전 코드는 원장 용도를 검증하지 않고 센다). 보고서 원문의 남은 `document.fetch` 작업은 이전 코드에서 `document.missing` 로그만 남기고 끝난다.

0007 `created_at` 값 `1796883292104`은 `drizzle/meta/_journal.json`의 0007 항목 `when` 값이다(0007을 병합 전에 다시 생성하면 이 숫자를 갱신해야 한다). 이 SQL은 `tests/integration/db/migration-rollback.test.ts`가 실행해 검증한다. 마지막 `DROP EXTENSION`은 확장 소유자(superuser)만 실행할 수 있다. superuser가 아니면 그 줄은 superuser가 실행하거나 생략한다(벡터 열이 없는 빈 확장은 무해하다).

<!-- test:rollback-0007 -->
```sql
BEGIN;
CREATE TEMP TABLE _r7 ON COMMIT DROP AS SELECT rcept_no FROM report;
DROP TABLE report;
DROP TABLE report_discovery_state;
-- 요약이 없는 보고서 원문 삭제(파일·문단은 CASCADE). 알림 공시 원문은 건드리지 않는다
DELETE FROM filing_document d USING _r7 WHERE d.rcept_no = _r7.rcept_no
  AND NOT EXISTS (SELECT 1 FROM filing_summary s WHERE s.rcept_no = d.rcept_no);
-- 탐색으로만 들어온 숨은 공시 삭제(이전 코드에서는 피드에 보이게 되므로). 알림·원문이 없음을 조건으로 확인
DELETE FROM filing f WHERE f.origin = 'report_discovery'
  AND NOT EXISTS (SELECT 1 FROM alert a WHERE a.rcept_no = f.rcept_no)
  AND NOT EXISTS (SELECT 1 FROM filing_document d WHERE d.rcept_no = f.rcept_no);
ALTER TABLE filing DROP CONSTRAINT filing_origin_chk;
ALTER TABLE filing DROP COLUMN origin;
DELETE FROM jobs WHERE queue = 'report.discover';
-- 마이그레이션 기록 삭제(저널 when 으로 0007 행만 지운다)
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796883292104;
COMMIT;
-- superuser 전용(확장 소유자). superuser 가 아니면 이 줄은 superuser 가 실행하거나 생략한다(빈 확장은 무해)
DROP EXTENSION IF EXISTS vector;
```

### jobs 인덱스와 보존 (M0 구현)

- `jobs_claim_idx`: `(queue, priority DESC NULLS FIRST, run_after, id) WHERE status='queued'` (부분 인덱스, claim용)
- `jobs_dedupe_key_active_uq`: dedupe 키 부분 유니크(활성 상태 한정)
- `jobs_dedupe_key_terminal_idx`(`0006`): `(dedupe_key, id DESC NULLS FIRST) WHERE status in ('succeeded','failed','dead') AND dedupe_key IS NOT NULL` (부분 인덱스, 백필 재개의 종료된 잡 조회용. 서술부는 `src/worker/scheduler.ts`의 상태 목록과 일치해야 한다)
- lease 만료 회수용 인덱스 별도 존재
- 보존 삭제: 성공 14일, 실패/dead 60일(`JOB_RETENTION_SUCCEEDED_DAYS`, `JOB_RETENTION_FAILED_DAYS`), tick(30초)당 1000건 배치. `finished_at` 인덱스는 없다. 테이블이 100만 행 이상으로 커지면 부분 인덱스를 추가한다.

### pg_trgm 한글 (해결)

`show_trgm('엘앤에프')`는 `C.UTF-8` 로케일에서 trigram 5개를 반환한다. 한글 trigram 검색이 동작하므로 이 질문은 닫는다(AC1 성능 테스트는 M1에서 검증).

## 미해결 질문

- 없음. (`pg_trgm` 한글 질문은 2026-12-01 해결됨, 위 참고)
