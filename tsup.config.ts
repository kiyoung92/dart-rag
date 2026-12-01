// 워커 번들 설정: src/worker/main.ts → dist/worker.js (Node 24 ESM)
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { worker: 'src/worker/main.ts' },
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
