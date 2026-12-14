// P3-M1 (P3-14): ESLint 가 재무 일괄 적재 워커 모듈(core/financials — OpenDART 호출·적재) 경계를 실제로 강제한다.
// 웹 코드(src/app, src/server, src/proxy.ts, UI, src/lib)에서 core/financials 를 정적·상대·동적으로 import 하면 오류이고,
// 워커 코드에서는 허용된다. 웹이 쓸 수 있는 모듈(@/db/schema/financials, @/lib/fin-bulk)은 오류가 아니다.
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

describe('재무 워커 모듈(core/financials) 경계 ESLint 규칙', () => {
  it.each(WEB_FILES)('%s 에서 core/financials 정적 import(@/ 별칭)는 오류다', async (_n, file) => {
    const code = `import * as m from '@/core/financials/bulk-load';\nexport const x = m;\n`;
    const msgs = await messages(file, code);
    expect(msgs.length).toBeGreaterThan(0);
    expect(msgs.join('\n')).toContain('core/financials');
  });

  it.each(WEB_FILES.filter(([, file]) => file !== 'src/proxy.ts'))(
    '%s 에서 core/financials 상대 경로 import 도 오류다',
    async (_n, file) => {
      const depth = file.split('/').length - 2;
      const up = '../'.repeat(depth);
      const code = `import * as m from '${up}core/financials/plan';\nexport const x = m;\n`;
      expect((await messages(file, code)).length).toBeGreaterThan(0);
    },
  );

  it.each(WEB_FILES)('%s 에서 core/financials 동적 import 도 오류다', async (_n, file) => {
    const code = `export async function load() {\n  return import('@/core/financials/persist');\n}\n`;
    expect((await messages(file, code)).length).toBeGreaterThan(0);
  });

  it("src/proxy.ts 에서 './core/financials/…' 상대 import 와 동적 import 는 오류다", async () => {
    const stat = `import * as m from './core/financials/plan';\nexport const x = m;\n`;
    expect((await messages('src/proxy.ts', stat)).length).toBeGreaterThan(0);
    const dyn = `export async function load() {\n  return import('./core/financials/plan');\n}\n`;
    expect((await messages('src/proxy.ts', dyn)).length).toBeGreaterThan(0);
  });

  it('UI(src/components, src/app 페이지)에서도 core/financials import 는 오류다', async () => {
    const code = `import * as m from '@/core/financials/accounts';\nexport const x = m;\n`;
    expect((await messages('src/components/ZzBoundary.tsx', code)).length).toBeGreaterThan(0);
    expect((await messages('src/app/status/zz-boundary.tsx', code)).length).toBeGreaterThan(0);
  });

  it('공용 lib(src/lib)에서도 core/financials 동적 import 는 오류다', async () => {
    const code = `export async function load() {\n  return import('@/core/financials/plan');\n}\n`;
    expect((await messages('src/lib/zz-boundary.ts', code)).length).toBeGreaterThan(0);
  });

  it('웹에서 OpenDART 클라이언트(core/opendart)를 직접 import 하는 것도 여전히 오류다 (회귀 대조)', async () => {
    const code = `import * as m from '@/core/opendart/client';\nexport const x = m;\n`;
    expect((await messages('src/server/queries/zz-boundary.ts', code)).length).toBeGreaterThan(0);
  });

  it('워커 코드(src/worker)에서는 core/financials 가 허용된다 (양성 대조)', async () => {
    const code = `import * as m from '@/core/financials/bulk-load';\nexport const x = m;\n`;
    expect(await messages('src/worker/zz-boundary.ts', code)).toEqual([]);
  });

  it('core 안의 다른 워커 모듈(src/core/financials 자신)은 상호 import 가 허용된다 (양성 대조)', async () => {
    const code = `import { planFinPeriods } from './plan';\nexport const x = planFinPeriods;\n`;
    expect(await messages('src/core/financials/zz-boundary.ts', code)).toEqual([]);
  });

  it('웹 코드가 쓰는 모듈(@/db/schema/financials, @/lib/fin-bulk, @/core/jobs/queues)은 오류가 아니다 (양성 대조)', async () => {
    const code = [
      `import { finLoadPeriod } from '@/db/schema/financials';`,
      `import { FIN_LOAD_STATUS_LABELS } from '@/lib/fin-bulk';`,
      `import { enqueueJob } from '@/core/jobs/queues';`,
      `export const x = [finLoadPeriod, FIN_LOAD_STATUS_LABELS, enqueueJob];`,
      '',
    ].join('\n');
    expect(await messages('src/app/api/admin/zz-boundary/route.ts', code)).toEqual([]);
    expect(await messages('src/server/queries/zz-boundary.ts', code)).toEqual([]);
  });
});
