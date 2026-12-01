// 통합 테스트 프로젝트 전역 설정: 테스트 DB 를 1회 마이그레이션한다.
import { migrateTestDatabase } from './db';

export default async function setup(): Promise<void> {
  await migrateTestDatabase();
}
