-- P2-M5 이월(0010): 쓰이지 않는 report_chunk 본문 trgm GIN 인덱스를 지운다 (ADR-082).
-- Q&A 키워드 레그는 strpos 기반(K5)이라 이 인덱스를 쓰지 않는다 (ADR-076). 데이터 변경·재작성·백필은 없다.
-- pg_trgm 확장은 corp_name_trgm_idx(회사명 검색)가 쓰므로 남겨 둔다.
-- drizzle migrate() 가 한 트랜잭션으로 실행하므로 CONCURRENTLY 는 쓰지 않는다 (기존 마이그레이션과 같은 방식).
-- DROP INDEX 는 report_chunk 에 짧게(밀리초) ACCESS EXCLUSIVE 잠금을 건다.
DROP INDEX "report_chunk_body_trgm_idx";
