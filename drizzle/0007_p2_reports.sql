-- P2-M1 사업보고서 색인 대상: vector 확장, report·report_discovery_state 테이블, filing.origin 열.
-- vector 확장은 이 마이그레이션에서 만들되 벡터 열은 아직 없다 (청크·임베딩 테이블은 P2-M2, ADR-054).
-- CREATE EXTENSION vector 는 superuser 권한이 필요하다 (pgvector 는 trusted 확장이 아님). 앱 역할이 superuser 가 아니면
-- 마이그레이션 전에 superuser 가 앱 DB 에서 CREATE EXTENSION IF NOT EXISTS vector; 를 먼저 실행한다 (README 참고).
-- drizzle migrate() 가 대기 중인 마이그레이션을 한 트랜잭션으로 실행하므로 확장 생성이 실패하면 전체가 0006 상태로 되돌아간다.
-- 잠금: filing ADD COLUMN ... DEFAULT 'list' 는 PG11+ 에서 메타데이터만 바꾼다(짧은 ACCESS EXCLUSIVE).
-- filing_origin_chk 추가는 filing 을 한 번 검사한다 (Phase 1 규모에서 수 ms). 새 테이블은 비어 있다.
CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "report" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"rcept_no" char(14) NOT NULL,
	"corp_code" char(8) NOT NULL,
	"fiscal_period" char(7) NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL,
	"index_status" text DEFAULT 'waiting_source' NOT NULL,
	"error_code" text,
	"discovered_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"superseded_at" timestamp with time zone,
	CONSTRAINT "report_rcept_no_uq" UNIQUE("rcept_no"),
	CONSTRAINT "report_corp_code_chk" CHECK ("report"."corp_code" ~ '^[0-9]{8}$'),
	CONSTRAINT "report_fiscal_period_chk" CHECK ("report"."fiscal_period" ~ '^[0-9]{4}\.(0[1-9]|1[0-2])$'),
	CONSTRAINT "report_index_status_chk" CHECK ("report"."index_status" in ('waiting_source', 'queued', 'indexing', 'ready', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "report_discovery_state" (
	"corp_code" char(8) PRIMARY KEY NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_error_class" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "report_discovery_state_consecutive_failures_chk" CHECK ("report_discovery_state"."consecutive_failures" >= 0)
);
--> statement-breakpoint
ALTER TABLE "filing" ADD COLUMN "origin" text DEFAULT 'list' NOT NULL;--> statement-breakpoint
ALTER TABLE "report" ADD CONSTRAINT "report_rcept_no_filing_document_rcept_no_fk" FOREIGN KEY ("rcept_no") REFERENCES "public"."filing_document"("rcept_no") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_discovery_state" ADD CONSTRAINT "report_discovery_state_corp_code_corp_corp_code_fk" FOREIGN KEY ("corp_code") REFERENCES "public"."corp"("corp_code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "report_current_uq" ON "report" USING btree ("corp_code","fiscal_period") WHERE "report"."is_current";--> statement-breakpoint
ALTER TABLE "filing" ADD CONSTRAINT "filing_origin_chk" CHECK ("filing"."origin" in ('list', 'report_discovery'));