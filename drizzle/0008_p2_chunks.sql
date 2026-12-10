-- P2-M2 사업보고서 청크·임베딩 색인: report_chunk 테이블, report 의 색인 메타데이터 열 4개와 CHECK 2개.
-- 청크 1행에 임베딩(vector(1024), bge-m3) 1개를 같은 행에 둔다. 벡터 근사 인덱스(HNSW·IVFFlat)는 만들지 않는다
-- (보고서 1건 범위의 정확 검색은 PK (report_id, chunk_no) 로 충분하다, ADR-054). 본문 trigram GIN 은 P2-M3 키워드 검색용.
-- vector 확장(0007)과 pg_trgm 확장(0000)이 이미 있어야 한다.
-- 잠금: report ADD COLUMN(널 허용, 기본값 없음)은 메타데이터만 바꾼다(짧은 ACCESS EXCLUSIVE).
-- CHECK 추가 2개는 report 를 한 번 검사한다 (수십 행 규모). 새 테이블은 비어 있다.
-- drizzle migrate() 가 대기 중인 마이그레이션을 한 트랜잭션으로 실행하므로 실패하면 전체가 0007 상태로 되돌아간다.
-- 업그레이드 후 첫 기동 때 워커가 queued 보고서를 모두 색인한다 (README 의 0008 업그레이드 절, REPORT_INDEX_ENABLED).
-- 수동 롤백은 docs/DATA_MODEL.md 의 0008 블록을 0007 블록보다 먼저 실행한다.
CREATE TABLE "report_chunk" (
	"report_id" bigint NOT NULL,
	"chunk_no" integer NOT NULL,
	"file_name" text NOT NULL,
	"start_seq" integer NOT NULL,
	"end_seq" integer NOT NULL,
	"heading_path" text[] DEFAULT '{}'::text[] NOT NULL,
	"table_context" text,
	"body" text NOT NULL,
	"embedding" vector(1024),
	"embedding_model" text,
	"embedded_at" timestamp with time zone,
	CONSTRAINT "report_chunk_report_id_chunk_no_pk" PRIMARY KEY("report_id","chunk_no"),
	CONSTRAINT "report_chunk_no_chk" CHECK ("report_chunk"."chunk_no" >= 0),
	CONSTRAINT "report_chunk_seq_chk" CHECK ("report_chunk"."start_seq" >= 0 AND "report_chunk"."end_seq" >= "report_chunk"."start_seq"),
	CONSTRAINT "report_chunk_body_chk" CHECK (length("report_chunk"."body") > 0),
	CONSTRAINT "report_chunk_embedding_chk" CHECK (("report_chunk"."embedding" IS NULL) = ("report_chunk"."embedding_model" IS NULL) AND ("report_chunk"."embedding" IS NULL) = ("report_chunk"."embedded_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "report" ADD COLUMN "chunk_count" integer;--> statement-breakpoint
ALTER TABLE "report" ADD COLUMN "chunker_version" smallint;--> statement-breakpoint
ALTER TABLE "report" ADD COLUMN "embed_model" text;--> statement-breakpoint
ALTER TABLE "report" ADD COLUMN "indexed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "report_chunk" ADD CONSTRAINT "report_chunk_report_id_report_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."report"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_chunk_body_trgm_idx" ON "report_chunk" USING gin ("body" gin_trgm_ops);--> statement-breakpoint
ALTER TABLE "report" ADD CONSTRAINT "report_chunk_count_chk" CHECK ("report"."chunk_count" IS NULL OR "report"."chunk_count" >= 0);--> statement-breakpoint
ALTER TABLE "report" ADD CONSTRAINT "report_ready_chk" CHECK ("report"."index_status" <> 'ready' OR ("report"."chunk_count" IS NOT NULL AND "report"."embed_model" IS NOT NULL AND "report"."indexed_at" IS NOT NULL));