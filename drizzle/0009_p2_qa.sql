-- P2-M3 사업보고서 Q&A: qa_question(질문 1건) · qa_answer(답변 문장 1개) 테이블과 CHECK·FK·인덱스.
-- 인용은 기존 citation 테이블(owner_type 'qa_answer'), LLM 호출은 기존 llm_call(purpose 'qa_answer')을 쓰므로 기존 테이블 DDL 은 없다.
-- 대기 중(queued·generating) 질문은 전체에서 최대 1건: 상수 식 (true) 부분 유니크 인덱스 qa_question_pending_uq (D9, P2-11).
-- 질문당 LLM 호출 1건: qa_question.llm_call_id 유니크 (qa_question_llm_call_uq).
-- 순수 추가(빈 테이블 2개)이며 기존 행을 바꾸거나 채우지 않는다. report·llm_call 을 참조하는 FK 생성 동안 짧은 SHARE ROW EXCLUSIVE 잠금.
-- 수동 롤백 SQL 은 docs/DATA_MODEL.md 의 test:rollback-0009 블록 (0009 → 0008 → … 순서로 먼저 실행한다).
CREATE TABLE "qa_answer" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"question_id" bigint NOT NULL,
	"seq" integer NOT NULL,
	"text" text NOT NULL,
	"number_warning" boolean DEFAULT false NOT NULL,
	CONSTRAINT "qa_answer_seq_chk" CHECK ("qa_answer"."seq" BETWEEN 1 AND 5),
	CONSTRAINT "qa_answer_text_chk" CHECK (char_length("qa_answer"."text") BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "qa_question" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"report_id" bigint NOT NULL,
	"question" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error_class" text,
	"provider" text,
	"model_requested" text,
	"model_used" text,
	"prompt_version" text,
	"embed_model" text,
	"llm_call_id" bigint,
	"context_chunks" integer,
	"input_chars" integer,
	"input_tokens" integer,
	"output_tokens" integer,
	"stop_reason" text,
	"dropped_statements" integer DEFAULT 0 NOT NULL,
	"dropped_citations" integer DEFAULT 0 NOT NULL,
	"output_raw" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	CONSTRAINT "qa_question_text_chk" CHECK (char_length("qa_question"."question") BETWEEN 1 AND 500),
	CONSTRAINT "qa_question_status_chk" CHECK ("qa_question"."status" in ('queued', 'generating', 'ready', 'no_evidence', 'validation_failed', 'cap_exceeded', 'failed')),
	CONSTRAINT "qa_question_dropped_chk" CHECK ("qa_question"."dropped_statements" >= 0 AND "qa_question"."dropped_citations" >= 0),
	CONSTRAINT "qa_question_terminal_chk" CHECK (("qa_question"."status" in ('queued', 'generating')) = ("qa_question"."completed_at" IS NULL)),
	CONSTRAINT "qa_question_call_chk" CHECK ("qa_question"."status" NOT IN ('ready', 'no_evidence', 'validation_failed') OR "qa_question"."llm_call_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "qa_answer" ADD CONSTRAINT "qa_answer_question_id_qa_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."qa_question"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_question" ADD CONSTRAINT "qa_question_report_id_report_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."report"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_question" ADD CONSTRAINT "qa_question_llm_call_id_llm_call_id_fk" FOREIGN KEY ("llm_call_id") REFERENCES "public"."llm_call"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "qa_answer_question_seq_uq" ON "qa_answer" USING btree ("question_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "qa_question_pending_uq" ON "qa_question" USING btree ((true)) WHERE "qa_question"."status" in ('queued', 'generating');--> statement-breakpoint
CREATE UNIQUE INDEX "qa_question_llm_call_uq" ON "qa_question" USING btree ("llm_call_id");