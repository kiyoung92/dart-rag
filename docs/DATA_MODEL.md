# 데이터 모델

최종 수정: 2026-12-17

상태: 2026-12-17 P4-M3(이슈 #117)는 스키마·마이그레이션·인덱스 변경이 없다(최신은 계속 `0013_p4_ownership`). 지분 적재 계획기가 `hyslr`을 5개 연도 모두 받아 호출 공식이 `16 + P`가 됐다(아래 "지분·주주 데이터", [ADR-128](DECISIONS.md)). 이하 이력: 2026-12-17 P4-M1(이슈 #111)이 마이그레이션 `0013_p4_ownership`을 추가했다(지분 테이블 7개, create-only, 개발 DB 적용 2026-12-17, 아래 "지분·주주 데이터"). 이하 이력: 2026-12-16 P3-M4(이슈 #96)는 스키마·마이그레이션·인덱스 변경이 없다(최신은 계속 `0012_p3_fin_full_statement`). `fin_full_statement`의 의미만 두 가지 바뀐다: `000` + `list` 키 없음이 항목 실패가 되고([ADR-111](DECISIONS.md)), `rejected_count`가 방문자 읽기에도 공개된다([ADR-112](DECISIONS.md)). 2026-12-16 P3-M3(이슈 #90)로 마이그레이션 `0012_p3_fin_full_statement` 추가(최신, 개발 DB에 2026-12-16 `pg_dump` 백업 `dart_api-pre0012.dump`(저장소 밖) 뒤 적용 완료, 마이그레이션 이력 13행, `fin_key_account` 339,931행 유지): 새 테이블 `fin_full_statement`(전체 재무제표 스냅숏, 행 배열 jsonb)·`fin_raw_statement`(`rcept_no`별 원본 응답 jsonb)만 만든다. 기존 테이블 DDL·FK·보조 인덱스 없음(아래 "전체 재무제표", [ADR-103](DECISIONS.md)). 대체됨 (2026-12-16): ~~`0011`이 최신~~ 이전 최신 설명: 2026-12-15 P3-M1(이슈 #84)로 마이그레이션 `0011_p3_fin_key_account` 추가: 새 테이블 `fin_key_account`(주요계정 값)·`fin_load_period`(기간별 적재 상태)만 만든다. 기존 테이블 DDL·FK·보조 인덱스 없음(아래 "재무 주요계정"). 2026-12-14 P2-M5 이월 정리(이슈 #75)로 마이그레이션 `0010_p2_drop_chunk_trgm` 추가: 쓰이지 않는 `report_chunk_body_trgm_idx`(GIN)만 삭제한다. 데이터 변경 없음, `pg_trgm` 확장과 `corp_name_trgm_idx`는 유지([ADR-082](DECISIONS.md)). 2026-12-14 P2-M5(이슈 #72)는 스키마·마이그레이션·인덱스 변경이 없었다. 키워드 검색이 `pg_trgm` GIN 인덱스를 더 이상 쓰지 않게 됐다([ADR-076](DECISIONS.md)). 2026-12-11 P2-M3로 마이그레이션 `0009_p2_qa` 추가(`qa_question`·`qa_answer` 테이블, 대기 중 질문 1건 부분 유니크 인덱스, 기존 테이블 DDL 없음). 2026-12-10 P2-M2로 마이그레이션 `0008_p2_chunks` 추가(`report_chunk` 테이블(`vector(1024)` 임베딩, trigram GIN), `report`의 색인 메타데이터 열 4개와 CHECK 2개). 2026-12-10 P2-M1로 마이그레이션 `0007_p2_reports` 추가(`vector` 확장 생성, `report`·`report_discovery_state` 테이블, `filing.origin` 열). 2026-12-10 M6로 마이그레이션 `0006_m6_indexes` 추가(인덱스만: `jobs_dedupe_key_terminal_idx`, `alert_created_id_idx`, `alert_created_idx` 대체). 2026-12-03 하드닝 배치로 마이그레이션 `0005_audit_rate_limit` 추가(`admin_audit_log`, `rate_limit_bucket`, [ADR-034](DECISIONS.md), [ADR-035](DECISIONS.md)). 2026-12-03 관심 회사 전환으로 마이그레이션 `0004_watchlist` 추가(`workspace_member.large_holding_alert` 추가, `role`/`role_at_detection` 삭제, [ADR-033](DECISIONS.md)). M3에서 마이그레이션 `0003_llm_settings` 추가(`llm_settings`, `llm_provider_config` 2개 테이블 + `system_state` 키 `llm_ollama_models`). M2는 마이그레이션 없음. M1에서 전체 Phase 1 스키마(`drizzle/0002_phase1_schema.sql`, 20개 테이블 + M0의 `jobs`) 구현 완료. 아래 제약/인덱스는 구현 기준이며 계획과의 차이는 [ADR-019](DECISIONS.md)에 기록했다. 모든 테이블은 M1에서 일괄 생성한다(ADR-010; M3의 LLM 설정 테이블 2개 제외). 모든 타임스탬프는 UTC `timestamptz`, 영업일 날짜는 KST 기준 `date`. LLM 설정 테이블은 ER 다이어그램에 관계가 없다(독립 테이블).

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
  corp ||--o{ own_major_holding : "corp_code (FK 없음)"
  corp ||--o{ own_period_report : "corp_code (FK 없음)"
  own_period_report ||--o{ own_holder : "corp,year,reprt (FK 없음)"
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
  - 불변식: P2-M2 색인기는 `is_current`인 `queued`/`indexing` 행만 처리한다(대체된 이전 버전이 `queued`로 남아 있어도 색인하지 않는다).
  - 잠금 순서: `filing_document → filing_summary → report → report_chunk`.
  - 색인 메타데이터 열(P2-M2, `0008`, 모두 널 허용): `chunk_count integer`(청크를 만들면 설정, 체크 `report_chunk_count_chk` `chunk_count IS NULL OR chunk_count >= 0`), `chunker_version smallint`(`CHUNKER_VERSION`과 다르면 청크를 다시 만든다), `embed_model text`(ready이면 색인의 임베딩 모델, `indexing` 동안에는 목표 모델 — 준비 단계가 기록하고 `/status` 색인 진행률은 이 모델로 임베딩된 청크만 센다. `failed`로 바뀌면 비운다. `OLLAMA_EMBED_MODEL`과 글자 그대로 비교), `indexed_at timestamptz`. 체크 `report_ready_chk`: `index_status <> 'ready' OR (chunk_count, embed_model, indexed_at 모두 NOT NULL)`(P2-7의 DB 방어선).
  - 색인 전이(P2-M2): `queued → indexing`(청크 생성 후) `→ ready`(모든 청크에 현재 모델 임베딩이 있을 때만) 또는 `failed`(`error_code`: `embedding_unavailable`, `embedding_model_missing`, `embedding_invalid_response`, `no_text`, `index_interrupted` — `REPORT_INDEX_ERROR_CODES`, DB CHECK 없음). 관리자 재색인은 `failed → queued`. 임베딩 모델이 바뀌면 스윕이 현재 ready 보고서를 `queued`로 되돌리고 청크는 그대로 둔 채 임베딩만 제자리에서 다시 만든다. `chunker_version`이 `CHUNKER_VERSION`과 다른 현재 ready 보고서도 스윕이 `queued`로 되돌리고 준비 단계가 청크를 다시 만든다. 준비 단계는 실제 청크 수가 `chunk_count`와 다를 때도 청크를 다시 만든다. 스윕은 활성 작업 없이 `queued`인데 최신 종료 `report.index` 작업(`jobs_dedupe_key_terminal_idx`)이 `dead`인 현재 보고서를 `failed`(`index_interrupted`)로 바꾼다(tick당 최대 50건, 준비 단계 반복 실패가 숨지 않게). 대체된(`is_current=false`) 보고서는 ready가 아니면 부분 청크를 지우고 `indexing`이면 `queued`로 되돌린다. ready면 청크를 이력으로 남긴다(P2-M3은 `is_current`로 거른다). 원문이 다시 추출되면 보고서 행을 먼저 잠그고(`filing_document → report → report_chunk`) `waiting_source`가 아닌 모든 상태에서 메타데이터(`chunk_count`, `chunker_version`, `embed_model`, `indexed_at`)를 비운 뒤 청크를 지운다. 상태는 `indexing`/`ready`만 `queued`로 되돌리고 `queued`·`failed`는 그대로 둔다(PD-21: 색인은 현재 문단에 속한다).
  - 수용한 잔여 위험(P2-M2 db-reviewer DB3, 2026-12-10): 대체된(`is_current=false`) `ready`가 아닌 보고서의 부분 청크는 그 보고서의 `report.index` 작업이 실행될 때만 지워진다(준비 단계의 대체 중단 경로). 대체된 `failed` 보고서나 작업이 `dead`이거나 없는 보고서는 향후 정리 단계가 생길 때까지 청크를 남긴다. 청크는 `ON DELETE CASCADE`로만 사라지며, P2-M3 검색은 `is_current`와 `ready`로 걸러 영향이 없다. 저장 낭비만 있다(보고서당 최대 약 7–10 MB). `embed_model`은 `ready`에서는 색인의 모델, `indexing` 동안에는 목표 모델이고 `failed`·`no_text`·대체 중단·무효화에서는 NULL이다(코드 확인: `markFailed`, 스윕 `index_interrupted`).
- `report_chunk`(P2-M2, `0008`, 청크 1개당 1행, 임베딩은 같은 행): `report_id bigint NOT NULL`(FK `report(id)` ON DELETE CASCADE), `chunk_no integer`(0부터, 파일 순서를 따라 보고서 전체에서 이어지는 번호), `file_name text`(청크는 파일 1개 안, P2-4), `start_seq`·`end_seq integer`(같은 파일의 문단 `seq` 범위, 양끝 포함. `para_id`가 `'p' + 5자리 seq`라 PK 범위로 문단을 다시 읽는다. 2,000자(`CHUNK_MAX_CHARS`)를 넘는 문단은 문장 경계로 조각을 나눠 연속된 여러 청크에 들어가며, 이 조각 청크는 그 문단 seq를 범위로 가지므로 다시 읽은 문단 전체가 `body`보다 길 수 있다), `heading_path text[] DEFAULT '{}'`(항목당 최대 60자), `table_context text null`(표로 시작하는 청크만, 최대 80자), `body text`(문단을 `\n`으로 이은 인용·키워드 검색 대상. 청커 불변식: 모든 `body`는 2,000자 이하이고, 1,000자(`CHUNK_TARGET_CHARS`)를 넘는 것은 긴 본문 문단 1개(또는 그 조각) 앞에 절 제목만 병합된 청크와 매우 긴 절 제목 1개만 담은 청크뿐이다. 임베딩 입력(`buildEmbedText`)은 머리말을 붙여도 2,275자 이하로, Ollama 기본값에서 bge-m3 입력 1개당 실제 한도인 2,048 토큰(`num_batch`) 안에 든다(실측 최대 0.756 토큰/글자)), `embedding vector(1024) null`, `embedding_model text null`, `embedded_at timestamptz null`. PK `(report_id, chunk_no)`(보고서 범위 정확 검색, ADR-054), GIN `report_chunk_body_trgm_idx` `(body gin_trgm_ops)`는 `0008`에서 만들었으나(P2-M3 키워드 검색용) P2-M5부터 Q&A가 쓰지 않아([ADR-076](DECISIONS.md)) `0010`에서 삭제했다([ADR-082](DECISIONS.md)). 평가 스크립트의 K0(`<%`)·K4(`<<%`)는 인덱스 없이 보고서 범위 행을 필터로 평가한다(순위 동일, 지연 시간은 P2-M5 기록과 비교 불가). 인덱스는 PK만 있다. HNSW·IVFFlat 없음. 체크: `report_chunk_no_chk` `chunk_no >= 0`, `report_chunk_seq_chk` `start_seq >= 0 AND end_seq >= start_seq`, `report_chunk_body_chk` `length(body) > 0`, `report_chunk_embedding_chk`(임베딩 세 열이 모두 null이거나 모두 값이 있음). 임베딩 입력 문장은 `heading_path`·`table_context`·`body`로 결정적으로 다시 만들므로 저장하지 않는다(`buildEmbedText`). 용량: 큰 보고서 1건에 약 1,200행, 행당 벡터 4.1KB + 본문 약 1KB, 보고서당 약 7–10MB(`0010` 이전에는 GIN이 더해졌다).
- `report_discovery_state`(회사별 탐색 기록): `corp_code char(8) PK`(FK `corp`), `last_attempt_at`, `last_success_at`, `last_error_class`(`soft_cap`, `halted`, `partial_list`, DART `errorClass`, `internal_error`=예상하지 못한 비 DART 오류), `consecutive_failures integer DEFAULT 0`(체크 `>= 0`). 스케줄러 스윕이 트리거(성공 기록 없음, 재추가, 마지막 성공 이후 `origin='list'` 사업보고서)와 재시도 간격(15분/1시간/6시간/24시간)을 판단한다. 예상하지 못한 오류(`internal_error`, 오류는 그대로 전파되어 작업은 `failed`)는 연속 실패로 세어 간격이 늘어나고, 소프트 상한·halt와 취소(abort)는 연속 실패로 세지 않는다. 컬럼은 CHECK 없는 `text`다.
- `api_call_ledger.purpose`에 `report_discovery` 추가(코드 수준, DB CHECK 없음). 소프트 상한 대상이다. 보고서 원문 다운로드는 `document`로 기록한다.
- `vector` 확장은 `0007`에서 생성하고 벡터 열은 `0008`의 `report_chunk.embedding`이 처음 쓴다.

### 사업보고서 Q&A (P2-M3, 마이그레이션 `0009`)

- `qa_question`(질문 1건당 1행): `id bigserial PK`(이력은 `id DESC`, 추가 인덱스 없음), `report_id bigint NOT NULL`(FK `report(id)`, CASCADE 없음 — 보고서는 지우지 않는다), `question text NOT NULL`(공백 정리(`normalizeText`)한 질문. 체크 `qa_question_text_chk` `char_length(question) BETWEEN 1 AND 500`. 라우트는 JS 길이(UTF-16) ≤ 500을 검사하므로 PG `char_length` ≤ 500이 함께 성립), `status text NOT NULL DEFAULT 'queued'`(체크 `qa_question_status_chk`: `queued`,`generating`,`ready`,`no_evidence`,`validation_failed`,`cap_exceeded`,`failed`), `error_class text null`(고정 코드만, DB CHECK 없음 — 요약 규약), `provider`·`model_requested`·`model_used`·`prompt_version`(`report-qa@1`)·`embed_model text null`(질문 임베딩에 쓴 모델, 진단용), `llm_call_id bigint null`(FK `llm_call(id)`, 유니크 `qa_question_llm_call_uq` — 질문당 호출 ≤1), `context_chunks`·`input_chars`·`input_tokens`·`output_tokens integer null`, `stop_reason text null`, `dropped_statements`·`dropped_citations integer NOT NULL DEFAULT 0`(체크 `qa_question_dropped_chk` 둘 다 ≥ 0, 하나라도 > 0이면 일부 제외), `output_raw jsonb null`(봉투 `{v:1, text(≤65,536자), validation:{droppedCitations, droppedStatements, numberWarnings, failure}, retrieval:{used[], vector, keyword, keywords}}`, 관리자 진단용이며 웹 쿼리는 선택하지 않는다), `created_at timestamptz NOT NULL`, `started_at`·`completed_at timestamptz null`.
  - `qa_question_pending_uq`: 상수 식 `((true))`에 대한 부분 유니크 인덱스 `WHERE status IN ('queued','generating')`. 대기 중 질문은 전체에서 최대 1건(D9, P2-11)을 DB가 강제한다. 라우트는 먼저 조회로 409 `already_pending`을 돌려주고, 동시 요청 경합은 이 인덱스의 `23505` 위반을 `already_pending`으로 바꾼다.
  - 체크 `qa_question_terminal_chk`: `(status IN ('queued','generating')) = (completed_at IS NULL)`. 체크 `qa_question_call_chk`: `status NOT IN ('ready','no_evidence','validation_failed') OR llm_call_id IS NOT NULL`(이 결과는 제공자 응답이 있어야 한다).
  - 전이: `queued → generating → ready | no_evidence | validation_failed | cap_exceeded | failed`. 스윕은 작업 없이 남은 `queued`·`generating`을 `failed/lease_expired`로 바꾼다. 일부 문장·인용을 버린 답변은 `ready` + 버린 수 > 0이다.
  - `error_class` 어휘: `failed` — `llm_disabled`, `report_not_ready`, `context_budget_too_small`(발췌 예산이 `QA_MIN_CONTEXT_CHARS`=1,000자 미만인 설정이면 임베딩 전에 판정, 그 이상이어도 검색 후 발췌가 0개이고 예산 초과로 건너뛴 후보가 1개 이상이면 같은 코드. `LLM_MAX_INPUT_CHARS`·`OLLAMA_NUM_CTX`·`LLM_MAX_OUTPUT_TOKENS` 설정 문제), `embedding_unavailable`, `embedding_model_missing`, `embedding_invalid_response`, `aborted`, `lease_expired`와 `LLM_ERROR_CODES`(설정·제공자 오류). `validation_failed` — `invalid_json`, `schema_mismatch`, `statement_count`, `statement_length`, `citation_count`, `refusal`. `no_evidence` — `model_no_evidence`, `no_valid_citations`. `cap_exceeded`는 `NULL`. 제공자·임베딩 오류 문구는 저장하지 않는다.
  - 삭제: `generating`이 아니면 관리자가 지울 수 있다. `citation`(`owner_type='qa_answer'`)을 먼저 지우고 질문을 지우면 `qa_answer`는 CASCADE된다. `llm_call` 행은 남긴다(원장, 일일 상한 집계). `queued` 질문을 지우면 그 `qa.answer` 작업은 클레임할 행이 없어 외부 호출 없이 끝난다.
- `qa_answer`(답변 문장 1개당 1행, 이름은 `citation.owner_type='qa_answer'`와 맞춘다 — `owner_id = qa_answer.id`): `id bigserial PK`, `question_id bigint NOT NULL`(FK `qa_question(id)` ON DELETE CASCADE), `seq integer NOT NULL`(체크 `qa_answer_seq_chk` 1..5), `text text NOT NULL`(체크 `qa_answer_text_chk` `char_length` 1..300), `number_warning boolean NOT NULL DEFAULT false`(D7: 문장의 숫자가 그 문장의 검증된 인용에 모두 있지 않으면 true. 숫자 때문에 문장을 버리지는 않는다). 유니크 `qa_answer_question_seq_uq (question_id, seq)`. `ready`일 때만 저장한다.
- `citation`(DDL 없음): Q&A 인용은 `owner_type='qa_answer'`, `rcept_no` = 질문 대상 보고서의 `rcept_no`(원문 뷰어가 이 값으로 인용을 확인한다). 소유자 FK가 없으므로 저장·삭제 때 명시적으로 지운다.
- `llm_call`(DDL 없음): Q&A 호출은 `purpose='qa_answer'`, `rcept_no` = 보고서의 `rcept_no`(감사용), `model` = 요청한 모델. 예약 트랜잭션에서 `pending`으로 넣고 같은 트랜잭션에서 `qa_question.llm_call_id`에 연결한 뒤 커밋 후에만 제공자를 호출한다(P2-13). 응답이 오면 `succeeded`(검증 실패여도), 전송 오류면 `failed`, 스윕이 `failed/lease_expired`로 정리한다. 일일 상한은 `QA_DAILY_CAP`이며 오늘(KST) `purpose='qa_answer'` 행만 센다(advisory lock 키 `qa_daily_cap`, 요약 `llm_daily_cap`과 별도). 요약 상한(`LLM_DAILY_CAP`)은 `filing_summary`만 센다. 두 집계 모두 `llm_call_kst_date_purpose_idx`를 쓴다.
- 저장 실패 위생: 저장 트랜잭션이 예상하지 못한 DB 오류로 실패하면 `jobs.last_error`에는 고정 메시지만, 로그(`qa.persist_failed`)에는 고정 코드·SQLSTATE 5자·생성자 이름(`errName`)·id만 남긴다. `stop_reason`과 `output_raw.text`는 NUL과 짝 없는 서로게이트를 정리한 뒤 저장한다([ADR-071](DECISIONS.md)).
- 잠금 순서: 생성 실패 트랜잭션과 스윕은 `llm_call → qa_question`, 저장과 삭제는 `qa_question(FOR UPDATE) → qa_answer → citation`. 호출 성공(`succeeded`) 갱신은 저장 트랜잭션 전의 별도 문장이므로 순환이 없다. 질문 등록은 `report`를 `FOR SHARE`로 잠근다.
- 감사 기록(TS 유니온 확장만, DDL 없음): `qa.ask`(target = `rcept_no`, detail `{questionId, reportId, jobId}`), `qa.question_delete`(target = `rcept_no`, detail `{questionId, reportId, status}`). 질문 원문은 넣지 않는다.
- 검색(코드 규약, 스키마 변경 없음): 벡터 다리는 `report_chunk` PK 접두(`report_id`) 정확 검색 상위 50, 키워드 다리는 P2-M5부터 정확 부분 문자열 IDF(`strpos(lower(body), lower(키워드)) > 0`, 점수 `Σ ln((N+1)/(df+0.5))·(1+ln tf)`, GIN 미사용, PK 접두 `report_id` 범위만 읽음) 상위 50(종전 `k <% body` + `word_similarity`는 대체됨 2026-12-14, ADR-076), 둘 다 `report.is_current AND index_status='ready'` 조인으로 보고서 1건 범위다. 문단은 `paraIdOf(seq)`로 만든 `(file_name, para_id)` 목록으로 `document_paragraph` PK 조회한다(`unnest(text[], text[])`로 배열 2개를 바인딩해 파라미터 수가 상수, 수정 사이클 1). 실제 보고서(청크 1,187개, 질문 14개 + 8키워드 프로브)에서 키워드 다리 풀링 p95는 이전(`word_similarity`) 265.4 ms에서 34.5 ms(대소문자 접기 포함)로, 벡터 다리는 5.6 ms다([평가 결과](research/2026-12-14-p2-m5-qa-eval.md), [ADR-076](DECISIONS.md)). 비용은 보고서의 청크 수에 선형이다. 이전 기록(P2-M3의 0.72–0.89초, 중앙값 724–760 ms)은 P2-M5 재측정에서 재현되지 않았다(대체됨 2026-12-14).

### 재무 주요계정 (P3-M1, 마이그레이션 `0011`)

- `fin_key_account`(회사·회계연도·보고서·기준·계정 키당 1행, `fnlttMultiAcnt.json` 응답): `corp_code char(8)`, `bsns_year smallint`, `reprt_code char(5)`(P3-M1은 `11011` 사업보고서만 적재), `fs_div char(3)`(`CFS` 연결, `OFS` 별도), `account_key text`(TS 고정 집합 `FIN_ACCOUNT_KEYS`, `src/core/financials/accounts.ts`. `(sj_div, account_nm)`을 키로 바꾼다. 같은 이름이 두 번 나오는 `당기순이익(손실)`은 회사·기준 안에서 `ord`가 작은 행이 `net_income`, 큰 행이 `net_income_secondary`. `영업이익`과 `영업이익(손실)`은 별도 키. 모르는 계정명은 버리고 개수만 로그에 남긴다), `sj_div text`(원문 구분 BS/IS), `account_nm text`(원문 계정명, 출처), `ord smallint`, `currency char(3)`, `rcept_no char(14)`(값의 출처 접수번호, 정정이 있으면 최신), `thstrm_dt text`(원문 기간 문자열), `period_start date null`(손익 기간 시작, BS는 null), `period_end date null`(기준일·기간 종료일, 해석 실패면 null), `thstrm_amount bigint null`(원 단위 정확 정수. `-`·빈 값·해석 불가·int64 범위 밖은 null이며 0으로 바꾸지 않는다, P3-5), `updated_at timestamptz`. PK `fin_key_account_pk (corp_code, bsns_year, reprt_code, fs_div, account_key)`. 체크: `corp_code ~ '^[0-9]{8}$'`, `bsns_year BETWEEN 2000 AND 2100`, `reprt_code IN ('11011','11012','11013','11014')`, `fs_div IN ('CFS','OFS')`, `account_key ~ '^[a-z][a-z0-9_]{0,63}$'`(키 추가는 마이그레이션 불필요, ADR-010 방식), `sj_div IN ('BS','IS','CIS','CF','SCE')`, `ord >= 0`, `currency ~ '^[A-Z]{3}$'`, `rcept_no ~ '^[0-9]{14}$'`, `period_start <= period_end`(둘 다 있을 때). `corp`에 FK 없음(`filing.corp_code`와 같은 방식, ADR-019). 보조 인덱스 없음(P3-M2가 측정 후 추가).
  - 당기 값(`thstrm_amount`)만 저장한다. 각 연도 값은 그 연도의 호출에서만 읽는다(ADR-089, 전기·전전기 열은 저장하지 않는다). 원문 응답은 저장하지 않는다(출처는 `rcept_no` + `thstrm_dt`).
  - 쓰기: 배치(≤100개 회사) 응답마다 한 트랜잭션. 요청한 회사의 행만 남기고, 회사별 최대 `rcept_no` 행만 쓰며, 같은 키는 `ord`가 작은 행 하나로 줄인 뒤 1,000행 단위 `INSERT … ON CONFLICT (PK) DO UPDATE … WHERE (원문 열들) IS DISTINCT FROM (excluded.…)`로 upsert한다. 같은 응답으로 다시 실행하면 0행이 바뀐다(`updated_at` 포함, P3-2). 정정으로 `rcept_no`가 바뀌면 값과 출처를 덮어쓴다(P3-6). 이번 응답에서 매핑된 행이 1개 이상 나온 `(corp_code, fs_div)` 조합에 한해, 응답에 없는 `account_key` 행을 지운다. 응답에 없는 회사(013, 실패)와 행이 모두 모르는 계정명인 회사·기준(계정명 변경 등)의 행은 지우지 않는다. 응답에 있지만 형식 오류로 버린 행이 아는 계정명이면 그 키의 저장된 값도 지우지 않고 유지한다(`당기순이익(손실)`이면 `net_income`, `net_income_secondary` 둘 다).
  - 금액은 drizzle에서 JS `bigint`로 읽힌다. DTO는 문자열로 직렬화해야 한다(P3-M2 몫, P3-M1 DTO에는 금액이 없다).
  - 용량: 연도당 약 7만 행(2025년 73,923행), 5년 약 36만 행 ≈ 85MB(힙 + PK), 연도 추가마다 약 17MB.
- `fin_load_period`(기간(`bsns_year` × `reprt_code`)당 1행, 적재 상태와 재개 커서): `bsns_year smallint`, `reprt_code char(5)`, `status text`(체크 `running`,`paused`,`completed`,`failed`), `stop_reason text null`(`src/lib/fin-bulk.ts`의 `FIN_STOP_REASONS`: `soft_cap`,`rate_limited`,`maintenance`,`config_error`,`aborted`,`yielded`,`internal_error`. DB CHECK 없음), `pass_started_at`, `last_attempt_at timestamptz NOT NULL`, `last_completed_at timestamptz null`(패스를 끝까지 마친 마지막 시각, /status "마지막 완료"), `cursor_corp_code char(8) null`(이번 패스에서 마지막으로 끝낸 배치의 마지막 `corp_code`. 재개는 이보다 큰 코드부터 → 끝낸 배치를 다시 호출하지 않는다, P3-3), `corp_count integer`(데이터 있는 회사 수, 패스 종료·중단 때 재계산), `batches_ok`·`batches_no_data`·`batches_failed integer`(이번 패스 집계. 완료된 기간의 `batches_failed > 0`이면 대상 창의 모든 연도에서 완료 후 `FIN_BULK_REFRESH_DAYS`일 뒤 또는 관리자 수동 갱신 때 패스 전체를 다시 실행한다), `failures jsonb DEFAULT '[]'`(관리자 전용 최근 50건 `[{first, last, size, errorClass, dartStatus, at}]`, 메시지·본문 없음, 새 패스 시작 때 비운다. 웹 쿼리는 방문자에게 이 열을 선택하지 않는다, ADR-047), `updated_at`. PK `fin_load_period_pk (bsns_year, reprt_code)`. 체크: 연도·보고서 코드 범위, 상태 집합, 커서 형식, 집계 ≥ 0, `jsonb_typeof(failures) = 'array'`.
  - 대상 기간: L = KST 연도 − 1. 첫 적재는 L … L−(`FIN_BULK_YEARS`−1)(기본 5개), 주간 갱신은 {L, L−1}(`FIN_BULK_REFRESH_DAYS`, 기본 7일). 창에서 빠진 연도의 값과 행은 남는다.
- `api_call_ledger`(DDL 없음): 용도 `fin_bulk`(TS 유니온 확장만, 소프트 상한 대상), 엔드포인트 `fnlttMultiAcnt.json`, 배치 호출이라 `corp_code`는 null.
- `jobs`(DDL 없음): 큐 `fin.bulk_load`(dart 레인, 우선순위 −10, dedupe 키 `fin.bulk_load`로 활성 작업 최대 1건, P3-19).

### 요약/LLM

- `filing_summary`: `id`, `rcept_no UNIQUE`, `status`(`queued`,`waiting_source`,`generating`,`ready`,`no_source`,`validation_failed`,`cap_exceeded`,`failed`,`disabled`), `provider`, `model_requested`, `model_used`, `prompt_version`(`filing-summary@1`), `source_text_sha256`, `input_chars`, `truncated`, `output_raw jsonb`, `input_tokens`, `output_tokens`, `stop_reason`, `error_class`, `created_at`, `completed_at`. 체크: status 집합. 유니크 `filing_summary_rcept_no_uq`.
- `summary_bullet`: `id`, `summary_id`(FK ON DELETE CASCADE), `seq`, `text`. 유니크 `summary_bullet_summary_seq_uq` `(summary_id, seq)`.
- `citation`(제네릭): `id`, `owner_type`(`summary_bullet`; P2-M3부터 `qa_answer`), `owner_id`, `rcept_no`, `file_name`, `para_id`, `char_start`, `char_end`(문단 기준 상대), `quote`. 체크: `owner_type IN ('summary_bullet','qa_answer')`, `char_start >= 0 AND char_end >= char_start`. 인덱스 `citation_owner_idx`. 제네릭 소유자라 FK가 없으므로 재생성 시 인용을 명시적으로 삭제해야 한다(M4).
- `llm_call`: `id`, `called_at`, `kst_date`, `purpose`, `rcept_no`, `provider`, `model`, `status`, `input_tokens`, `output_tokens`, `error_class`. 부분 유니크 `llm_call_filing_summary_uq` `(rcept_no) WHERE purpose='filing_summary'`로 DB에서 rcept_no당 호출 ≤1 강제(AC22). 체크: `llm_call_filing_summary_rcept_chk`(`purpose <> 'filing_summary' OR rcept_no IS NOT NULL`), `llm_call_status_chk`(`pending/succeeded/failed`). `purpose`에는 닫힌 CHECK가 없다(Phase 2 확장, P2-M3부터 TS 유니온 `LlmCallPurpose` = `filing_summary` | `qa_answer`). 인덱스 `llm_call_kst_date_purpose_idx`. M4 규약은 [ADR-020](DECISIONS.md).

### M5 사용 규약 (스키마 변경 없음, [ADR-042](DECISIONS.md) ~ [ADR-044](DECISIONS.md))

- `filing_document`: 알림 훅이 `pending`으로 만들고 `document.fetch`가 `fetched`/`not_found`/`extract_failed`/`deferred_cap`으로 바꾼다. 014 재시도는 `not_found_attempts`가 기준이다(`pending` + `error='dart_014'`). 소프트 상한이면 `deferred_cap`(`error='soft_cap'`), halt면 `pending`(`error='halted'`). `error`는 고정 코드(`dart_013`, `dart_014`, `dart_<status>`, `fetch_failed`, `invalid_response`, `too_large`, `zip_corrupt`, `too_many_entries`, `unzipped_too_large`, `unsafe_entry_name`, `no_entries`, `no_paragraphs`, `too_many_paragraphs`, `abandoned`)만 쓴다. 성공 시 `zip_sha256`, `zip_size`, `zip_bytes`, `extractor_version`을 저장하고 `zip_bytes`는 영구 보관한다.
- `document_file`/`document_paragraph`: 성공 트랜잭션에서 기존 파일 행을 지우고(문단은 CASCADE) 다시 넣는다(멱등). `para_id`는 파일별 `p00000`부터, 파일 텍스트는 정규화된 문단을 `\n`으로 이은 것이며 `char_start/char_end`는 그 안의 오프셋이다. `section_path`는 v1에서 빈 배열이다. 파일 순서 `seq`는 해제 크기 내림차순 → 이름 오름차순.
- `filing_summary`: 알림 훅이 `queued`(제공자 `none`이면 `disabled`, `completed_at` 설정)로 만들고 상태가 `queued → waiting_source/generating → ready | validation_failed | no_source | failed | cap_exceeded`로 바뀐다. `error_class`는 고정 어휘(`src/core/summaries/codes.ts`)만 쓴다. `output_raw`(jsonb)는 `{v:1, text(≤65,536자), validation:{droppedCitations, droppedBullets, failure}}` 봉투이며 웹 쿼리는 `validation`의 두 정수만 읽고 `text`는 선택하지 않는다. M5 이전 알림과 `none` 상태에서 만들어진 알림은 행이 없을 수 있다(P3).
- `summary_bullet`/`citation`: `ready`일 때만 저장. 저장 전 방어적으로 기존 `citation`(`owner_type='summary_bullet'`)과 `summary_bullet`을 명시적으로 지운다(ADR-020의 명시적 삭제 규칙, 재생성은 없지만 안전장치). 인용은 입력 순서상 첫 출현 문단에 매핑한다.
- `llm_call`: `purpose='filing_summary'` 행을 제공자 호출 **전** `pending`으로 삽입(부분 유니크로 `rcept_no`당 1건), 응답이 오면 `succeeded`(검증 실패여도), 전송 오류면 `failed`, 스윕이 멈춘 `pending`을 `failed/lease_expired`로 바꾼다. `llm_call.model`은 요청한 모델이고 실제 모델은 `filing_summary.model_used`에만 있다. 오늘(KST) 행 수가 `LLM_DAILY_CAP` 이상이면 새 호출을 만들지 않는다(`pg_advisory_xact_lock`으로 직렬화).

### 운영

- `api_call_ledger`: `id bigserial`, `called_at`, `kst_date`, `endpoint`, `purpose`(코드에서 검증하는 TS 유니온: `poll`,`backfill`,`document`,`master`,`market_sync`(M2 추가, 소프트 상한이 차단),`spike`,`report_discovery`(P2-M1),`fin_bulk`(P3-M1, 소프트 상한이 차단),`ownership`(P4-M1, 소프트 상한이 차단); DB CHECK 없음, ADR-019), `corp_code`, `rcept_no`, `http_status`, `dart_status`, `duration_ms`, `error_class`. HTTP 시도마다 1행(재시도 포함). 인덱스 `api_call_ledger_kst_date_purpose_idx` `(kst_date, purpose)`, `api_call_ledger_called_idx` `(called_at DESC)`. 키는 저장하지 않는다.
- `system_state`: `key PK`, `value jsonb`, `updated_at`. 키: `dart_halt` = `{reason: rate_limited|config_error|maintenance, until(ISO 또는 null), dartStatus, dartMessage(마스킹됨), keyFingerprint, setAt}`(JSON 키는 camelCase)(지문은 sha256(key) 앞 8 hex, 시작 시 지문이 다르면 `config_error` 자동 해제), `soft_cap_paused_date`, `market_sync`(M2, 아래), `slack_notify`(M4, 아래).
  - `slack_notify` 값(camelCase, M4): `{enabled: boolean, maxRetries: 0–10 정수, reportedAt: ISO}`(`SYSTEM_STATE_KEYS.slackNotify`, 타입 `SlackNotifyStateValue`, `src/db/schema/ops.ts`). 워커가 부팅 때 최선 노력으로 upsert하며 웹훅 URL은 절대 저장하지 않는다. `parseSlackNotifyStateValue`는 잘못된 값에 `null`을 돌려주고 추가 키를 버린다. 웹은 이 값으로 상태 페이지의 Slack 사용 여부를 보여주고(`null`이면 "워커 보고 없음") 전역 배너는 만들지 않는다.
  - `market_sync` 값(camelCase): `{status(running|success|partial|halted|failed), startedAt, finishedAt|null, updatedCount, remainingUnknown|null, error(고정 코드 또는 null), lastSuccessAt|null, phaseAPages?, phaseAUpdated?, phaseBCalls?, phaseBUpdated?, phaseACompletedAt?, phaseBCursor?}`(타입 `MarketSyncStateValue`, `src/db/schema/ops.ts`). `error`는 `src/lib/market-sync-errors.ts`의 `MARKET_SYNC_ERROR_CODES`(`soft_cap`, `rate_limited`, `config_error`, `maintenance`, `aborted`, `yielded_to_poll`, `call_limit_reached`, `phase_a_failed`, `phase_b_failed`, `internal_error`)만 기록. `phaseACompletedAt`이 `MARKET_SYNC_INTERVAL_DAYS` 이내이면 재시도에서 Phase A 생략, `phaseBCursor`(마지막 시도 `corp_code`) 다음부터 Phase B 재개.
- `jobs`: `id bigserial`, `queue`, `payload jsonb`, `status`(`queued`,`running`,`succeeded`,`failed`,`dead`), `priority int`, `run_after`, `attempts`, `max_attempts`, `locked_by`, `locked_until`, `dedupe_key null`, `last_error`, 타임스탬프. 부분 유니크 `(dedupe_key) WHERE status IN ('queued','running')`, 인덱스 `(queue, status, run_after, priority)`. 소비자는 `FOR UPDATE SKIP LOCKED`로 명시된 큐 목록만 claim. `priority` 사용(M2): `poll.run` 10, `master.market_sync` −10, `fin.bulk_load` −10(P3-M1), 나머지 0. P2-M2(D10): llm 레인은 `summary.generate` 10, `report.index` 0, `qa.answer` 20(P2-M3). 업그레이드 전에 이미 대기 중이던 `summary.generate` 행은 0으로 남는다. 양보(yield, P2-M2): 핸들러가 `YIELD_JOB`을 돌려주면 작업을 `queued`로 되돌리고 `max_attempts`를 1 올린다(`attempts`는 그대로라 펜싱이 유지되고 실패 예산은 줄지 않으며 dedupe 키는 계속 활성). 그래서 색인 작업 행의 `max_attempts`는 보고서 1건에 약 20까지 커질 수 있다. 양보 후 재클레임도 `attempts`를 올리므로 러너 기본 백오프(`attempts` 기준)는 양보 횟수만큼 커진다. 그래서 `report.index`는 재시도 가능한 임베딩 실패의 백오프를 실패 순번 `failureOrdinal = attempts - (max_attempts - 3)`(최소 1)으로 계산해 `RetryJobError`로 넘긴다(1 → 2 → … 분, 상한 10분, 실패 예산 3회 그대로). 그 밖의 예상하지 못한 오류(DB 오류, 마무리 검증 실패)는 러너 기본 백오프를 쓴다. 백필 재개는 dedupe 키 `backfill:<memberId>`이며 최근 dead/failed가 있으면 15분/1시간/6시간/24시간으로 재큐 지연을 늘린다.
- `admin_session`: `token_hash char(64) PK`(= HMAC-SHA256(`SESSION_SECRET`, 토큰), ADR-021), `created_at`, `expires_at`, `last_seen_at`. 인덱스 `admin_session_expires_idx`. 만료 세션은 워커 tick이 삭제.
- `login_attempt`: `id`, `ip_hash`(HMAC 해시; `TRUSTED_PROXY_HOPS=0`이면 상수 `direct` 키의 해시), `attempted_at`, `success`. 인덱스 `login_attempt_ip_time_idx` `(ip_hash, attempted_at)`, `login_attempt_failed_time_idx` `(attempted_at) WHERE success = false`(전역 상한/정리용). 24시간 지난 행은 워커 tick이 삭제.

### 감사/요청 제한 (하드닝 배치, 마이그레이션 `0005`)

- `admin_audit_log`(`0005`): 관리자 설정 변경 감사 기록. `id bigserial PK`, `occurred_at timestamptz NOT NULL`(앱 시계), `actor text NOT NULL`(현재 라우트는 `'admin'`), `action text NOT NULL`(TS 유니온 `ADMIN_AUDIT_ACTIONS`, DB CHECK 없음; 현재 `workspace.large_holding_alert_set`, M6부터 `poll.run_now`, `dart_halt.clear`, P2-M2부터 `report.reindex`, P2-M3부터 `qa.ask`, `qa.question_delete`(TS 유니온 확장만, DDL 없음)), `target text NULL`(회사 코드 등 공개 식별자), `detail jsonb NOT NULL DEFAULT '{}'`(현재 `{memberId, from, to}`). 인덱스 `admin_audit_log_occurred_idx` `(occurred_at DESC NULLS LAST)`. FK 없음(멤버십 이력보다 오래 남도록 의도). 비밀값, IP, 세션 정보는 저장하지 않는다. 쓰기는 `recordAdminAudit`(`src/core/audit/admin-audit.ts`)가 **같은 트랜잭션**에서 수행한다. `setLargeHoldingAlert`는 워크스페이스 advisory lock 안에서 값이 실제로 바뀔 때만 1행을 쓴다(동일 값, 404, 롤백이면 0행). 읽기 화면과 보존 삭제는 없다(실제 토글당 1행이라 증가량이 작다). `llm.active_provider_changed`를 이 테이블로 옮기는 작업은 보류했다.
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

### 전체 재무제표 (P3-M3, 마이그레이션 `0012`)

- `fin_full_statement`(회사·회계연도·보고서·기준당 스냅숏 1행, `fnlttSinglAcntAll.json` 응답 1건): `corp_code char(8)`, `bsns_year smallint`, `reprt_code char(5)`(P3-M3은 `11011` 사업보고서만), `fs_div char(3)`(`CFS`, `OFS`, 요청 인자. 응답에는 없다), `status text`(체크 `ok`,`no_data`,`failed`. `ok` = 행 있음, `no_data` = 013 또는 `000` + 빈 목록, `failed` = 한 번도 성공하지 못한 채 실패. `000`인데 `list` 키가 없거나 배열이 아닌 응답(P3-M4 H3, [ADR-111](DECISIONS.md))은 클라이언트가 `DartInvalidResponseError`로 막아 항목 실패 `invalid_response`가 되고 기존 `ok`·`no_data` 스냅숏과 `fin_raw_statement`를 그대로 둔다(`list: []`는 `no_data`), `000`인데 행을 모두 버린 응답은 `no_data`로 덮지 않고 항목 실패 `all_rows_rejected`, 저장 중 PostgreSQL 데이터 예외(22P05·22P02·22021)는 항목 실패 `unstorable_response`로 기록해 이미 받은 행과 상태를 그대로 둔다), `rcept_no char(14) null`(행의 출처 접수번호, `ok`이면 필수), `currency char(3) null`(첫 행의 통화), `rows jsonb DEFAULT '[]'`(정규화 행 배열, 응답 순서 그대로. 원소 `{sj, id, nm, detail, ord, amt, cur?}`: `sj` = `sj_div`, `id` = `account_id`(표준 `ifrs-full_*`/`dart_*` 또는 `-표준계정코드 미사용-`), `nm` = `account_nm`, `detail` = `account_detail`(자본변동표 구성요소, 그 밖은 `-`), `ord` = 원문 순번(정수 또는 null), `amt` = 당기 금액(원 단위 정확 정수 **문자열** `^-?\d+$` 또는 null. JSON 숫자로 두면 pg 드라이버가 2^53 초과 값을 반올림하므로 문자열만 쓴다. `''`·`-`는 null, 형식 오류·int64 범위 밖도 null이며 0으로 바꾸지 않는다), `cur` = 스냅숏 통화와 다른 행만. 형식은 `src/lib/fin-full.ts`의 zod 스키마로 쓰기·읽기 모두 검증한다), `row_count`·`main_row_count`(BS/IS/CIS/CF 행)·`nonstandard_count`(주요 재무제표 중 표준 ID가 아닌 행, ADR-090 재측정용)·`rejected_count`(버린 행 + 해석하지 못한 금액, `smallint NOT NULL DEFAULT 0`, CHECK `>= 0`. P3-M4(H7)부터 방문자 읽기 쿼리도 이 열을 선택한다. 관리자 전용 열이 아니며 원화가 아닌 열의 `fraction_rejected` 안내에만 쓰인다, [ADR-112](DECISIONS.md)) `smallint DEFAULT 0`, `fetched_at timestamptz null`(마지막 성공 `ok`/`no_data`), `attempted_at timestamptz NOT NULL`(마지막 시도), `consecutive_failures smallint DEFAULT 0`(성공하면 0), `last_error_class text null`·`last_dart_status text null`(관리자 전용 짧은 코드, 메시지·본문 없음. 방문자 읽기 모델은 이 열들과 `consecutive_failures`를 선택하지 않는다, ADR-047), `updated_at timestamptz`(내용이 바뀔 때만). PK `fin_full_statement_pk (corp_code, bsns_year, reprt_code, fs_div)`. 체크: `corp_code ~ '^[0-9]{8}$'`, `bsns_year BETWEEN 2000 AND 2100`, `reprt_code IN ('11011','11012','11013','11014')`, `fs_div IN ('CFS','OFS')`, `status IN ('ok','no_data','failed')`, `rcept_no IS NULL OR rcept_no ~ '^[0-9]{14}$'`, `status <> 'ok' OR rcept_no IS NOT NULL`, `currency IS NULL OR currency ~ '^[A-Z]{3}$'`, `jsonb_typeof(rows) = 'array'`, 개수·연속 실패 ≥ 0. `corp`에 FK 없음, 보조 인덱스 없음(모든 읽기는 PK 또는 PK 접두 조회).
  - 줄 단위 키를 두지 않는 이유: 자본변동표의 `ord`는 구성요소 열마다 반복되고 `(sj_div, account_id, account_detail)`도 비표준·자본변동표 행에서 겹친다(스파이크 응답 6건). 스냅숏 1행으로 두면 줄 단위 유니크 충돌이 없고 교체가 한 행 갱신이라 읽기에서 섞인 버전이 보이지 않는다.
  - 쓰기: 항목(회사·연도·기준) 1개 = 한 트랜잭션. `INSERT … ON CONFLICT (PK) DO UPDATE … WHERE (status, rcept_no, currency, rows, 개수) IS DISTINCT FROM excluded`(같은 응답으로 다시 실행하면 내용·`updated_at`이 바뀌지 않는다) 다음, 같은 트랜잭션에서 `fetched_at`·`attempted_at`을 지금으로, 연속 실패·오류 분류를 비우는 `UPDATE`. 정정으로 `rcept_no`가 바뀌면 행과 출처를 덮어쓴다(ADR-089). 실패하면 행이 없을 때만 `failed`로 새로 만들고, 있으면 `status`·`rows`는 그대로 둔 채 연속 실패 수·오류 분류·`attempted_at`만 바꾼다(받은 행을 지우지 않는다).
  - 대상: 관심 회사(활성, 상장사)는 스케줄러 스윕이 자동 조회한다. 연도 창은 `fin_key_account`와 같은 L … L−(`FIN_BULK_YEARS`−1), 기준은 CFS·OFS 모두(회사당 최대 10회 호출). {L, L−1}은 `FIN_BULK_REFRESH_DAYS`일마다 갱신, 나머지 연도는 한 번만. 실패 항목은 15분 → 1시간 → 6시간 → 24시간 후 재시도. 그 밖의 상장사는 관리자 버튼으로만 조회한다. 관심 회사에서 빼도 저장된 행은 지우지 않는다.
  - 결산일은 응답에 없으므로 화면은 같은 회사·연도·기준의 `fin_key_account.period_end`를 쓴다(없으면 "결산일 정보 없음").
  - 용량: 스냅숏 1행 = 120–230행, 응답 원문 약 60–120KB 수준(jsonb TOAST 압축). 관심 회사 11곳 × 5년 × 2기준 = 최대 110행.
- `fin_raw_statement`(응답 원본, `rcept_no`별 버전): `corp_code`, `bsns_year`, `reprt_code`, `fs_div`, `rcept_no char(14)`, `body jsonb`(파싱된 응답 객체 `{status, message, list}`. 2026-12-16 이슈 #99부터 `list` 밖의 필드는 저장 전에 `\u0000` 제거·외톨이 서로게이트를 U+FFFD로 바꾸며(키 포함, 모든 깊이) `list`는 그대로 둔다, [기능 기록](features/2026-12-15-phase3-peer-comparison.md)), `body_bytes integer`(정리된 `JSON.stringify(body)`의 UTF-8 바이트 수), `first_seen_at`, `last_seen_at timestamptz`(본문이 마지막으로 저장된 시각). PK `fin_raw_statement_pk (corp_code, bsns_year, reprt_code, fs_div, rcept_no)`. 체크: 형식 4개(`fin_full_statement`와 같음), `rcept_no ~ '^[0-9]{14}$'`, `jsonb_typeof(body) = 'object'`, `body_bytes >= 0`. FK·보조 인덱스 없음.
  - `000` 응답에 형식이 맞는 행이 1개 이상일 때만 저장한다. 같은 접수번호를 다시 받으면 본문이 달라졌을 때만 `body`·`body_bytes`·`last_seen_at`을 바꾼다(`WHERE body IS DISTINCT FROM excluded.body`). 정정 공시는 새 행(새 버전)이 되고 이전 버전은 남는다. 무기한 보관(U2), 보관 작업 없음. 압축은 PostgreSQL TOAST(pglz)에 맡긴다.
  - 어떤 화면·API도 이 테이블을 읽지 않는다(웹 읽기 모델은 선택하지 않는다, ADR-047).
- `api_call_ledger`(DDL 없음): 용도 `fin_full`(TS 유니온 확장만, 소프트 상한 대상), 엔드포인트 `fnlttSinglAcntAll.json`, 단일 회사 호출이라 `corp_code`를 기록한다.
- `jobs`(DDL 없음): 큐 `fin.fetch_full`(dart 레인, 우선순위 −10, 페이로드 `{corpCode, reason, requestedAt?}`, dedupe 키 `fin.fetch_full:{corp_code}`로 회사당 활성 작업 최대 1건).

### 지분·주주 데이터 (P4-M1, 마이그레이션 `0013`, [ADR-120](DECISIONS.md) ~ [ADR-123](DECISIONS.md))

관심 회사의 OpenDART 지분 공시를 쌓는 테이블 7개다. 정의는 `src/db/schema/ownership.ts`. 모두 `corp` FK가 없고(0011·0012와 같은 방식), 보조 인덱스 없이 PK(`corp_code`로 시작)만 쓴다. 관심 회사에서 빼도 저장된 행은 지우지 않는다(P4-25). 이 작업이 쓰는 코드 경로에는 행을 삭제하는 곳이 없다(DS002 머리가 바뀔 때 해당 키의 행 교체만 예외).

**숫자 규약([ADR-121](DECISIONS.md)):** 주식 수는 `bigint`(정확 정수, 드라이버에서 `bigint` 모드), 지분율·증감은 자릿수 제한이 없는 `numeric`(스키마의 첫 `numeric` 열, 보고된 소수 자릿수를 유지, drizzle은 문자열로 돌려준다). 부동소수점 열은 없다. 쉼표·`-`·빈 값·해석 불가 값은 `NULL`이며 0으로 바꾸지 않는다. 원래 행은 `raw jsonb`(문자열 값만, 객체여야 함)에 남긴다.

- `own_source_state`(회사 단위 출처 적재 상태, PK `(corp_code, source)`): `source` ∈ `majorstock`, `d001_list`. `status` ∈ `ok`, `no_data`, `failed`. `row_count`, `rejected_count`, `fetched_at`(마지막 성공), `attempted_at`(마지막 시도), `consecutive_failures`, 관리자 전용 `last_error_class`(`^[a-z0-9_]{1,40}$`)·`last_dart_status`(3자리), `updated_at`(내용이 바뀔 때만 움직인다).
- `own_major_holding`(대량보유 상황보고 `majorstock.json`, PK `(corp_code, rcept_no)`): `rcept_dt date`, `report_tp`, `repror`·`repror_key`(대표 보고자 원문·D4 이름 키), `stkqy`·`stkqy_irds`·`ctr_stkqy`(bigint), `stkrt`·`stkrt_irds`·`ctr_stkrt`(numeric), `report_resn`(≤ 2000자), `rejected_fields`, `raw`, `superseded_at`, `first_seen_at`, `updated_at`. 정정으로 대체된 원본은 지우지 않고 `superseded_at`만 표시한다([ADR-120](DECISIONS.md)).
- `own_filing_meta`(이전 5% 보고 메타데이터, `list.json` D001·`last_reprt_at=Y`, 수치 없음, PK `(corp_code, rcept_no)`): `rcept_dt`, `report_nm`, `base_report_nm`, `is_amendment`, `flr_nm`, `superseded_at`, `first_seen_at`, `updated_at`.
- `own_period_report`(기간 단위 출처 응답의 머리, PK `(corp_code, source, bsns_year, reprt_code)`): `source` ∈ `hyslr`, `hyslr_chg`, `stock_tot`, `bsns_year` 2000–2100, `reprt_code` ∈ `11011`~`11014`(P4-M1은 `11011`만 요청), `status`, `rcept_no`·`content_sha256`(`ok`이면 필수, CHECK `own_period_report_ok_chk`), `stlm_dt`, `row_count`, `rejected_count`, 시도·실패 열(`own_source_state`와 같다).
- `own_holder`(최대주주 현황 `hyslrSttus.json`, PK `(corp_code, bsns_year, reprt_code, seq)`): `seq`는 응답 순서(0부터), `rcept_no`, `nm`·`nm_key`, `relate`·`stock_knd`(공백·줄바꿈 정규화), `is_total`(계·합계·소계 행), 기초·기말 보유 주식 수(bigint)·지분율(numeric), `rm`, `raw`.
- `own_holder_change`(최대주주 변동현황 `hyslrChgSttus.json`, 같은 PK 모양): `change_on date`, `mxmm_shrholdr_nm`, `posesn_stock_co`(bigint), `qota_rt`(numeric), `change_cause`, `rm`, `raw`. 자연 키가 없어 머리 단위로 통째로 바꾼다.
- `own_share_total`(주식의 총수 `stockTotqySttus.json`, 같은 PK 모양): `se`(보통주·우선주·합계 등), 발행할 주식의 총수·현재까지 발행·감소 항목·`istc_totqy`·`tesstk_co`·`distb_stock_co`(모두 bigint), `raw`.
- 쓰기 규칙: 항목 1개 = 한 트랜잭션. 모든 업서트는 `IS DISTINCT FROM`으로 비교하고, 시각 열(`fetched_at`·`attempted_at`)은 별도 `UPDATE`로 찍어 같은 응답을 다시 받아도 내용 열·`updated_at`이 변하지 않는다(P4-4). DS002 응답은 머리(`status`, `rcept_no`, `stlm_dt`, 개수, `content_sha256`)가 바뀔 때만 해당 키의 행 테이블 행을 삭제 후 삽입한다. `content_sha256`은 `raw`를 포함한 정규화 행의 정규 JSON(키 정렬) sha256이다. 같은 숫자의 표기만 다른 응답(12.34 → 12.340)은 `raw`가 달라 내용 변경으로 본다(테스트로 고정).
- `no_data`(`013` 또는 `000` + 빈 `list`)는 실패가 아니며 이미 `ok`인 항목은 `ok`와 내용을 유지하고 시각만 찍는다. 실패(HTML-200, `list` 키 없음, DART 오류 등)는 기존 상태·내용을 보존하고 `consecutive_failures`·오류 열만 바꾼다. 전부 거부된 응답은 `all_rows_rejected`, 저장 불가 문자 오류(SQLSTATE 22P05/22P02/22021)는 `unstorable_response`, 500행 초과는 `too_many_rows`, DS002의 비표준 503은 `dart_db_error`(재시도하지 않음, [ADR-118](DECISIONS.md))로 분류한다.
- `api_call_ledger`(DDL 없음): 용도 `ownership`(TS 유니온 확장, 소프트 상한 대상). 엔드포인트 `majorstock.json`, `list.json`(D001), `hyslrSttus.json`, `hyslrChgSttus.json`, `stockTotqySttus.json`.
- `jobs`(DDL 없음): 큐 `ownership.refresh`(dart 레인, 우선순위 −10, `maxAttempts` 1, 임대 10분, 페이로드 `{corpCode, reason: 'scheduled'|'manual'(기본 scheduled), requestedAt?}`, dedupe 키 `ownership.refresh:{corp_code}`로 회사당 활성 작업 최대 1건).
- `system_state` 키 `ownership_run`(`SYSTEM_STATE_KEYS.ownershipRun`, 검증 `ownershipRunValueSchema`(strict), `src/lib/ownership.ts`): `{at, corpCode, outcome(completed|noop|deferred|yielded), stopReason(rate_limited|config_error|maintenance|soft_cap|aborted|null), deferredSince(ISO|null), pendingManual?: {[corpCode]: requestedAtISO}}`. 모든 회사를 통틀어 마지막 실행 1개를 가리킨다. `pendingManual`은 중단·소프트 상한(`aborted` 제외)으로 보류된 수동 요청의 회사별 표시이며 비어 있으면 키를 생략한다. 수동 실행이 `completed`·`noop`으로 끝나면 그 회사 항목을 지우고, 예약 실행은 건드리지 않는다. 쓰기는 한 트랜잭션에서 `SELECT … FOR UPDATE` 뒤 갱신하며(행이 없으면 `INSERT … ON CONFLICT DO NOTHING` 뒤 다시 잠근다) 서로 다른 회사의 동시 쓰기가 서로의 항목을 잃지 않는다([ADR-123](DECISIONS.md)). 웹의 `/status` DTO는 필드를 명시적으로 골라 `pendingManual`·회사 코드를 노출하지 않는다. 값이 손상되면 `safeParse`로 초기화한다. 롤백 SQL(`rollback-0013`)이 이 키를 지운다.
- 호출 공식: 최초 적재 회사당 `16 + P`회(`majorstock` 1 + D001 `P`페이지 + `hyslr` 5 + `hyslr_chg` 5 + `stock_tot` 5, `P = max(1, ceil(D001 total_count / 100))`, 페이지 수가 도중에 바뀌면 +1). 연간 창 L은 `latestFiscalYear(now)`이며 세 DS002 출처 모두 연도 L…L−4이고 회사당 항목은 최대 17개다(`majorstock`, `d001_list`, 5 × 3). 대체됨 (2026-12-17, [ADR-128](DECISIONS.md)): ~~최초 적재 `14 + P`회(`hyslr` 3), `hyslr`은 연도 {L, L−2, L−4}~~ P4-M3 골든 평가의 연도 간격 점검이 FAIL이어서 사용자가 `hyslr`도 5개 연도 모두 받기로 했다(계획기만 변경, 마이그레이션 없음, [ADR-122](DECISIONS.md) 갱신). 배포 뒤 첫 정기 스윕에서 기존 회사는 `hyslr` L−1·L−3 두 항목이 `initial`로 나타나 회사당 2회가 일회성으로 늘어난다(기존 연도 행은 보관). 정상 상태 주간 상한은 `W ≤ ceil(7 / OWNERSHIP_REFRESH_DAYS) · (1 + N_nd) + E_5% + 3 · E_annual`(`N_nd` 0–3 = 저장 상태가 `no_data`인 연도 L DS002 항목 수, `E_5%`·`E_annual` = 새 5% 공시·사업보고서를 본 스윕 수)이다. 기본값·새 공시 없음이면 회사당 주 1–4회(11곳 기준 11–44회)다.
- 읽기: P4-M1의 웹 읽기 모델은 `/status` 요약(`own_source_state`·`own_period_report`의 집계, 관리자에게만 항목 실패 목록)뿐이었다. 대체됨 (2026-12-17, [ADR-124](DECISIONS.md)): ~~지분 화면용 읽기 모델은 P4-M2다~~ P4-M2(이슈 #114)가 `src/server/queries/ownership.ts`로 추가했다. 읽기 규칙: `REPEATABLE READ READ ONLY` 스냅숏 한 번, `superseded_at IS NULL` 행만 타임라인에 쓴다(ADR-120). 숫자 열은 `::text`로 읽어 문자열·`bigint`로만 다루고 `NULL`을 0으로 합산하지 않는다(ADR-121). 날짜는 `::text`로 읽는다. 관리자 진단 열(`last_error_class`, `last_dart_status`, `consecutive_failures`), `raw`, `content_sha256`은 화면 쿼리에서 조회하지 않는다. 모든 조회는 `corp_code` PK 접두라 새 인덱스가 필요 없다(P4-23 EXPLAIN 확인). 스키마·마이그레이션 변경은 없다.

### 이후 단계 (계획, Phase 1 범위 밖)

Phase 2: 모두 추가됨(`report`와 `report_discovery_state`는 P2-M1 `0007`, `report_chunk`는 P2-M2 `0008`, `qa_question`과 `qa_answer`는 P2-M3 `0009`). Phase 3: `fin_key_account`와 `fin_load_period`는 P3-M1 `0011`에서 추가됨. 원문 보관(`fin_raw_statement`)과 전체 재무제표 스냅숏(`fin_full_statement`)은 P3-M3 `0012`에서 추가됨. `account_mapping`, `fin_normalized_metric`은 계획. Phase 4: `ownership_report`.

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
| 2026-12-10 | `drizzle/0007_p2_reports.sql` (+ `drizzle/meta/0007_snapshot.json`, 저널 항목 1개, `when` = `1796883292104`) | 생성 후 맨 앞에 손으로 `CREATE EXTENSION IF NOT EXISTS vector;`와 한글 머리 주석을 붙였다(`0000` 선례). 신규 테이블 `report`(유니크 `report_rcept_no_uq`, 부분 유니크 `report_current_uq`, CHECK 3개, FK `filing_document`), `report_discovery_state`(CHECK 1개, FK `corp`), `filing.origin text NOT NULL DEFAULT 'list'` + `filing_origin_chk`. 기존 `filing` 행은 모두 `origin='list'`. `ADD COLUMN ... DEFAULT`는 PG11+에서 메타데이터만 바꾸고(짧은 ACCESS EXCLUSIVE), CHECK 추가는 `filing`을 한 번 검사한다. 한 트랜잭션(drizzle `migrate()`): `CREATE EXTENSION vector`는 superuser가 필요하며(pgvector는 trusted 아님) 실패하면 전체가 `0006` 상태로 되돌아간다. superuser가 아닌 앱 역할은 superuser가 먼저 확장을 만든다(README). **새 코드는 이전 스키마와 호환되지 않는다**(열·테이블 없음) → 새 코드 시작 전에 `pnpm db:migrate`. 이전 코드는 새 스키마에서 동작한다(INSERT 기본값 `list`) | 전진 전용. 1차 롤백: `pg_dump` 복원 + 이전 커밋. 수동 롤백 SQL은 아래(손실 있음: 탐색으로 들어온 숨은 공시, 보고서 원문, 탐색 기록 삭제. 재마이그레이션 후 재탐색으로 복구 가능. 0008을 먼저 되돌린 뒤 0006, 0005, 0004보다 먼저 실행) |
| 2026-12-10 | `drizzle/0008_p2_chunks.sql` (+ `drizzle/meta/0008_snapshot.json`, 저널 항목 1개, `when` = `1796901418038`) | 생성 후 맨 앞에 한글 머리 주석만 붙였다. 신규 테이블 `report_chunk`(PK `(report_id, chunk_no)`, GIN `report_chunk_body_trgm_idx`, CHECK 4개, FK `report` ON DELETE CASCADE, `embedding vector(1024)`), `report`에 널 허용 열 4개(`chunk_count`, `chunker_version`, `embed_model`, `indexed_at`)와 CHECK 2개(`report_chunk_count_chk`, `report_ready_chk`). 기존 `report` 행은 새 열이 모두 null이고 P2-M1이 `ready`를 쓰지 않으므로 CHECK를 통과한다. `ADD COLUMN`(기본값 없음)은 메타데이터만 바꾸고 CHECK 추가는 작은 `report`를 한 번 검사한다. 새 테이블은 비어 있다. 한 트랜잭션(drizzle `migrate()`)이라 실패하면 `0007` 상태로 되돌아간다. **새 코드는 이전 스키마와 호환되지 않는다** → 새 코드 시작 전에 `pnpm db:migrate`. 이전(P2-M1) 코드는 새 스키마에서 동작한다(새 열·테이블을 무시하고 `ready`를 쓰지 않는다). 업그레이드 후 첫 기동 때 현재 `queued` 보고서를 모두 색인한다(README) | 전진 전용. 1차 롤백: `pg_dump` 복원 + 이전 커밋. 수동 롤백 SQL은 아래(손실 있음: 청크와 임베딩 삭제, 재색인으로 복구 가능. 0010, 0009 다음에 실행) |
| 2026-12-11 | `drizzle/0009_p2_qa.sql` (+ `drizzle/meta/0009_snapshot.json`, 저널 항목 1개, `when` = `1796946264689`) | 생성 후 맨 앞에 한글 머리 주석만 붙였다. 신규 테이블 `qa_question`(CHECK 5개, FK `report`·`llm_call`, 부분 유니크 `qa_question_pending_uq` `((true)) WHERE status in ('queued','generating')`, 유니크 `qa_question_llm_call_uq`), `qa_answer`(CHECK 2개, FK `qa_question` ON DELETE CASCADE, 유니크 `qa_answer_question_seq_uq`). 순수 추가(빈 테이블 2개): 기존 테이블 변경·백필 없음. `report`·`llm_call`을 참조하는 FK 생성 동안 짧은 SHARE ROW EXCLUSIVE 잠금. 한 트랜잭션(drizzle `migrate()`)이라 실패하면 `0008` 상태로 되돌아간다. **새 코드는 이전 스키마와 호환되지 않는다** → 새 코드 시작 전에 `pnpm db:migrate`. 이전(P2-M2) 코드는 새 스키마에서 동작한다(새 테이블을 무시하고 남은 `qa.answer` 작업은 핸들러가 없어 클레임되지 않는다) | 전진 전용. 1차 롤백: `pg_dump` 복원 + 이전 커밋. 수동 롤백 SQL은 아래(손실 있음: 질문과 답변 삭제. `qa_answer` 용도 `llm_call` 행과 감사 기록은 남긴다. 0010 다음, 나머지 롤백보다 먼저 실행) |
| 2026-12-14 | `drizzle/0010_p2_drop_chunk_trgm.sql` (+ `drizzle/meta/0010_snapshot.json`, 저널 항목 1개, `when` = `1797259393127`) | 생성 후 맨 앞에 한글 머리 주석만 붙였다. 본문은 생성된 `DROP INDEX "report_chunk_body_trgm_idx";` 한 줄(인덱스만 삭제, 컬럼·제약·데이터 변경 없음, 백필·재작성 없음). `pg_trgm` 확장과 `corp_name_trgm_idx`는 유지. drizzle `migrate()`가 한 트랜잭션으로 실행하므로 `CONCURRENTLY`는 쓰지 않는다. `report_chunk`에 밀리초 단위 ACCESS EXCLUSIVE 잠금. 이전 코드와 새 코드는 양방향 호환(어느 실행 경로도 이 인덱스를 쓰지 않는다). 그래도 `pnpm db:generate`와 스냅숏이 일치하도록 새 코드 시작 전에 `pnpm db:migrate`를 권장한다 | 전진 전용. 1차 롤백: `pg_dump` 복원 + 이전 커밋. 수동 롤백 SQL은 아래(손실 없음, 인덱스 재생성 중 `report_chunk` 쓰기 잠금, 통합 테스트로 검증됨. 0011 다음, 나머지 롤백보다 먼저 실행) |
| 2026-12-15 | `drizzle/0011_p3_fin_key_account.sql` (+ `drizzle/meta/0011_snapshot.json`, 저널 항목 1개, `when` = `1797270478184`) | 생성 후 맨 앞에 한글 머리 주석만 붙였다. 신규 테이블 `fin_key_account`(PK 5열, CHECK 10개, `thstrm_amount bigint`), `fin_load_period`(PK 2열, CHECK 6개, `failures jsonb DEFAULT '[]'`). 순수 추가(빈 테이블 2개): 기존 테이블 변경·잠금·백필·FK·보조 인덱스 없음. 한 트랜잭션(drizzle `migrate()`)이라 실패하면 `0010` 상태로 되돌아간다. **새 코드는 이전 스키마와 호환되지 않는다** → 새 코드 시작 전에 `pnpm db:migrate`. 이전(P2) 코드는 새 스키마에서 동작한다(새 테이블을 무시하고, 남은 `fin.bulk_load` 작업은 핸들러가 없어 클레임되지 않으며, 원장의 `fin_bulk` 용도 행은 DB CHECK가 없어 무해하다) | 전진 전용. 1차 롤백: `pg_dump` 복원 + 이전 커밋. 수동 롤백 SQL은 아래(손실 있음: 적재한 주요계정 값과 적재 상태 삭제, 재마이그레이션 후 재적재(약 205회 호출)로 복구 가능. 다른 모든 롤백보다 먼저 실행) |
| 2026-12-16 | `drizzle/0012_p3_fin_full_statement.sql` (+ `drizzle/meta/0012_snapshot.json`, 저널 항목 1개, `when` = `1797342458399`) | 생성 후 맨 앞에 한글 머리 주석만 붙였다. 신규 테이블 `fin_full_statement`(PK 4열 `(corp_code, bsns_year, reprt_code, fs_div)`, 행 배열 `rows jsonb`, CHECK 다수), `fin_raw_statement`(PK 5열에 `rcept_no` 포함, `body jsonb`, CHECK). create-only, FK·보조 인덱스 없음, 기존 테이블 잠금·백필 없음. 개발 DB 적용 완료(2026-12-16, `pg_dump` 백업 뒤. 적용 후 실호출 재측정으로 `fin_full_statement` 14행·`fin_raw_statement` 10행, 크기 160 kB·216 kB, [측정 문서](research/2026-12-16-p3-m3-full-statement-remeasure.md)) | 수동 롤백 가능(손실 있음): 아래 "0012 수동 롤백 SQL"(`rollback-0012`, 0013 롤백 다음, 나머지 롤백보다 먼저 실행, 통합 테스트로 검증됨) |
| 2026-12-16 | `drizzle/0013_p4_ownership.sql` (+ `drizzle/meta/0013_snapshot.json`, 저널 항목 1개, `when` = `1797431388197`) | 생성 후 맨 앞에 한글 머리 주석만 붙였다. 신규 테이블 7개: `own_source_state`(PK `(corp_code, source)`), `own_major_holding`·`own_filing_meta`(PK `(corp_code, rcept_no)`), `own_period_report`(PK `(corp_code, source, bsns_year, reprt_code)`), `own_holder`·`own_holder_change`·`own_share_total`(PK `(corp_code, bsns_year, reprt_code, seq)`). 지분 수는 `bigint`, 지분율은 자릿수 제한 없는 `numeric`(스키마 첫 `numeric` 열). CHECK 다수, create-only, FK·보조 인덱스 없음, 기존 테이블 잠금·백필 없음. 한 트랜잭션(drizzle `migrate()`)이라 실패하면 `0012` 상태로 되돌아간다. **새 코드는 이전 스키마와 호환되지 않는다** → 새 코드 시작 전에 `pnpm db:migrate`. 이전(P3) 코드는 새 스키마에서 동작한다(새 테이블을 무시하고, 남은 `ownership.refresh` 작업은 핸들러가 없어 클레임되지 않으며, 원장의 `ownership` 용도 행은 DB CHECK가 없어 무해하다). 개발 DB(`dart_api`)에는 2026-12-17에 `pg_dump` 백업 `dart_api-pre0013.dump`(저장소 밖 사용자 로컬 백업 폴더, SHA256 기록) 뒤 사용자 승인으로 적용했다(마이그레이션 이력 14행, 지분 테이블 7개) | 수동 롤백 가능(손실 있음, 통합 테스트로 검증됨): 아래 "0013 수동 롤백 SQL"(`rollback-0013`, 다른 모든 롤백보다 먼저 실행) |

### 0004 수동 롤백 SQL (손실 있음, 통합 테스트로 검증됨)

DB 리뷰(LOW) 지적에 따라 기록한다. `tests/integration/db/migration-rollback.test.ts`가 이 문서의 SQL 블록을 마커로 추출해 일회용 DB에서 그대로 실행하며 검증한다(2026-12-03). 1차 롤백은 `pg_dump` 복원이며 이 SQL은 백업이 없을 때의 근사 복원이다. `alert.role_at_detection`의 원래 값은 복구할 수 없고 감지 시점 멤버십으로 추정한다. 이전 코드로 되돌려도 `pnpm db:migrate`가 `0004`를 다시 적용하지 않도록 마지막 단계에서 `drizzle.__drizzle_migrations`의 0004 행을 지운다. 0004 행은 저널 `when` 값인 `created_at = 1796228328349`로 식별한다(`max(id)`는 0005 이후 다른 행을 지우므로 쓰지 않는다).

**선행 조건:** 0013이 적용되어 있으면 아래 "0013 수동 롤백 SQL"을, 0012가 적용되어 있으면 "0012 수동 롤백 SQL"을, 0011이 적용되어 있으면 "0011 수동 롤백 SQL"을, 0010이 적용되어 있으면 "0010 수동 롤백 SQL"을, 0009가 적용되어 있으면 "0009 수동 롤백 SQL"을, 0008이 적용되어 있으면 "0008 수동 롤백 SQL"을, 0007이 적용되어 있으면 "0007 수동 롤백 SQL"을, 0006이 적용되어 있으면 "0006 수동 롤백 SQL"을, 그다음 "0005 수동 롤백 SQL"을 먼저 실행한다(순서 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004). `created_at`이 더 큰 행(0005 이후)이 남은 채 0004 행만 지우면 drizzle migrator가 그 행 때문에 0004를 다시 적용하지 않는다.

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

0006(인덱스 2개 추가, `alert_created_idx` 교체)을 되돌린다. 순서: 웹/워커 중지 → 코드를 0006 이전 커밋으로 되돌리기 → 이 SQL 실행 → 시작. 인덱스만 바뀌므로 데이터 손실이 없다. 이전 코드는 이 SQL 없이도 동작하므로 이 롤백은 재마이그레이션 위생을 위한 것이다. 0012, 0011, 0010, 0009, 0008, 0007이 적용되어 있으면 아래 "0012 수동 롤백 SQL", "0011 수동 롤백 SQL", "0010 수동 롤백 SQL", "0009 수동 롤백 SQL", "0008 수동 롤백 SQL", "0007 수동 롤백 SQL"을 먼저 실행한다. 실행 순서는 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004다. 1차 롤백은 여전히 `pg_dump` 복원이다. 0006 행은 저널 `when` 값인 `created_at`으로 식별한다.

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

0007(`vector` 확장, `report`, `report_discovery_state`, `filing.origin`)을 되돌린다. 순서: 웹/워커 중지 → 코드를 0007 이전 커밋으로 되돌리기 → 이 SQL 실행 → 시작. 0006, 0005, 0004 롤백보다 **먼저** 실행한다(순서 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004). 0012, 0011, 0010, 0009, 0008이 적용되어 있으면 먼저 0012 블록, 0011 블록, 0010 블록, 0009 블록, 0008 블록을 이 순서로 실행한다. 그렇지 않으면 `DROP TABLE report`가 `qa_question`·`report_chunk` FK 때문에, `DROP EXTENSION vector`가 벡터 열 때문에 실패한다. 1차 롤백은 여전히 `pg_dump` 복원이다.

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

### 0008 수동 롤백 SQL (손실 있음, 통합 테스트로 검증됨)

0008(`report_chunk`, `report`의 색인 메타데이터 열과 CHECK)을 되돌린다. 순서: 웹/워커 중지 → 코드를 0008 이전 커밋으로 되돌리기 → 이 SQL 실행 → 시작. 0009 롤백 바로 다음, 0007 이전 롤백보다 **먼저** 실행한다(순서 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004). 0012, 0011, 0010, 0009가 적용되어 있으면 먼저 0012 블록, 0011 블록, 0010 블록, 0009 블록을 이 순서로 실행한다. 1차 롤백은 여전히 `pg_dump` 복원이다.

손실: 청크와 임베딩이 모두 사라진다. 이전(P2-M1) 코드는 `waiting_source`·`queued`·`failed`만 쓰므로 색인 결과(`indexing`·`ready`)와 색인 실패(색인 오류 코드의 `failed`)를 색인 대기(`queued`)로 되돌린다. 다시 마이그레이션한 뒤 재색인으로 모두 만들 수 있다. 원문 실패 코드(`dart_013` 등)의 `failed`는 그대로 둔다. `summary.generate`의 우선순위 10 행은 이전 코드에 무해하다. `report.reindex` 감사 기록은 추가 전용 기록이므로 남긴다.

0008 `created_at` 값 `1796901418038`은 `drizzle/meta/_journal.json`의 0008 항목 `when` 값이다(0008을 병합 전에 다시 생성하면 이 숫자를 갱신해야 한다). 이 SQL은 `tests/integration/db/migration-rollback.test.ts`가 실행해 검증한다.

<!-- test:rollback-0008 -->
```sql
BEGIN;
DROP TABLE report_chunk;
-- 이전 코드는 waiting_source·queued·failed 만 쓴다: 색인 결과와 색인 실패를 색인 대기로 되돌린다
UPDATE report SET index_status = 'queued', error_code = NULL
  WHERE index_status IN ('indexing', 'ready')
     OR (index_status = 'failed' AND error_code IN ('embedding_unavailable', 'embedding_model_missing',
         'embedding_invalid_response', 'no_text', 'index_interrupted'));
ALTER TABLE report DROP CONSTRAINT report_ready_chk;
ALTER TABLE report DROP CONSTRAINT report_chunk_count_chk;
ALTER TABLE report DROP COLUMN chunk_count, DROP COLUMN chunker_version, DROP COLUMN embed_model, DROP COLUMN indexed_at;
DELETE FROM jobs WHERE queue = 'report.index';
-- 마이그레이션 기록 삭제(저널 when 으로 0008 행만 지운다)
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796901418038;
COMMIT;
```

### 0009 수동 롤백 SQL (손실 있음, 통합 테스트로 검증됨)

0009(`qa_question`, `qa_answer`)를 되돌린다. 순서: 웹/워커 중지 → 코드를 0009 이전 커밋으로 되돌리기 → 이 SQL 실행 → 시작. 0010 롤백 바로 다음, 나머지 롤백보다 **먼저** 실행한다(순서 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004). 0012, 0011, 0010이 적용되어 있으면 먼저 "0012 수동 롤백 SQL", "0011 수동 롤백 SQL", "0010 수동 롤백 SQL"을 이 순서로 실행한다(0010 행이 남으면 `created_at`이 더 큰 그 행 때문에 drizzle migrator가 0009 이하를 다시 적용하지 않는다). `qa_question`이 `report`를 참조하므로 이 블록을 먼저 실행하지 않으면 0007의 `DROP TABLE report`가 실패한다. 1차 롤백은 여전히 `pg_dump` 복원이다.

손실: 질문과 답변 문장, 그 인용(`owner_type='qa_answer'`)이 모두 사라진다. `purpose='qa_answer'`인 `llm_call` 행은 추가 전용 원장이므로 **남긴다**. 이전 코드의 요약 상한은 `filing_summary`만 세므로 영향이 없고, 이전 `/status` 코드는 롤백한 날에만 "오늘 LLM 호출"에 이 행을 함께 센다(표시만 달라짐). `qa.ask`·`qa.question_delete` 감사 기록도 남긴다. 남은 `qa.answer` 작업은 지운다(이전 코드에는 핸들러가 없다).

0009 `created_at` 값 `1796946264689`은 `drizzle/meta/_journal.json`의 0009 항목 `when` 값이다(0009를 병합 전에 다시 생성하면 이 숫자를 갱신해야 한다). 이 SQL은 `tests/integration/db/migration-rollback.test.ts`가 실행해 검증한다.

<!-- test:rollback-0009 -->
```sql
BEGIN;
-- 인용은 소유자 FK 가 없으므로 먼저 지운다
DELETE FROM citation WHERE owner_type = 'qa_answer';
DROP TABLE qa_answer;
DROP TABLE qa_question;
DELETE FROM jobs WHERE queue = 'qa.answer';
-- 마이그레이션 기록 삭제(저널 when 으로 0009 행만 지운다)
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1796946264689;
COMMIT;
```

### 0010 수동 롤백 SQL (손실 없음, 통합 테스트로 검증됨)

0010(`report_chunk_body_trgm_idx` 삭제)을 되돌린다. 순서: 웹/워커 중지 → 코드를 0010 이전 커밋으로 되돌리기 → 이 SQL 실행 → 시작. 인덱스만 바뀌므로 데이터 손실이 없다. 이전 코드는 이 SQL 없이도 동작하므로(인덱스를 쓰지 않는다) 이 롤백은 재마이그레이션 위생과 인덱스 계획 K0 재측정을 위한 것이다. 0011 롤백 바로 다음, 나머지 롤백보다 **먼저** 실행한다(0012, 0011이 적용되어 있으면 먼저 "0012 수동 롤백 SQL"과 "0011 수동 롤백 SQL"을 이 순서로 실행한다. 순서 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004). 0010 행이 남은 채 이전 행을 지우면 `created_at`이 더 큰 0010 행 때문에 drizzle migrator가 아무것도 다시 적용하지 않는다. GIN 재생성은 `report_chunk` 테이블 전체(현재·대체된 보고서 모두)를 한 번에 빌드하며, 색인된 보고서 1건당 몇 초씩 늘어난다. 빌드가 끝날 때까지 `report_chunk` 쓰기가 잠기고(읽기는 가능) 롤백 동안 웹/워커는 중지해 둔다. 1차 롤백은 여전히 `pg_dump` 복원이다.

0010 `created_at` 값 `1797259393127`은 `drizzle/meta/_journal.json`의 0010 항목 `when` 값이다(0010을 병합 전에 다시 생성하면 이 숫자를 갱신해야 한다). 이 SQL은 `tests/integration/db/migration-rollback.test.ts`가 실행해 검증한다.

<!-- test:rollback-0010 -->
```sql
BEGIN;
-- 0010 이전 인덱스 복원 (0008 과 같은 정의, 테이블 전체 GIN 빌드 동안 쓰기 잠금)
CREATE INDEX "report_chunk_body_trgm_idx" ON "report_chunk" USING gin ("body" gin_trgm_ops);
-- 마이그레이션 기록 삭제(저널 when 으로 0010 행만 지운다)
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1797259393127;
COMMIT;
```

### 0011 수동 롤백 SQL (손실 있음, 통합 테스트로 검증됨)

0011(`fin_key_account`, `fin_load_period`)을 되돌린다. 순서: 웹/워커 중지 → 코드를 0011 이전 커밋으로 되돌리기 → 이 SQL 실행 → 시작. 0012 롤백 바로 다음(0012가 적용되어 있으면 먼저 "0012 수동 롤백 SQL"을 실행한다), 나머지 롤백보다 **먼저** 실행한다(순서 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004). 0011 행이 남은 채 이전 행을 지우면 `created_at`이 더 큰 0011 행 때문에 drizzle migrator가 아무것도 다시 적용하지 않는다. 적재한 주요계정 값과 기간별 적재 상태가 사라진다(재마이그레이션 후 재적재로 복구, 첫 적재 약 205회 호출). 남은 `fin.bulk_load` 작업도 지운다. `api_call_ledger`의 `fin_bulk` 용도 행은 남긴다(DB CHECK가 없어 이전 코드에 무해하고 호출 이력을 보존한다). 이전 코드는 이 SQL 없이도 동작하므로(새 테이블을 쓰지 않는다) 이 롤백은 재마이그레이션 위생을 위한 것이다. 1차 롤백은 여전히 `pg_dump` 복원이다.

0011 `created_at` 값 `1797270478184`은 `drizzle/meta/_journal.json`의 0011 항목 `when` 값이다(0011을 병합 전에 다시 생성하면 이 숫자를 갱신해야 한다). 이 SQL은 `tests/integration/db/migration-rollback.test.ts`가 실행해 검증한다.

<!-- test:rollback-0011 -->
```sql
BEGIN;
-- 0011 이전으로: 재무 적재 작업과 두 테이블을 지운다 (손실 있음: 적재된 주요계정 값과 적재 상태. 재마이그레이션 후 재적재로 복구, 약 205회 호출)
DELETE FROM jobs WHERE queue = 'fin.bulk_load';
DROP TABLE "fin_load_period";
DROP TABLE "fin_key_account";
-- api_call_ledger 의 purpose 'fin_bulk' 행은 남긴다 (DB CHECK 없음, 이전 코드에 무해, 호출 이력 보존)
-- 마이그레이션 기록 삭제(저널 when 으로 0011 행만 지운다)
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1797270478184;
COMMIT;
```

### 0012 수동 롤백 SQL (손실 있음, 통합 테스트로 검증됨)

0012(`fin_full_statement`, `fin_raw_statement`)를 되돌린다. 순서: 웹/워커 중지 → 코드를 0012 이전 커밋으로 되돌리기 → 이 SQL 실행 → 시작. 0013 롤백 바로 다음(0013이 적용되어 있으면 먼저 "0013 수동 롤백 SQL"을 실행한다), 나머지 롤백보다 **먼저** 실행한다(순서 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004). 0012 행이 남은 채 이전 행을 지우면 `created_at`이 더 큰 0012 행 때문에 drizzle migrator가 아무것도 다시 적용하지 않는다. 조회한 전체 재무제표 스냅숏과 응답 원본이 사라진다(재마이그레이션 후 다시 조회로 복구, 관심 회사 11곳 기준 최대 약 110회 호출. 정정 전 원본 버전은 복구되지 않는다). 남은 `fin.fetch_full` 작업도 지운다. `api_call_ledger`의 `fin_full` 용도 행은 남긴다(DB CHECK가 없어 이전 코드에 무해하고 호출 이력을 보존한다). 이전 코드는 이 SQL 없이도 동작하므로(새 테이블을 쓰지 않는다) 이 롤백은 재마이그레이션 위생을 위한 것이다. 1차 롤백은 여전히 `pg_dump` 복원이다.

0012 `created_at` 값 `1797342458399`은 `drizzle/meta/_journal.json`의 0012 항목 `when` 값이다(0012를 병합 전에 다시 생성하면 이 숫자를 갱신해야 한다). 이 SQL은 `tests/integration/db/migration-rollback.test.ts`가 실행해 검증한다.

<!-- test:rollback-0012 -->
```sql
BEGIN;
-- 0012 이전으로: 전체 재무제표 조회 작업과 두 테이블을 지운다 (손실 있음: 조회한 전체 재무제표와 원본. 재마이그레이션 후 다시 조회로 복구, 최대 약 110회 호출)
DELETE FROM jobs WHERE queue = 'fin.fetch_full';
DROP TABLE "fin_raw_statement";
DROP TABLE "fin_full_statement";
-- api_call_ledger 의 purpose 'fin_full' 행은 남긴다 (DB CHECK 없음, 이전 코드에 무해, 호출 이력 보존)
-- 마이그레이션 기록 삭제(저널 when 으로 0012 행만 지운다)
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1797342458399;
COMMIT;
```

### 0013 수동 롤백 SQL (손실 있음, 통합 테스트로 검증됨)

0013(`own_source_state`, `own_major_holding`, `own_filing_meta`, `own_period_report`, `own_holder`, `own_holder_change`, `own_share_total`)을 되돌린다. 순서: 웹/워커 중지 → 코드를 0013 이전 커밋으로 되돌리기 → 이 SQL 실행 → 시작. 다른 모든 롤백보다 **먼저** 실행한다(순서 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004). 0013 행이 남은 채 이전 행을 지우면 `created_at`이 더 큰 0013 행 때문에 drizzle migrator가 아무것도 다시 적용하지 않는다. 적재한 지분 데이터가 사라진다(재마이그레이션 후 다시 조회로 복구, 관심 회사 11곳 기준 약 154회 + 이전 5% 보고 목록 페이지 수. 이미 2년 창 밖으로 밀려난 대량보유 상황보고 행은 복구되지 않는다). 남은 `ownership.refresh` 작업과 `system_state`의 `ownership_run` 키도 지운다. `api_call_ledger`의 `ownership` 용도 행은 남긴다(DB CHECK가 없어 이전 코드에 무해하고 호출 이력을 보존한다). 이전 코드는 이 SQL 없이도 동작하므로(새 테이블을 쓰지 않는다) 이 롤백은 재마이그레이션 위생을 위한 것이다. 1차 롤백은 여전히 `pg_dump` 복원이다.

0013 `created_at` 값 `1797431388197`은 `drizzle/meta/_journal.json`의 0013 항목 `when` 값이다(0013을 병합 전에 다시 생성하면 이 숫자를 갱신해야 한다).

<!-- test:rollback-0013 -->
```sql
BEGIN;
-- 0013 이전으로: 지분 갱신 작업·실행 기록과 일곱 테이블을 지운다 (손실 있음: 적재한 지분 데이터. 재마이그레이션 후 다시 조회로 복구)
DELETE FROM jobs WHERE queue = 'ownership.refresh';
DELETE FROM system_state WHERE key = 'ownership_run';
DROP TABLE "own_share_total";
DROP TABLE "own_holder_change";
DROP TABLE "own_holder";
DROP TABLE "own_period_report";
DROP TABLE "own_filing_meta";
DROP TABLE "own_major_holding";
DROP TABLE "own_source_state";
-- api_call_ledger 의 purpose 'ownership' 행은 남긴다 (DB CHECK 없음, 이전 코드에 무해, 호출 이력 보존)
-- 마이그레이션 기록 삭제(저널 when 으로 0013 행만 지운다)
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = 1797431388197;
COMMIT;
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
