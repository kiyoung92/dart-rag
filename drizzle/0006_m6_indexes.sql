-- M6 인덱스: 백필 재개 판단의 완료 작업 조회(jobs)와 알림함 목록 정렬(alert)을 인덱스 스캔으로 바꾼다.
-- DESC 열은 NULLS FIRST 로 만든다 (ORDER BY ... DESC 의 기본값과 같아야 플래너가 정렬 키로 쓴다).
-- drizzle migrate() 가 한 트랜잭션으로 실행하므로 CONCURRENTLY 는 쓰지 않는다 (기존 마이그레이션과 같은 방식, 적용 중 해당 테이블 쓰기 잠금).
-- 새 인덱스를 먼저 만든 뒤 대체되는 alert_created_idx 를 지운다.
CREATE INDEX "jobs_dedupe_key_terminal_idx" ON "jobs" USING btree ("dedupe_key","id" DESC NULLS FIRST) WHERE "jobs"."status" in ('succeeded', 'failed', 'dead') and "jobs"."dedupe_key" is not null;--> statement-breakpoint
CREATE INDEX "alert_created_id_idx" ON "alert" USING btree ("created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
DROP INDEX "alert_created_idx";
