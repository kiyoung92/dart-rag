-- P3-M3 전체 재무제표(0012): fin_full_statement(회사·연도·보고서·기준당 스냅숏, 정규화 행 jsonb)·fin_raw_statement(응답 원본, rcept_no 별 버전) 테이블을 만든다.
-- 새 테이블만 만든다. 기존 테이블은 바꾸지 않으며 잠금·데이터 변경·백필이 없다. FK 와 보조 인덱스도 없다 (모든 읽기는 PK 조회).
-- 금액은 jsonb 안에 원 단위 정확 정수 문자열로 둔다 (JSON 숫자 금지: 2^53 초과 값의 정밀도 손실 방지). 원본은 어떤 화면에도 노출하지 않는다.
-- drizzle migrate() 가 한 트랜잭션으로 실행하므로 실패하면 전체가 0011 상태로 되돌아간다.
CREATE TABLE "fin_full_statement" (
	"corp_code" char(8) NOT NULL,
	"bsns_year" smallint NOT NULL,
	"reprt_code" char(5) NOT NULL,
	"fs_div" char(3) NOT NULL,
	"status" text NOT NULL,
	"rcept_no" char(14),
	"currency" char(3),
	"rows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"row_count" smallint DEFAULT 0 NOT NULL,
	"main_row_count" smallint DEFAULT 0 NOT NULL,
	"nonstandard_count" smallint DEFAULT 0 NOT NULL,
	"rejected_count" smallint DEFAULT 0 NOT NULL,
	"fetched_at" timestamp with time zone,
	"attempted_at" timestamp with time zone NOT NULL,
	"consecutive_failures" smallint DEFAULT 0 NOT NULL,
	"last_error_class" text,
	"last_dart_status" text,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "fin_full_statement_pk" PRIMARY KEY("corp_code","bsns_year","reprt_code","fs_div"),
	CONSTRAINT "fin_full_statement_corp_code_chk" CHECK ("fin_full_statement"."corp_code" ~ '^[0-9]{8}$'),
	CONSTRAINT "fin_full_statement_bsns_year_chk" CHECK ("fin_full_statement"."bsns_year" BETWEEN 2000 AND 2100),
	CONSTRAINT "fin_full_statement_reprt_code_chk" CHECK ("fin_full_statement"."reprt_code" IN ('11011', '11012', '11013', '11014')),
	CONSTRAINT "fin_full_statement_fs_div_chk" CHECK ("fin_full_statement"."fs_div" IN ('CFS', 'OFS')),
	CONSTRAINT "fin_full_statement_status_chk" CHECK ("fin_full_statement"."status" IN ('ok', 'no_data', 'failed')),
	CONSTRAINT "fin_full_statement_rcept_no_chk" CHECK ("fin_full_statement"."rcept_no" IS NULL OR "fin_full_statement"."rcept_no" ~ '^[0-9]{14}$'),
	CONSTRAINT "fin_full_statement_ok_rcept_chk" CHECK ("fin_full_statement"."status" <> 'ok' OR "fin_full_statement"."rcept_no" IS NOT NULL),
	CONSTRAINT "fin_full_statement_currency_chk" CHECK ("fin_full_statement"."currency" IS NULL OR "fin_full_statement"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "fin_full_statement_rows_chk" CHECK (jsonb_typeof("fin_full_statement"."rows") = 'array'),
	CONSTRAINT "fin_full_statement_counts_chk" CHECK ("fin_full_statement"."row_count" >= 0 AND "fin_full_statement"."main_row_count" >= 0 AND "fin_full_statement"."nonstandard_count" >= 0 AND "fin_full_statement"."rejected_count" >= 0 AND "fin_full_statement"."consecutive_failures" >= 0)
);
--> statement-breakpoint
CREATE TABLE "fin_raw_statement" (
	"corp_code" char(8) NOT NULL,
	"bsns_year" smallint NOT NULL,
	"reprt_code" char(5) NOT NULL,
	"fs_div" char(3) NOT NULL,
	"rcept_no" char(14) NOT NULL,
	"body" jsonb NOT NULL,
	"body_bytes" integer NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "fin_raw_statement_pk" PRIMARY KEY("corp_code","bsns_year","reprt_code","fs_div","rcept_no"),
	CONSTRAINT "fin_raw_statement_corp_code_chk" CHECK ("fin_raw_statement"."corp_code" ~ '^[0-9]{8}$'),
	CONSTRAINT "fin_raw_statement_bsns_year_chk" CHECK ("fin_raw_statement"."bsns_year" BETWEEN 2000 AND 2100),
	CONSTRAINT "fin_raw_statement_reprt_code_chk" CHECK ("fin_raw_statement"."reprt_code" IN ('11011', '11012', '11013', '11014')),
	CONSTRAINT "fin_raw_statement_fs_div_chk" CHECK ("fin_raw_statement"."fs_div" IN ('CFS', 'OFS')),
	CONSTRAINT "fin_raw_statement_rcept_no_chk" CHECK ("fin_raw_statement"."rcept_no" ~ '^[0-9]{14}$'),
	CONSTRAINT "fin_raw_statement_body_chk" CHECK (jsonb_typeof("fin_raw_statement"."body") = 'object'),
	CONSTRAINT "fin_raw_statement_body_bytes_chk" CHECK ("fin_raw_statement"."body_bytes" >= 0)
);
