// 사용법:
//   pnpm db:migrate            → DATABASE_URL 에 적용
//   pnpm db:migrate --test     → TEST_DATABASE_URL 에 적용
//   pnpm db:migrate:test       → 위와 동일
import { runMigrations } from '../src/db/migrate';
import { maskString } from '../src/core/shared/logger';

async function main(): Promise<void> {
  const useTest = process.argv.includes('--test');
  const key = useTest ? 'TEST_DATABASE_URL' : 'DATABASE_URL';
  const url = process.env[key];
  if (!url) {
    console.error(
      `[migrate] ${key} 가 설정되지 않았습니다. .env 를 확인하세요 (.env.example 참고).`,
    );
    process.exit(1);
  }
  console.log(`[migrate] ${key} 에 마이그레이션 적용 중: ${maskString(url)}`);
  await runMigrations(url);
  console.log('[migrate] 완료');
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[migrate] 실패: ${maskString(msg)}`);
  process.exit(1);
});
