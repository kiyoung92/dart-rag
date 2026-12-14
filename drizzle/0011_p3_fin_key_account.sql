-- P3-M1 재무 주요계정 일괄 적재(0011): fin_key_account(주요계정 값)·fin_load_period(기간별 적재 상태) 테이블을 만든다.
-- 새 테이블만 만든다. 기존 테이블은 바꾸지 않으며 잠금·데이터 변경·백필이 없다. FK 와 보조 인덱스도 없다.
-- 금액은 원 단위 정확 정수(bigint)이고 '-' 는 null 이다 (P3-5). 계정 키 목록은 TS 고정 집합이며 DB 는 형식만 검사한다.
-- drizzle migrate() 가 한 트랜잭션으로 실행하므로 실패하면 전체가 0010 상태로 되돌아간다.
CREATE TABLE "fin_key_account" (
	"corp_code" char(8) NOT NULL,
	"bsns_year" smallint NOT NULL,
	"reprt_code" char(5) NOT NULL,
	"fs_div" char(3) NOT NULL,
	"account_key" text NOT NULL,
	"sj_div" text NOT NULL,
	"account_nm" text NOT NULL,
	"ord" smallint NOT NULL,
	"currency" char(3) NOT NULL,
	"rcept_no" char(14) NOT NULL,
	"thstrm_dt" text NOT NULL,
	"period_start" date,
	"period_end" date,
	"thstrm_amount" bigint,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "fin_key_account_pk" PRIMARY KEY("corp_code","bsns_year","reprt_code","fs_div","account_key"),
	CONSTRAINT "fin_key_account_corp_code_chk" CHECK ("fin_key_account"."corp_code" ~ '^[0-9]{8}$'),
	CONSTRAINT "fin_key_account_bsns_year_chk" CHECK ("fin_key_account"."bsns_year" BETWEEN 2000 AND 2100),
	CONSTRAINT "fin_key_account_reprt_code_chk" CHECK ("fin_key_account"."reprt_code" IN ('11011', '11012', '11013', '11014')),
	CONSTRAINT "fin_key_account_fs_div_chk" CHECK ("fin_key_account"."fs_div" IN ('CFS', 'OFS')),
	CONSTRAINT "fin_key_account_key_chk" CHECK ("fin_key_account"."account_key" ~ '^[a-z][a-z0-9_]{0,63}$'),
	CONSTRAINT "fin_key_account_sj_div_chk" CHECK ("fin_key_account"."sj_div" IN ('BS', 'IS', 'CIS', 'CF', 'SCE')),
	CONSTRAINT "fin_key_account_ord_chk" CHECK ("fin_key_account"."ord" >= 0),
	CONSTRAINT "fin_key_account_currency_chk" CHECK ("fin_key_account"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "fin_key_account_rcept_no_chk" CHECK ("fin_key_account"."rcept_no" ~ '^[0-9]{14}$'),
	CONSTRAINT "fin_key_account_period_chk" CHECK ("fin_key_account"."period_start" IS NULL OR "fin_key_account"."period_end" IS NULL OR "fin_key_account"."period_start" <= "fin_key_account"."period_end")
);
--> statement-breakpoint
CREATE TABLE "fin_load_period" (
	"bsns_year" smallint NOT NULL,
	"reprt_code" char(5) NOT NULL,
	"status" text NOT NULL,
	"stop_reason" text,
	"pass_started_at" timestamp with time zone NOT NULL,
	"last_attempt_at" timestamp with time zone NOT NULL,
	"last_completed_at" timestamp with time zone,
	"cursor_corp_code" char(8),
	"corp_count" integer DEFAULT 0 NOT NULL,
	"batches_ok" integer DEFAULT 0 NOT NULL,
	"batches_no_data" integer DEFAULT 0 NOT NULL,
	"batches_failed" integer DEFAULT 0 NOT NULL,
	"failures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "fin_load_period_pk" PRIMARY KEY("bsns_year","reprt_code"),
	CONSTRAINT "fin_load_period_bsns_year_chk" CHECK ("fin_load_period"."bsns_year" BETWEEN 2000 AND 2100),
	CONSTRAINT "fin_load_period_reprt_code_chk" CHECK ("fin_load_period"."reprt_code" IN ('11011', '11012', '11013', '11014')),
	CONSTRAINT "fin_load_period_status_chk" CHECK ("fin_load_period"."status" IN ('running', 'paused', 'completed', 'failed')),
	CONSTRAINT "fin_load_period_cursor_chk" CHECK ("fin_load_period"."cursor_corp_code" IS NULL OR "fin_load_period"."cursor_corp_code" ~ '^[0-9]{8}$'),
	CONSTRAINT "fin_load_period_counts_chk" CHECK ("fin_load_period"."corp_count" >= 0 AND "fin_load_period"."batches_ok" >= 0 AND "fin_load_period"."batches_no_data" >= 0 AND "fin_load_period"."batches_failed" >= 0),
	CONSTRAINT "fin_load_period_failures_chk" CHECK (jsonb_typeof("fin_load_period"."failures") = 'array')
);
