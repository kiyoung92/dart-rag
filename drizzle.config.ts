// drizzle-kit 설정. `pnpm db:generate` 로 src/db/schema 변경분을 drizzle/ 에 SQL 로 생성한다.
// 적용은 `pnpm db:migrate` (scripts/migrate.ts) 로만 한다 (push 사용 금지).
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgres://dart:dart@localhost:54339/dart_api',
  },
});
