CREATE TABLE "api_call_ledger" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"called_at" timestamp with time zone NOT NULL,
	"kst_date" date NOT NULL,
	"endpoint" text NOT NULL,
	"purpose" text NOT NULL,
	"corp_code" char(8),
	"rcept_no" char(14),
	"http_status" integer,
	"dart_status" text,
	"duration_ms" integer NOT NULL,
	"error_class" text
);
--> statement-breakpoint
CREATE TABLE "system_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "corp" (
	"corp_code" char(8) PRIMARY KEY NOT NULL,
	"corp_name" text NOT NULL,
	"corp_name_eng" text,
	"stock_code" char(6),
	"corp_cls" char(1),
	"modify_date" date,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "corp_corp_code_chk" CHECK ("corp"."corp_code" ~ '^[0-9]{8}$'),
	CONSTRAINT "corp_stock_code_chk" CHECK ("corp"."stock_code" is null or "corp"."stock_code" ~ '^[0-9A-Z]{6}$'),
	CONSTRAINT "corp_corp_cls_chk" CHECK ("corp"."corp_cls" is null or "corp"."corp_cls" in ('Y', 'K', 'N', 'E'))
);
--> statement-breakpoint
CREATE TABLE "corp_master_sync" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text NOT NULL,
	"source_sha256" char(64),
	"rows_total" integer,
	"inserted" integer,
	"updated" integer,
	"error_code" text,
	CONSTRAINT "corp_master_sync_status_chk" CHECK ("corp_master_sync"."status" in ('running', 'success', 'skipped', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "workspace_member" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"corp_code" char(8) NOT NULL,
	"role" text NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"effective_to" timestamp with time zone,
	"backfill_status" text DEFAULT 'pending' NOT NULL,
	"backfill_completed_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_member_role_chk" CHECK ("workspace_member"."role" in ('our', 'peer')),
	CONSTRAINT "workspace_member_backfill_status_chk" CHECK ("workspace_member"."backfill_status" in ('pending', 'running', 'done', 'paused_cap')),
	CONSTRAINT "workspace_member_effective_range_chk" CHECK ("workspace_member"."effective_to" is null or "workspace_member"."effective_to" >= "workspace_member"."effective_from")
);
--> statement-breakpoint
CREATE TABLE "company_poll_state" (
	"corp_code" char(8) PRIMARY KEY NOT NULL,
	"last_success_at" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"last_error_class" text,
	"last_dart_status" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "filing" (
	"rcept_no" char(14) PRIMARY KEY NOT NULL,
	"corp_code" char(8) NOT NULL,
	"corp_name" text NOT NULL,
	"stock_code" char(6),
	"corp_cls" char(1),
	"report_nm" text NOT NULL,
	"report_nm_detail" text,
	"base_report_nm" text NOT NULL,
	"prefixes" text[] DEFAULT '{}'::text[] NOT NULL,
	"is_amendment" boolean DEFAULT false NOT NULL,
	"original_rcept_no" char(14),
	"category" text NOT NULL,
	"classifier_version" integer NOT NULL,
	"flr_nm" text,
	"rcept_dt" date NOT NULL,
	"rm" text,
	"is_backfill" boolean DEFAULT false NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"first_seen_poll_run_id" bigint,
	"raw" jsonb NOT NULL,
	CONSTRAINT "filing_rcept_no_chk" CHECK ("filing"."rcept_no" ~ '^[0-9]{14}$'),
	CONSTRAINT "filing_corp_code_chk" CHECK ("filing"."corp_code" ~ '^[0-9]{8}$'),
	CONSTRAINT "filing_stock_code_chk" CHECK ("filing"."stock_code" is null or "filing"."stock_code" ~ '^[0-9A-Z]{6}$'),
	CONSTRAINT "filing_corp_cls_chk" CHECK ("filing"."corp_cls" is null or "filing"."corp_cls" in ('Y', 'K', 'N', 'E')),
	CONSTRAINT "filing_original_rcept_no_chk" CHECK ("filing"."original_rcept_no" is null or "filing"."original_rcept_no" ~ '^[0-9]{14}$')
);
--> statement-breakpoint
CREATE TABLE "poll_company_run" (
	"poll_run_id" bigint NOT NULL,
	"corp_code" char(8) NOT NULL,
	"status" text NOT NULL,
	"pages" integer DEFAULT 0 NOT NULL,
	"items_seen" integer DEFAULT 0 NOT NULL,
	"items_new" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_class" text,
	"dart_status" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "poll_company_run_poll_run_id_corp_code_pk" PRIMARY KEY("poll_run_id","corp_code")
);
--> statement-breakpoint
CREATE TABLE "poll_run" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"slot_start" timestamp with time zone,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'running' NOT NULL,
	CONSTRAINT "poll_run_kind_chk" CHECK ("poll_run"."kind" in ('scheduled', 'manual', 'backfill')),
	CONSTRAINT "poll_run_status_chk" CHECK ("poll_run"."status" in ('running', 'success', 'partial', 'halted', 'maintenance', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "alert" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"rcept_no" char(14) NOT NULL,
	"corp_code" char(8) NOT NULL,
	"role_at_detection" text NOT NULL,
	"category" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "alert_role_chk" CHECK ("alert"."role_at_detection" in ('our', 'peer'))
);
--> statement-breakpoint
CREATE TABLE "notification_delivery" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"alert_id" bigint NOT NULL,
	"channel" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_delivery_channel_chk" CHECK ("notification_delivery"."channel" in ('slack')),
	CONSTRAINT "notification_delivery_status_chk" CHECK ("notification_delivery"."status" in ('pending', 'sending', 'sent', 'failed', 'unknown', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "document_file" (
	"rcept_no" char(14) NOT NULL,
	"file_name" text NOT NULL,
	"seq" integer NOT NULL,
	"encoding" text NOT NULL,
	"text_sha256" char(64) NOT NULL,
	"char_count" integer NOT NULL,
	CONSTRAINT "document_file_rcept_no_file_name_pk" PRIMARY KEY("rcept_no","file_name")
);
--> statement-breakpoint
CREATE TABLE "document_paragraph" (
	"rcept_no" char(14) NOT NULL,
	"file_name" text NOT NULL,
	"para_id" text NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"char_start" integer NOT NULL,
	"char_end" integer NOT NULL,
	"section_path" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "document_paragraph_rcept_no_file_name_para_id_pk" PRIMARY KEY("rcept_no","file_name","para_id"),
	CONSTRAINT "document_paragraph_kind_chk" CHECK ("document_paragraph"."kind" in ('heading', 'para', 'table_row')),
	CONSTRAINT "document_paragraph_range_chk" CHECK ("document_paragraph"."char_start" >= 0 and "document_paragraph"."char_end" >= "document_paragraph"."char_start")
);
--> statement-breakpoint
CREATE TABLE "filing_document" (
	"rcept_no" char(14) PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"zip_sha256" char(64),
	"zip_bytes" "bytea",
	"zip_size" integer,
	"fetched_at" timestamp with time zone,
	"not_found_attempts" integer DEFAULT 0 NOT NULL,
	"extractor_version" integer,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "filing_document_status_chk" CHECK ("filing_document"."status" in ('pending', 'fetched', 'not_found', 'extract_failed', 'deferred_cap')),
	CONSTRAINT "filing_document_not_found_attempts_chk" CHECK ("filing_document"."not_found_attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "citation" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" bigint NOT NULL,
	"rcept_no" char(14) NOT NULL,
	"file_name" text NOT NULL,
	"para_id" text NOT NULL,
	"char_start" integer NOT NULL,
	"char_end" integer NOT NULL,
	"quote" text NOT NULL,
	CONSTRAINT "citation_owner_type_chk" CHECK ("citation"."owner_type" in ('summary_bullet', 'qa_answer')),
	CONSTRAINT "citation_range_chk" CHECK ("citation"."char_start" >= 0 and "citation"."char_end" >= "citation"."char_start")
);
--> statement-breakpoint
CREATE TABLE "filing_summary" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"rcept_no" char(14) NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"provider" text,
	"model_requested" text,
	"model_used" text,
	"prompt_version" text,
	"source_text_sha256" char(64),
	"input_chars" integer,
	"truncated" boolean DEFAULT false NOT NULL,
	"output_raw" jsonb,
	"input_tokens" integer,
	"output_tokens" integer,
	"stop_reason" text,
	"error_class" text,
	"created_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "filing_summary_status_chk" CHECK ("filing_summary"."status" in ('queued', 'waiting_source', 'generating', 'ready', 'no_source', 'validation_failed', 'cap_exceeded', 'failed', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "llm_call" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"called_at" timestamp with time zone NOT NULL,
	"kst_date" date NOT NULL,
	"purpose" text NOT NULL,
	"rcept_no" char(14),
	"provider" text NOT NULL,
	"model" text,
	"status" text NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"error_class" text,
	CONSTRAINT "llm_call_filing_summary_rcept_chk" CHECK ("llm_call"."purpose" <> 'filing_summary' or "llm_call"."rcept_no" is not null),
	CONSTRAINT "llm_call_status_chk" CHECK ("llm_call"."status" in ('pending', 'succeeded', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "summary_bullet" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"summary_id" bigint NOT NULL,
	"seq" integer NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_session" (
	"token_hash" char(64) PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "login_attempt" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"ip_hash" text NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	"success" boolean NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspace_member" ADD CONSTRAINT "workspace_member_corp_code_corp_corp_code_fk" FOREIGN KEY ("corp_code") REFERENCES "public"."corp"("corp_code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_poll_state" ADD CONSTRAINT "company_poll_state_corp_code_corp_corp_code_fk" FOREIGN KEY ("corp_code") REFERENCES "public"."corp"("corp_code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "filing" ADD CONSTRAINT "filing_first_seen_poll_run_id_poll_run_id_fk" FOREIGN KEY ("first_seen_poll_run_id") REFERENCES "public"."poll_run"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "poll_company_run" ADD CONSTRAINT "poll_company_run_poll_run_id_poll_run_id_fk" FOREIGN KEY ("poll_run_id") REFERENCES "public"."poll_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert" ADD CONSTRAINT "alert_rcept_no_filing_rcept_no_fk" FOREIGN KEY ("rcept_no") REFERENCES "public"."filing"("rcept_no") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery" ADD CONSTRAINT "notification_delivery_alert_id_alert_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alert"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_file" ADD CONSTRAINT "document_file_rcept_no_filing_document_rcept_no_fk" FOREIGN KEY ("rcept_no") REFERENCES "public"."filing_document"("rcept_no") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_paragraph" ADD CONSTRAINT "document_paragraph_file_fk" FOREIGN KEY ("rcept_no","file_name") REFERENCES "public"."document_file"("rcept_no","file_name") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "filing_document" ADD CONSTRAINT "filing_document_rcept_no_filing_rcept_no_fk" FOREIGN KEY ("rcept_no") REFERENCES "public"."filing"("rcept_no") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "filing_summary" ADD CONSTRAINT "filing_summary_rcept_no_filing_rcept_no_fk" FOREIGN KEY ("rcept_no") REFERENCES "public"."filing"("rcept_no") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "summary_bullet" ADD CONSTRAINT "summary_bullet_summary_id_filing_summary_id_fk" FOREIGN KEY ("summary_id") REFERENCES "public"."filing_summary"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_call_ledger_kst_date_purpose_idx" ON "api_call_ledger" USING btree ("kst_date","purpose");--> statement-breakpoint
CREATE INDEX "api_call_ledger_called_idx" ON "api_call_ledger" USING btree ("called_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "corp_stock_code_idx" ON "corp" USING btree ("stock_code");--> statement-breakpoint
CREATE INDEX "corp_name_trgm_idx" ON "corp" USING gin ("corp_name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "corp_master_sync_status_started_idx" ON "corp_master_sync" USING btree ("status","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_member_active_corp_uq" ON "workspace_member" USING btree ("corp_code") WHERE "workspace_member"."effective_to" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_member_active_our_uq" ON "workspace_member" USING btree ("role") WHERE "workspace_member"."role" = 'our' and "workspace_member"."effective_to" is null;--> statement-breakpoint
CREATE INDEX "workspace_member_corp_idx" ON "workspace_member" USING btree ("corp_code","effective_from");--> statement-breakpoint
CREATE INDEX "filing_feed_idx" ON "filing" USING btree ("rcept_dt" DESC NULLS LAST,"rcept_no" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "filing_corp_feed_idx" ON "filing" USING btree ("corp_code","rcept_dt" DESC NULLS LAST,"rcept_no" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "filing_corp_base_nm_idx" ON "filing" USING btree ("corp_code","base_report_nm","rcept_no");--> statement-breakpoint
CREATE INDEX "filing_category_idx" ON "filing" USING btree ("category");--> statement-breakpoint
CREATE INDEX "filing_first_seen_poll_run_idx" ON "filing" USING btree ("first_seen_poll_run_id");--> statement-breakpoint
CREATE INDEX "poll_company_run_corp_idx" ON "poll_company_run" USING btree ("corp_code");--> statement-breakpoint
CREATE INDEX "poll_run_started_idx" ON "poll_run" USING btree ("started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "alert_rcept_no_uq" ON "alert" USING btree ("rcept_no");--> statement-breakpoint
CREATE INDEX "alert_created_idx" ON "alert" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "alert_unread_idx" ON "alert" USING btree ("created_at" DESC NULLS LAST) WHERE "alert"."read_at" is null;--> statement-breakpoint
CREATE INDEX "alert_corp_idx" ON "alert" USING btree ("corp_code");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_delivery_alert_channel_uq" ON "notification_delivery" USING btree ("alert_id","channel");--> statement-breakpoint
CREATE INDEX "citation_owner_idx" ON "citation" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "filing_summary_rcept_no_uq" ON "filing_summary" USING btree ("rcept_no");--> statement-breakpoint
CREATE UNIQUE INDEX "llm_call_filing_summary_uq" ON "llm_call" USING btree ("rcept_no") WHERE "llm_call"."purpose" = 'filing_summary';--> statement-breakpoint
CREATE INDEX "llm_call_kst_date_purpose_idx" ON "llm_call" USING btree ("kst_date","purpose");--> statement-breakpoint
CREATE UNIQUE INDEX "summary_bullet_summary_seq_uq" ON "summary_bullet" USING btree ("summary_id","seq");--> statement-breakpoint
CREATE INDEX "admin_session_expires_idx" ON "admin_session" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "login_attempt_ip_time_idx" ON "login_attempt" USING btree ("ip_hash","attempted_at");--> statement-breakpoint
CREATE INDEX "login_attempt_failed_time_idx" ON "login_attempt" USING btree ("attempted_at") WHERE "login_attempt"."success" = false;