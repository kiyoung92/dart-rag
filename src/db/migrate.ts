// 마이그레이션 실행기 (scripts/migrate.ts 및 테스트 하네스에서 사용).
// drizzle/ 폴더의 SQL 마이그레이션을 순서대로 적용한다. 이미 적용된 것은 건너뛴다.

import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb, createPool } from './client';

/** 저장소 루트의 drizzle/ 폴더 (현재 작업 디렉터리 기준) */
export const MIGRATIONS_FOLDER = path.resolve(process.cwd(), 'drizzle');

export async function runMigrations(
  connectionString: string,
  migrationsFolder = MIGRATIONS_FOLDER,
): Promise<void> {
  const pool = createPool(connectionString, { max: 1, applicationName: 'dart-api-migrate' });
  try {
    await migrate(createDb(pool), { migrationsFolder });
  } finally {
    await pool.end();
  }
}
