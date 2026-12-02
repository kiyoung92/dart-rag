-- 관심 회사 단일 목록 전환: 대량보유 알림 설정 컬럼 추가 → 기존 역할 매핑 → 역할 컬럼·제약·인덱스 제거
ALTER TABLE "workspace_member" ADD COLUMN "large_holding_alert" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- 데이터 매핑: 기존 role='our' 행(종료된 이력 포함)은 켜짐, 'peer' 는 기본값(꺼짐) 유지 → 현재 동작 보존
UPDATE "workspace_member" SET "large_holding_alert" = true WHERE "role" = 'our';--> statement-breakpoint
DROP INDEX "workspace_member_active_our_uq";--> statement-breakpoint
ALTER TABLE "workspace_member" DROP CONSTRAINT "workspace_member_role_chk";--> statement-breakpoint
ALTER TABLE "workspace_member" DROP COLUMN "role";--> statement-breakpoint
ALTER TABLE "alert" DROP CONSTRAINT "alert_role_chk";--> statement-breakpoint
ALTER TABLE "alert" DROP COLUMN "role_at_detection";
