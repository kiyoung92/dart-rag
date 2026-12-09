// M5-28: ESLint 가 원문 수집·요약 모듈 경계를 실제로 강제한다 — 웹 코드(src/app, src/server, src/proxy.ts, UI)에서
// core/documents · core/summaries 를 정적·상대·동적으로 import 하면 오류이고, 워커 코드에서는 허용된다.
import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const eslint = new ESLint({ cwd: ROOT });

async function messages(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, filePath) });
  return (result?.messages ?? [])
    .filter((m) => m.ruleId === 'no-restricted-imports' || m.ruleId === 'no-restricted-syntax')
    .map((m) => `${m.ruleId}: ${m.message}`);
}

const WEB_FILES = [
  ['웹 읽기 모델', 'src/server/queries/zz-boundary.ts'],
  ['웹 서버 모듈', 'src/server/zz-boundary.ts'],
  ['API 라우트', 'src/app/api/admin/zz-boundary/route.ts'],
  ['프록시', 'src/proxy.ts'],
] as const;
const MODULES = ['documents', 'summaries'] as const;

describe('원문·요약 모듈(core/documents, core/summaries) 경계 ESLint 규칙', () => {
  for (const mod of MODULES) {
    it.each(WEB_FILES)(`%s 에서 core/${mod} 정적 import(@/ 별칭)는 오류다`, async (_n, file) => {
      const code = `import * as m from '@/core/${mod}/zz';\nexport const x = m;\n`;
      expect((await messages(file, code)).length).toBeGreaterThan(0);
    });

    it.each(WEB_FILES.filter(([, file]) => file !== 'src/proxy.ts'))(
      `%s 에서 core/${mod} 상대 경로 import 도 오류다`,
      async (_n, file) => {
        const depth = file.split('/').length - 2;
        const up = '../'.repeat(depth);
        const code = `import * as m from '${up}core/${mod}/zz';\nexport const x = m;\n`;
        expect((await messages(file, code)).length).toBeGreaterThan(0);
      },
    );

    it.each(WEB_FILES)(`%s 에서 core/${mod} 동적 import 도 오류다`, async (_n, file) => {
      const code = `export async function load() {\n  return import('@/core/${mod}/zz');\n}\n`;
      expect((await messages(file, code)).length).toBeGreaterThan(0);
    });

    it(`src/proxy.ts 에서 './core/${mod}/…' 상대 import 와 동적 import 는 오류다`, async () => {
      const stat = `import * as m from './core/${mod}/zz';\nexport const x = m;\n`;
      expect((await messages('src/proxy.ts', stat)).length).toBeGreaterThan(0);
      const dyn = `export async function load() {\n  return import('./core/${mod}/zz');\n}\n`;
      expect((await messages('src/proxy.ts', dyn)).length).toBeGreaterThan(0);
    });

    it(`UI(src/components, src/app 페이지)에서도 core/${mod} import 는 오류다`, async () => {
      const code = `import * as m from '@/core/${mod}/zz';\nexport const x = m;\n`;
      expect((await messages('src/components/ZzBoundary.tsx', code)).length).toBeGreaterThan(0);
      expect(
        (await messages('src/app/filings/[rceptNo]/source/zz-boundary.tsx', code)).length,
      ).toBeGreaterThan(0);
    });

    it(`워커 코드(src/worker)에서는 core/${mod} 가 허용된다 (양성 대조)`, async () => {
      const code = `import * as m from '@/core/${mod}/zz';\nexport const x = m;\n`;
      expect(await messages('src/worker/zz-boundary.ts', code)).toEqual([]);
    });
  }

  it('웹 코드의 정상 import(@/server, @/lib)는 오류가 아니다 (양성 대조)', async () => {
    const code = `import { PAGE_SIZE } from '@/server/contracts';\nimport { dartViewerUrl } from '@/lib/dart-viewer';\nexport const x = [PAGE_SIZE, dartViewerUrl];\n`;
    expect(await messages('src/server/queries/zz-boundary.ts', code)).toEqual([]);
  });
});
