-- 커스텀 마이그레이션: 확장 모듈
-- pg_trgm: 회사명 부분 일치 검색용 GIN 트라이그램 인덱스 (M1 corp 테이블에서 사용)
-- (vector 확장은 Phase 2 에서 생성한다)
CREATE EXTENSION IF NOT EXISTS pg_trgm;
