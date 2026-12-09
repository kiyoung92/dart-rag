# 데이터 모델

최종 수정: 2026-12-02

상태: 승인된 Phase 1 설계. `jobs` 테이블만 구현(M0), 나머지는 M1 예정. 모든 테이블은 M1에서 일괄 생성한다(ADR-010). 모든 타임스탬프는 UTC `timestamptz`, 영업일 날짜는 KST 기준 `date`.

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

- `corp`: `corp_code char(8) PK`, `corp_name`, `corp_name_eng`, `stock_code char(6) null`(영숫자 6자, 예: `0001A0`; 공백은 null, ADR-013), `modify_date date`, `first_seen_at`, `last_seen_at`. 인덱스: btree `stock_code`, GIN `corp_name gin_trgm_ops`. 검색: 숫자는 `stock_code` 접두, 문자는 `ILIKE '%q%'`, 정확 일치 > 접두 > 포함 순, 최대 20건.
- `corp_master_sync`: `id`, `started_at`, `finished_at`, `status`, `source_sha256`, `rows_total`, `inserted`, `updated`, `error_code`. 멱등(AC2): 직전 성공 sha256과 같으면 건너뛰고, 아니면 1,000건 배치 `ON CONFLICT (corp_code) DO UPDATE ... WHERE (cols) IS DISTINCT FROM (excluded cols)`. 파일에서 사라진 회사도 삭제하지 않는다.
- `workspace_member`: `id`, `corp_code`(FK corp), `role` in (`our`,`peer`), `effective_from`, `effective_to null`, `backfill_status`(`pending`,`running`,`done`,`paused_cap`), `backfill_completed_at`, `created_by`. 제약:
  - 부분 유니크 `(corp_code) WHERE effective_to IS NULL` (중복 금지, 우리 회사가 경쟁사도 겸할 수 없음)
  - 부분 유니크 `((true)) WHERE role='our' AND effective_to IS NULL` (우리 회사 최대 1)
  - 체크 `effective_to > effective_from`
  - "경쟁사 ≤10", "구성 후 우리 회사 정확히 1"은 `pg_advisory_xact_lock(hashtext('workspace'))` 하의 서비스 트랜잭션에서 강제(AC3). 이력은 삭제하지 않고 `effective_to`로 종료.

### 공시/알림

- `filing`(`rcept_dt`는 API 값을 사용하며 `rcept_no`에서 유도하지 않음 — ADR-016; `corp_cls`는 `list.json`/`company.json`에서 취득 — ADR-013): `rcept_no char(14) PK`(체크 `^\d{14}$`), `corp_code`, `corp_name`, `stock_code`, `corp_cls`, `report_nm`(원문), `base_report_nm`, `prefixes text[]`, `is_amendment bool`, `original_rcept_no null`(휴리스틱), `category text`, `classifier_version`, `flr_nm`, `rcept_dt date`, `rm`, `is_backfill bool`, `first_seen_at`, `first_seen_poll_run_id`, `raw jsonb`. 인덱스: `(rcept_dt DESC, rcept_no DESC)`, `(corp_code, rcept_dt DESC, rcept_no DESC)`, `(corp_code, base_report_nm, rcept_no)`, `(category)`.
- `alert`: `id`, `rcept_no UNIQUE`(FK filing, AC7), `corp_code`, `role_at_detection`, `category`, `created_at`, `read_at null`(워크스페이스 단위 읽음 상태). 인덱스 `(read_at) WHERE read_at IS NULL`, `(created_at DESC)`.
- `notification_delivery`: `id`, `alert_id`, `channel`(`slack`), `status`(`pending`,`sending`,`sent`,`failed`,`unknown`,`skipped`), `attempts`, `last_error`, `sent_at`. `UNIQUE (alert_id, channel)`.

### 폴링 상태

- `poll_run`: `id`, `kind`(`scheduled`,`manual`,`backfill`), `slot_start`, `started_at`, `finished_at`, `status`(`success`,`partial`,`halted`,`maintenance`,`failed`).
- `poll_company_run`: `poll_run_id`, `corp_code`, `status`, `pages`, `items_seen`, `items_new`, `attempts`, `error_class`, `dart_status`.
- `company_poll_state`: `corp_code PK`, `last_success_at`, `last_attempt_at`, `last_error_class`, `consecutive_failures`.

### 문서

- `filing_document`: `rcept_no PK`, `status`(`pending`,`fetched`,`not_found`,`extract_failed`,`deferred_cap`), `zip_sha256`, `zip_bytes bytea`, `zip_size`, `fetched_at`, `not_found_attempts`, `extractor_version`, `error`.
- `document_file`: `rcept_no`, `file_name`, `seq`, `encoding`, `text_sha256`, `char_count`. PK `(rcept_no, file_name)`.
- `document_paragraph`: `rcept_no`, `file_name`, `para_id`(예 `p00042`), `seq`, `kind`(`heading`,`para`,`table_row`), `text`(공백 정규화), `char_start`, `char_end`(파일 정규화 텍스트 기준), `section_path text[]`. PK `(rcept_no, file_name, para_id)`. 같은 바이트와 `EXTRACTOR_VERSION`이면 `para_id`는 결정적.

### 요약/LLM

- `filing_summary`: `id`, `rcept_no UNIQUE`, `status`(`queued`,`waiting_source`,`generating`,`ready`,`no_source`,`validation_failed`,`cap_exceeded`,`failed`,`disabled`), `provider`, `model_requested`, `model_used`, `prompt_version`(`filing-summary@1`), `source_text_sha256`, `input_chars`, `truncated`, `output_raw jsonb`, `input_tokens`, `output_tokens`, `stop_reason`, `error_class`, `created_at`, `completed_at`.
- `summary_bullet`: `id`, `summary_id`, `seq`, `text`.
- `citation`(제네릭): `id`, `owner_type`(`summary_bullet`; 이후 `qa_answer`), `owner_id`, `rcept_no`, `file_name`, `para_id`, `char_start`, `char_end`(문단 기준 상대), `quote`. 인덱스 `(owner_type, owner_id)`.
- `llm_call`: `id`, `called_at`, `kst_date`, `purpose`, `rcept_no`, `provider`, `model`, `status`, 토큰. 부분 유니크 `(rcept_no) WHERE purpose='filing_summary'`로 DB에서 rcept_no당 호출 ≤1 강제(AC22). 인덱스 `(kst_date, purpose)`.

### 운영

- `api_call_ledger`: `id bigserial`, `called_at`, `kst_date`, `endpoint`, `purpose`(`poll`,`backfill`,`document`,`master`,`spike`), `corp_code`, `rcept_no`, `http_status`, `dart_status`, `duration_ms`, `error_class`. HTTP 시도마다 1행(재시도 포함). 인덱스 `(kst_date, purpose)`. 키는 저장하지 않는다.
- `system_state`: `key PK`, `value jsonb`, `updated_at`. 키: `dart_halt` = `{reason: rate_limited|config_error|maintenance, until, dart_status, key_fingerprint}`(지문은 sha256(key) 앞 8 hex, 시작 시 지문이 다르면 `config_error` 자동 해제), `soft_cap_paused_date`.
- `jobs`: `id bigserial`, `queue`, `payload jsonb`, `status`(`queued`,`running`,`succeeded`,`failed`,`dead`), `priority int`, `run_after`, `attempts`, `max_attempts`, `locked_by`, `locked_until`, `dedupe_key null`, `last_error`, 타임스탬프. 부분 유니크 `(dedupe_key) WHERE status IN ('queued','running')`, 인덱스 `(queue, status, run_after, priority)`. 소비자는 `FOR UPDATE SKIP LOCKED`로 명시된 큐 목록만 claim.
- `admin_session`: `token_hash PK`, `created_at`, `expires_at`, `last_seen_at`.
- `login_attempt`: `ip_hash`, `attempted_at`, `success`. 인덱스 `(ip_hash, attempted_at)`.

### 이후 단계 (계획, Phase 1 범위 밖)

Phase 2: `document_chunk`(+ `embedding vector`), `qa_question`, `qa_answer`. Phase 3: `fin_raw_statement`, `account_mapping`, `fin_normalized_metric`. Phase 4: `ownership_report`.

## 마이그레이션 이력

M0에서 적용된 마이그레이션은 2개다. 커밋된 마이그레이션 파일은 앞으로 절대 수정하지 않는다(변경은 새 마이그레이션으로). 전체 Phase 1 스키마는 M1의 `0002`에서 생성한다.

| 날짜       | 파일                          | 변경 내용                                                       | 롤백 가능                                                  |
| ---------- | ----------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------- |
| 2026-12-01 | `drizzle/0000_extensions.sql` | 커스텀: `CREATE EXTENSION IF NOT EXISTS pg_trgm`                | 전진 전용                                                  |
| 2026-12-01 | `drizzle/0001_jobs_queue.sql` | `jobs` 테이블과 인덱스(아래 참고)                               | 전진 전용 (로컬은 `docker compose down -v`로 재생성)       |
| (계획, M1) | `drizzle/0002_*.sql`          | 나머지 전체 Phase 1 스키마                                      | 전진 전용                                                  |

### jobs 인덱스와 보존 (M0 구현)

- `jobs_claim_idx`: `(queue, priority DESC NULLS FIRST, run_after, id) WHERE status='queued'` (부분 인덱스, claim용)
- `jobs_dedupe_key_active_uq`: dedupe 키 부분 유니크(활성 상태 한정)
- lease 만료 회수용 인덱스 별도 존재
- 보존 삭제: 성공 14일, 실패/dead 60일(`JOB_RETENTION_SUCCEEDED_DAYS`, `JOB_RETENTION_FAILED_DAYS`), tick(30초)당 1000건 배치. `finished_at` 인덱스는 없다. 테이블이 100만 행 이상으로 커지면 부분 인덱스를 추가한다.

### pg_trgm 한글 (해결)

`show_trgm('엘앤에프')`는 `C.UTF-8` 로케일에서 trigram 5개를 반환한다. 한글 trigram 검색이 동작하므로 이 질문은 닫는다(AC1 성능 테스트는 M1에서 검증).

## 미해결 질문

- 없음. (`pg_trgm` 한글 질문은 2026-12-01 해결됨, 위 참고)
