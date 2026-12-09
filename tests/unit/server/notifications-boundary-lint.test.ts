// M4-7: ESLint 가 Slack 모듈 경계를 실제로 강제한다 — 웹 코드(src/app/api, src/server, src/proxy.ts)에서
// core/notifications 를 정적·상대·동적으로 import 하면 오류이고, 워커 코드에서는 허용된다.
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

describe('Slack 모듈(core/notifications) 경계 ESLint 규칙', () => {
  it.each(WEB_FILES)('%s 에서 정적 import(@/ 별칭)는 오류다', async (_n, file) => {
    const code = `import { deliverSlackAlert } from '@/core/notifications/slack-delivery';\nexport const x = deliverSlackAlert;\n`;
    expect((await messages(file, code)).length).toBeGreaterThan(0);
  });

  it.each(WEB_FILES.filter(([, file]) => file !== 'src/proxy.ts'))(
    '%s 에서 상대 경로 import 도 오류다',
    async (_n, file) => {
      const depth = file.split('/').length - 2; // src/ 아래 깊이
      const up = '../'.repeat(depth);
      const code = `import { buildSlackMessage } from '${up}core/notifications/slack-format';\nexport const x = buildSlackMessage;\n`;
      expect((await messages(file, code)).length).toBeGreaterThan(0);
    },
  );

  // src/proxy.ts 는 src/ 바로 아래라 상대 경로가 './core/...' / './worker/...' 가 된다.
  it.each([
    './core/notifications/slack-sender',
    './core/notifications',
    './core/llm/decrypt',
    './core/opendart/client',
    './worker/main',
    './worker',
  ])("src/proxy.ts 에서 상대 경로 '%s' import 는 오류다", async (spec) => {
    const code = `import * as m from '${spec}';\nexport const x = m;\n`;
    expect((await messages('src/proxy.ts', code)).length).toBeGreaterThan(0);
  });

  it("src/proxy.ts 에서 동적 import('./core/notifications/…') 도 오류다", async () => {
    const code = `export async function load() {\n  return import('./core/notifications/slack-sender');\n}\n`;
    expect((await messages('src/proxy.ts', code)).length).toBeGreaterThan(0);
  });

  it.each(['./core/llm-settings/crypto', './server/contracts', './workers', './lib/alerts-query'])(
    "src/proxy.ts 의 정상 상대 import '%s' 는 오류가 아니다 (양성 대조)",
    async (spec) => {
      const code = `import * as m from '${spec}';\nexport const x = m;\n`;
      expect(await messages('src/proxy.ts', code)).toEqual([]);
    },
  );

  it("'./worker' 패턴은 proxy.ts 에만 적용된다 — 하위 디렉터리 파일의 './worker' 는 오류가 아니다 (양성 대조)", async () => {
    const code = `import * as m from './worker';\nexport const x = m;\n`;
    expect(await messages('src/server/zz-boundary.ts', code)).toEqual([]);
  });

  it.each(WEB_FILES)('%s 에서 동적 import 도 오류다', async (_n, file) => {
    const code = `export async function load() {\n  return import('@/core/notifications/slack-sender');\n}\n`;
    expect((await messages(file, code)).length).toBeGreaterThan(0);
  });

  it('워커 코드(src/worker)에서는 허용된다 (양성 대조)', async () => {
    const code = `import { deliverSlackAlert } from '@/core/notifications/slack-delivery';\nexport const x = deliverSlackAlert;\n`;
    expect(await messages('src/worker/zz-boundary.ts', code)).toEqual([]);
  });

  it('웹 코드의 정상 import(@/server, @/lib)는 오류가 아니다 (양성 대조)', async () => {
    const code = `import { PAGE_SIZE } from '@/server/contracts';\nimport { dartViewerUrl } from '@/lib/dart-viewer';\nexport const x = [PAGE_SIZE, dartViewerUrl];\n`;
    expect(await messages('src/server/queries/zz-boundary.ts', code)).toEqual([]);
  });
});
