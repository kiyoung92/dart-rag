# 데이터 모델

최종 수정: 2026-12-02

상태: M3에서 마이그레이션 `0003_llm_settings` 추가(`llm_settings`, `llm_provider_config` 2개 테이블 + `system_state` 키 `llm_ollama_models`). M2는 마이그레이션 없음. M1에서 전체 Phase 1 스키마(`drizzle/0002_phase1_schema.sql`, 20개 테이블 + M0의 `jobs`) 구현 완료. 아래 제약/인덱스는 구현 기준이며 계획과의 차이는 [ADR-019](DECISIONS.md)에 기록했다. 모든 테이블은 M1에서 일괄 생성한다(ADR-010; M3의 LLM 설정 테이블 2개 제외). 모든 타임스탬프는 UTC `timestamptz`, 영업일 날짜는 KST 기준 `date`. LLM 설정 테이블은 ER 다이어그램에 관계가 없다(독립 테이블).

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
- `workspace_member`: `id`, `corp_code`(FK corp), `role` in (`our`,`peer`), `effective_from`, `effective_to null`, `backfill_status`(`pending`,`running`,`done`,`paused_cap`), `backfill_completed_at`, `created_by`. 제약:
  - 부분 유니크 `workspace_member_active_corp_uq`: `(corp_code) WHERE effective_to IS NULL` (중복 금지, 우리 회사가 경쟁사도 겸할 수 없음)
  - 부분 유니크 `workspace_member_active_our_uq`: `(role) WHERE role='our' AND effective_to IS NULL` (우리 회사 최대 1; 계획의 `((true))` 식 대신 `(role)`, ADR-019)
  - 체크 `workspace_member_effective_range_chk`: `effective_to IS NULL OR effective_to >= effective_from`(계획은 `>`, ADR-019), `workspace_member_role_chk`, `workspace_member_backfill_status_chk`
  - 인덱스 `workspace_member_corp_idx`: `(corp_code, effective_from)`. "t 시점에 활성" 조회는 반개구간 `effective_from <= t AND (effective_to IS NULL OR t < effective_to)`.
  - FK `corp_code → corp`(NO ACTION)
  - "경쟁사 ≤10", "구성 후 우리 회사 정확히 1"은 `pg_advisory_xact_lock(hashtext('workspace'))` 하의 서비스 트랜잭션에서 강제(AC3). 이력은 삭제하지 않고 `effective_to`로 종료.

### 공시/알림

- `filing`(`rcept_dt`는 API 값을 사용하며 `rcept_no`에서 유도하지 않음 — ADR-016; `corp_cls`는 `list.json`/`company.json`에서 취득 — ADR-013): `rcept_no char(14) PK`(체크 `filing_rcept_no_chk` `^[0-9]{14}$`), `corp_code`(체크 8자리 숫자; **corp FK 없음**, ADR-019), `corp_name`, `stock_code char(6) null`(corp와 같은 체크; 수집 시 공백은 NULL로 정규화해야 함), `corp_cls`(체크 `Y/K/N/E`), `report_nm`(원문), `report_nm_detail text null`(패딩 뒤 자유 텍스트 접미, ADR-014), `base_report_nm`, `prefixes text[]`, `is_amendment bool`, `original_rcept_no null`(휴리스틱, 값이 있으면 14자리 숫자 체크), `category text`, `classifier_version`, `flr_nm`, `rcept_dt date`, `rm`, `is_backfill bool`, `first_seen_at`, `first_seen_poll_run_id`(FK `poll_run`, ON DELETE SET NULL), `raw jsonb`. 인덱스: `filing_feed_idx` `(rcept_dt DESC, rcept_no DESC)`, `filing_corp_feed_idx` `(corp_code, rcept_dt DESC, rcept_no DESC)`, `filing_corp_base_nm_idx` `(corp_code, base_report_nm, rcept_no)`, `filing_category_idx` `(category)`, `filing_first_seen_poll_run_idx` `(first_seen_poll_run_id)`. 피드 쿼리는 `corp`에 LEFT JOIN하거나 `filing.corp_name`을 사용한다.
- `alert`: `id`, `rcept_no UNIQUE`(FK filing, AC7), `corp_code`, `role_at_detection`, `category`, `created_at`, `read_at null`(워크스페이스 단위 읽음 상태). 체크 `alert_role_chk`(`our/peer`). 인덱스 `alert_rcept_no_uq`(유니크), `alert_created_idx` `(created_at DESC)`, `alert_unread_idx` `(created_at DESC) WHERE read_at IS NULL`(ADR-019), `alert_corp_idx`. FK `rcept_no → filing`.
- `notification_delivery`: `id`, `alert_id`, `channel`(`slack`), `status`(`pending`,`sending`,`sent`,`failed`,`unknown`,`skipped`), `attempts`, `last_error`, `sent_at`. `UNIQUE (alert_id, channel)`(`notification_delivery_alert_channel_uq`). 체크: `channel='slack'`, status 집합. FK `alert_id → alert` ON DELETE CASCADE.

### 폴링 상태

- `poll_run`: `id`, `kind`(`scheduled`,`manual`,`backfill`), `slot_start`, `started_at`, `finished_at`, `status`(`running`,`success`,`partial`,`halted`,`maintenance`,`failed`; 체크 `poll_run_kind_chk`, `poll_run_status_chk`). 인덱스 `poll_run_started_idx`.
- `poll_company_run`: `poll_run_id`, `corp_code`, `status`, `pages`, `items_seen`, `items_new`, `attempts`, `error_class`, `dart_status`. PK `(poll_run_id, corp_code)`, FK `poll_run` ON DELETE CASCADE, 인덱스 `poll_company_run_corp_idx`.
- `company_poll_state`: `corp_code PK`, `last_success_at`, `last_attempt_at`, `last_error_class`, `consecutive_failures`, `last_dart_status`(마지막 OpenDART 상태 코드, M2부터 폴링이 기록). FK `corp_code → corp`. 폴링이 회사별로 갱신한다(013은 성공/빈 결과).

### 문서

- `filing_document`: `rcept_no PK`, `status`(`pending`,`fetched`,`not_found`,`extract_failed`,`deferred_cap`), `zip_sha256`, `zip_bytes bytea`, `zip_size`, `fetched_at`, `not_found_attempts`, `extractor_version`, `error`. 체크: status 집합, `not_found_attempts >= 0`(ADR-015 백오프용). FK `rcept_no → filing`.
- `document_file`: `rcept_no`, `file_name`, `seq`, `encoding`, `text_sha256`, `char_count`. PK `(rcept_no, file_name)`, FK `filing_document` ON DELETE CASCADE.
- `document_paragraph`: `rcept_no`, `file_name`, `para_id`(예 `p00042`), `seq`, `kind`(`heading`,`para`,`table_row`), `text`(공백 정규화), `char_start`, `char_end`(파일 정규화 텍스트 기준), `section_path text[]`. PK `(rcept_no, file_name, para_id)`, 복합 FK `document_file` ON DELETE CASCADE, 체크 `kind` 집합과 `char_start >= 0 AND char_end >= char_start`. 같은 바이트와 `EXTRACTOR_VERSION`이면 `para_id`는 결정적.

### 요약/LLM

- `filing_summary`: `id`, `rcept_no UNIQUE`, `status`(`queued`,`waiting_source`,`generating`,`ready`,`no_source`,`validation_failed`,`cap_exceeded`,`failed`,`disabled`), `provider`, `model_requested`, `model_used`, `prompt_version`(`filing-summary@1`), `source_text_sha256`, `input_chars`, `truncated`, `output_raw jsonb`, `input_tokens`, `output_tokens`, `stop_reason`, `error_class`, `created_at`, `completed_at`. 체크: status 집합. 유니크 `filing_summary_rcept_no_uq`.
- `summary_bullet`: `id`, `summary_id`(FK ON DELETE CASCADE), `seq`, `text`. 유니크 `summary_bullet_summary_seq_uq` `(summary_id, seq)`.
- `citation`(제네릭): `id`, `owner_type`(`summary_bullet`; 이후 `qa_answer`), `owner_id`, `rcept_no`, `file_name`, `para_id`, `char_start`, `char_end`(문단 기준 상대), `quote`. 체크: `owner_type IN ('summary_bullet','qa_answer')`, `char_start >= 0 AND char_end >= char_start`. 인덱스 `citation_owner_idx`. 제네릭 소유자라 FK가 없으므로 재생성 시 인용을 명시적으로 삭제해야 한다(M4).
- `llm_call`: `id`, `called_at`, `kst_date`, `purpose`, `rcept_no`, `provider`, `model`, `status`, `input_tokens`, `output_tokens`, `error_class`. 부분 유니크 `llm_call_filing_summary_uq` `(rcept_no) WHERE purpose='filing_summary'`로 DB에서 rcept_no당 호출 ≤1 강제(AC22). 체크: `llm_call_filing_summary_rcept_chk`(`purpose <> 'filing_summary' OR rcept_no IS NOT NULL`), `llm_call_status_chk`(`pending/succeeded/failed`). `purpose`에는 닫힌 CHECK가 없다(Phase 2 확장). 인덱스 `llm_call_kst_date_purpose_idx`. M4 규약은 [ADR-020](DECISIONS.md).

### 운영

- `api_call_ledger`: `id bigserial`, `called_at`, `kst_date`, `endpoint`, `purpose`(코드에서 검증하는 TS 유니온: `poll`,`backfill`,`document`,`master`,`market_sync`(M2 추가, 소프트 상한이 차단),`spike`; DB CHECK 없음, ADR-019), `corp_code`, `rcept_no`, `http_status`, `dart_status`, `duration_ms`, `error_class`. HTTP 시도마다 1행(재시도 포함). 인덱스 `api_call_ledger_kst_date_purpose_idx` `(kst_date, purpose)`, `api_call_ledger_called_idx` `(called_at DESC)`. 키는 저장하지 않는다.
- `system_state`: `key PK`, `value jsonb`, `updated_at`. 키: `dart_halt` = `{reason: rate_limited|config_error|maintenance, until(ISO 또는 null), dartStatus, dartMessage(마스킹됨), keyFingerprint, setAt}`(JSON 키는 camelCase)(지문은 sha256(key) 앞 8 hex, 시작 시 지문이 다르면 `config_error` 자동 해제), `soft_cap_paused_date`, `market_sync`(M2, 아래).
  - `market_sync` 값(camelCase): `{status(running|success|partial|halted|failed), startedAt, finishedAt|null, updatedCount, remainingUnknown|null, error(고정 코드 또는 null), lastSuccessAt|null, phaseAPages?, phaseAUpdated?, phaseBCalls?, phaseBUpdated?, phaseACompletedAt?, phaseBCursor?}`(타입 `MarketSyncStateValue`, `src/db/schema/ops.ts`). `error`는 `src/lib/market-sync-errors.ts`의 `MARKET_SYNC_ERROR_CODES`(`soft_cap`, `rate_limited`, `config_error`, `maintenance`, `aborted`, `yielded_to_poll`, `call_limit_reached`, `phase_a_failed`, `phase_b_failed`, `internal_error`)만 기록. `phaseACompletedAt`이 `MARKET_SYNC_INTERVAL_DAYS` 이내이면 재시도에서 Phase A 생략, `phaseBCursor`(마지막 시도 `corp_code`) 다음부터 Phase B 재개.
- `jobs`: `id bigserial`, `queue`, `payload jsonb`, `status`(`queued`,`running`,`succeeded`,`failed`,`dead`), `priority int`, `run_after`, `attempts`, `max_attempts`, `locked_by`, `locked_until`, `dedupe_key null`, `last_error`, 타임스탬프. 부분 유니크 `(dedupe_key) WHERE status IN ('queued','running')`, 인덱스 `(queue, status, run_after, priority)`. 소비자는 `FOR UPDATE SKIP LOCKED`로 명시된 큐 목록만 claim. `priority` 사용(M2): `poll.run` 10, `master.market_sync` −10, 나머지 0. 백필 재개는 dedupe 키 `backfill:<memberId>`이며 최근 dead/failed가 있으면 15분/1시간/6시간/24시간으로 재큐 지연을 늘린다.
- `admin_session`: `token_hash char(64) PK`(= HMAC-SHA256(`SESSION_SECRET`, 토큰), ADR-021), `created_at`, `expires_at`, `last_seen_at`. 인덱스 `admin_session_expires_idx`. 만료 세션은 워커 tick이 삭제.
- `login_attempt`: `id`, `ip_hash`(HMAC 해시; `TRUSTED_PROXY_HOPS=0`이면 상수 `direct` 키의 해시), `attempted_at`, `success`. 인덱스 `login_attempt_ip_time_idx` `(ip_hash, attempted_at)`, `login_attempt_failed_time_idx` `(attempted_at) WHERE success = false`(전역 상한/정리용). 24시간 지난 행은 워커 tick이 삭제.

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

Phase 2: `document_chunk`(+ `embedding vector`), `qa_question`, `qa_answer`. Phase 3: `fin_raw_statement`, `account_mapping`, `fin_normalized_metric`. Phase 4: `ownership_report`.

## 마이그레이션 이력

커밋된 마이그레이션 파일은 앞으로 절대 수정하지 않는다(변경은 새 마이그레이션으로). `0002`는 M1 리뷰 수정 때문에 미커밋 상태에서 제자리 재생성했다(커밋 후에는 수정 금지).

| 날짜       | 파일                          | 변경 내용                                                       | 롤백 가능                                                  |
| ---------- | ----------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------- |
| 2026-12-01 | `drizzle/0000_extensions.sql` | 커스텀: `CREATE EXTENSION IF NOT EXISTS pg_trgm`                | 전진 전용                                                  |
| 2026-12-01 | `drizzle/0001_jobs_queue.sql` | `jobs` 테이블과 인덱스(아래 참고)                               | 전진 전용 (로컬은 `docker compose down -v`로 재생성)       |
| 2026-12-02 | (M2) 없음 | M2는 스키마 변경 없음. `api_call_ledger.purpose`에 `market_sync` 값과 `system_state` 키 `market_sync` 추가는 코드 수준 | 해당 없음 |
| 2026-12-02 | `drizzle/0002_phase1_schema.sql` | 나머지 전체 Phase 1 스키마(20개 테이블, 체크/부분 유니크/trigram 인덱스) | 전진 전용 (로컬은 `docker compose down -v`로 재생성) |
| 2026-12-02 | `drizzle/0003_llm_settings.sql` (+ `drizzle/meta/0003_snapshot.json`, 저널 항목 1개) | 신규 테이블 `llm_settings`, `llm_provider_config`(CHECK 포함). 기존 테이블 잠금/백필 없음, 빈 테이블이면 M2 동작(env 폴백) | 전진 전용. 수동 롤백: `DROP TABLE llm_provider_config, llm_settings; DELETE FROM system_state WHERE key='llm_ollama_models';` + 코드 되돌리기. UI로 저장한 API 키는 사라지며 다시 입력해야 한다(env 키는 폴백으로 유지). 로컬은 `docker compose down -v`도 가능 |

### jobs 인덱스와 보존 (M0 구현)

- `jobs_claim_idx`: `(queue, priority DESC NULLS FIRST, run_after, id) WHERE status='queued'` (부분 인덱스, claim용)
- `jobs_dedupe_key_active_uq`: dedupe 키 부분 유니크(활성 상태 한정)
- lease 만료 회수용 인덱스 별도 존재
- 보존 삭제: 성공 14일, 실패/dead 60일(`JOB_RETENTION_SUCCEEDED_DAYS`, `JOB_RETENTION_FAILED_DAYS`), tick(30초)당 1000건 배치. `finished_at` 인덱스는 없다. 테이블이 100만 행 이상으로 커지면 부분 인덱스를 추가한다.

### pg_trgm 한글 (해결)

`show_trgm('엘앤에프')`는 `C.UTF-8` 로케일에서 trigram 5개를 반환한다. 한글 trigram 검색이 동작하므로 이 질문은 닫는다(AC1 성능 테스트는 M1에서 검증).

## 미해결 질문

- 없음. (`pg_trgm` 한글 질문은 2026-12-01 해결됨, 위 참고)
