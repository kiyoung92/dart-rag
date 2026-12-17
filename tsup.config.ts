// 워커·운영 도구 번들 설정 (Node 24 ESM)
// - src/worker/main.ts       → dist/worker.js
// - scripts/migrate.ts       → dist/migrate.js        (컨테이너에서 tsx 없이 마이그레이션 실행)
// - scripts/hash-password.ts → dist/hash-password.js  (컨테이너에서 관리자 비밀번호 해시 생성)
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    worker: 'src/worker/main.ts',
    migrate: 'scripts/migrate.ts',
    'hash-password': 'scripts/hash-password.ts',
  },
  outDir: 'dist',
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  sourcemap: true,
  clean: true,
  splitting: false,
  // 런타임 의존성은 node_modules 에서 로드 (pg 등 네이티브 선택 로딩 보존)
  skipNodeModulesBundle: true,
});
