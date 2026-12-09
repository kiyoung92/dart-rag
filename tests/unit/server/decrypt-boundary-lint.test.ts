// M3 (LS5): ESLint 가 복호화 경계를 실제로 강제한다 — 웹 코드·UI·core/llm-settings 에서 core/llm import 와
// node:crypto 의 createDecipheriv import 는 오류, 워커 코드에서는 허용된다.
import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const eslint = new ESLint({ cwd: ROOT });

async function lint(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, filePath) });
  return (result?.messages ?? [])
    .filter((m) => m.ruleId === 'no-restricted-imports')
    .map((m) => m.message);
}

/** no-restricted-syntax(동적 import 금지) 위반 메시지 */
async function lintSyntax(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, filePath) });
  return (result?.messages ?? [])
    .filter((m) => m.ruleId === 'no-restricted-syntax')
    .map((m) => m.message);
}

const importsDecrypt = `import { openApiKey } from '@/core/llm/decrypt';\nexport const x = openApiKey;\n`;
const importsDecipher = `import { createDecipheriv } from 'node:crypto';\nexport const x = createDecipheriv;\n`;
const importsDecipherBare = `import { createDecipheriv } from 'crypto';\nexport const x = createDecipheriv;\n`;
const importsRelative = `import { openApiKey } from '../llm/decrypt';\nexport const x = openApiKey;\n`;

describe('복호화 경계 ESLint 규칙 (LS5)', () => {
  it.each([
    ['웹 읽기 모델', 'src/server/queries/zz-boundary.ts'],
    ['API 라우트', 'src/app/api/admin/llm/zz-boundary/route.ts'],
    ['암호화 전용 공용 모듈', 'src/core/llm-settings/zz-boundary.ts'],
    ['UI 컴포넌트', 'src/components/llm/zz-boundary.tsx'],
  ])('%s 에서 @/core/llm 을 import 하면 오류다', async (_n, file) => {
    expect((await lint(file, importsDecrypt)).length).toBeGreaterThan(0);
  });

  it.each([
    ['웹 읽기 모델', 'src/server/queries/zz-boundary.ts'],
    ['API 라우트', 'src/app/api/admin/llm/zz-boundary/route.ts'],
    ['암호화 전용 공용 모듈', 'src/core/llm-settings/zz-boundary.ts'],
    ['UI 컴포넌트', 'src/components/llm/zz-boundary.tsx'],
  ])(
    '%s 에서 createDecipheriv 를 node:crypto 와 crypto 로 import 하면 오류다',
    async (_n, file) => {
      expect((await lint(file, importsDecipher)).length).toBeGreaterThan(0);
      expect((await lint(file, importsDecipherBare)).length).toBeGreaterThan(0);
    },
  );

  it('core/llm-settings 에서 상대 경로(../llm/…)로 우회해도 막는다', async () => {
    expect(
      (await lint('src/core/llm-settings/zz-boundary.ts', importsRelative)).length,
    ).toBeGreaterThan(0);
  });

  // B3: 경로 중간의 `.`·`..` 세그먼트로 접두어 기반 규칙을 우회하는 시도도 막는다
  it.each([
    ['웹 읽기 모델', 'src/server/queries/zz-boundary.ts'],
    ['API 라우트', 'src/app/api/admin/llm/zz-boundary/route.ts'],
    ['암호화 전용 공용 모듈', 'src/core/llm-settings/zz-boundary.ts'],
    ['UI 컴포넌트', 'src/components/llm/zz-boundary.tsx'],
  ])('%s 에서 `.`/`..` 세그먼트 우회 import 를 막는다', async (_n, file) => {
    for (const spec of [
      '@/core/llm-settings/../llm/resolve',
      '@/core/./llm/resolve',
      '@/core/../core/llm/decrypt',
      '../llm-settings/../llm/decrypt',
      './../llm/decrypt',
      '../../core/./llm/decrypt',
    ]) {
      const code = `import { x } from '${spec}';\nexport const y = x;\n`;
      expect((await lint(file, code)).length, spec).toBeGreaterThan(0);
    }
  });

  it('정규화된 경로의 정상 import(`../` 로 시작, `./` 로 시작, `@/`)는 오류가 아니다 (양성 대조)', async () => {
    for (const spec of [
      '@/core/llm-settings/secret-box',
      '../llm-settings/repository',
      './secret-box',
      '../../lib/llm-settings',
    ]) {
      const code = `import { x } from '${spec}';\nexport const y = x;\n`;
      expect(await lint('src/core/llm-settings/zz-boundary.ts', code), spec).toEqual([]);
    }
  });

  it('워커 전용 모듈(src/core/llm, src/worker)에서는 허용된다 (양성 대조)', async () => {
    expect(await lint('src/worker/zz-boundary.ts', importsDecrypt)).toEqual([]);
    expect(await lint('src/core/llm/zz-boundary.ts', importsDecipher)).toEqual([]);
  });

  it('암호화(createCipheriv)는 웹에서도 허용된다', async () => {
    const code = `import { createCipheriv } from 'node:crypto';\nexport const x = createCipheriv;\n`;
    expect(await lint('src/core/llm-settings/zz-boundary.ts', code)).toEqual([]);
    expect(await lint('src/server/queries/zz-boundary.ts', code)).toEqual([]);
  });
});

// R2: 경계 규칙과 무관한 대상(@/lib/…)으로도 `//` 와 중간 `.` 세그먼트 자체를 금지한다.
// (우회에 쓰이는 모양을 대상과 상관없이 막으므로, 다른 경계 규칙이 걸리지 않는 지정자로 새 패턴만 따로 검증한다)
const PATH_ANOMALY_FILES: Array<[string, string]> = [
  ['웹 읽기 모델', 'src/server/queries/zz-boundary.ts'],
  ['API 라우트', 'src/app/api/admin/llm/zz-boundary/route.ts'],
  ['암호화 전용 공용 모듈', 'src/core/llm-settings/zz-boundary.ts'],
  ['UI 컴포넌트', 'src/components/llm/zz-boundary.tsx'],
  ['공용 lib', 'src/lib/zz-boundary.ts'],
];

describe('경로 이상 패턴 ESLint 규칙 (R2: `//`, 중간 `.` 세그먼트)', () => {
  it.each(PATH_ANOMALY_FILES)(
    '%s 에서 `//` 또는 중간 `.` 세그먼트 import 는 오류다',
    async (_n, file) => {
      for (const spec of [
        '@/lib//llm-settings',
        '@/lib/./llm-settings',
        '../.././lib/llm-settings',
        '../lib//llm-settings',
        './a/./b',
        '../a/.',
      ]) {
        const code = `import { x } from '${spec}';\nexport const y = x;\n`;
        expect((await lint(file, code)).length, spec).toBeGreaterThan(0);
      }
    },
  );

  it.each([
    ['웹 읽기 모델', 'src/server/queries/zz-boundary.ts'],
    ['API 라우트', 'src/app/api/admin/llm/zz-boundary/route.ts'],
    ['암호화 전용 공용 모듈', 'src/core/llm-settings/zz-boundary.ts'],
    ['UI 컴포넌트', 'src/components/llm/zz-boundary.tsx'],
  ])(
    '%s 에서 `//` 우회(@/core//llm/decrypt)와 `./` 중간 세그먼트 우회(../.././core/llm/decrypt)를 막는다',
    async (_n, file) => {
      for (const spec of ['@/core//llm/decrypt', '../.././core/llm/decrypt']) {
        const code = `import { x } from '${spec}';\nexport const y = x;\n`;
        expect((await lint(file, code)).length, spec).toBeGreaterThan(0);
      }
    },
  );

  // 정상 지정자는 어떤 블록에서도 새 규칙에 걸리지 않아야 한다 (오탐 방지)
  it.each(PATH_ANOMALY_FILES)(
    '%s 에서 정상 지정자는 새 규칙에 걸리지 않는다 (양성 대조)',
    async (_n, file) => {
      for (const spec of [
        '@/lib/a.b',
        './.hidden',
        '../..',
        '../../..',
        './foo',
        './foo/bar',
        '../foo',
        '../../foo/bar.baz',
        'next/font/google',
        '@/lib/llm-settings',
      ]) {
        const code = `import x from '${spec}';\nexport const y = x;\n`;
        const messages = await lint(file, code);
        // 다른 경계 규칙(예: src/lib 의 서버 모듈 금지)이 아니라 경로 이상 규칙에 걸렸는지만 본다
        expect(
          messages.filter((m) => m.includes("'//'") || m.includes("'.' 또는 '..' 세그먼트")),
          spec,
        ).toEqual([]);
      }
    },
  );

  it('src/lib 에서도 `.`/`..` 중간 세그먼트와 `//` 우회로 서버 모듈에 접근하는 import 를 막는다', async () => {
    for (const spec of ['@/core//llm/decrypt', '@/lib/../core/llm/decrypt', '../x/../core/llm']) {
      const code = `import { x } from '${spec}';\nexport const y = x;\n`;
      expect((await lint('src/lib/zz-boundary.ts', code)).length, spec).toBeGreaterThan(0);
    }
  });

  it('워커 전용 코드(src/worker, src/core/llm)에는 새 규칙이 적용되지 않는다 (양성 대조)', async () => {
    const code = `import { x } from '../.././core/llm/decrypt';\nexport const y = x;\n`;
    expect(await lint('src/worker/zz-boundary.ts', code)).toEqual([]);
  });
});

// R2: 동적 import 도 정적 import 와 같은 경계를 지킨다 (no-restricted-syntax)
describe('동적 import 금지 ESLint 규칙 (R2)', () => {
  const WEB_FILES: Array<[string, string]> = [
    ['웹 읽기 모델', 'src/server/queries/zz-boundary.ts'],
    ['API 라우트', 'src/app/api/admin/llm/zz-boundary/route.ts'],
    ['UI 컴포넌트', 'src/components/llm/zz-boundary.tsx'],
    ['UI 페이지', 'src/app/zz-boundary/page.tsx'],
    ['암호화 전용 공용 모듈', 'src/core/llm-settings/zz-boundary.ts'],
  ];
  const dyn = (expr: string) => `export async function f() {\n  return ${expr};\n}\n`;

  it.each(WEB_FILES)('%s 에서 core/llm 을 import() 하면 오류다 (문자열·백틱)', async (_n, file) => {
    for (const expr of [
      `import('@/core/llm/resolve')`,
      `import("@/core/llm/decrypt")`,
      'import(`@/core/llm/resolve`)',
      `import('../../core/llm/jobs')`,
      'import(`../../core/llm/decrypt`)',
      `import('@/core/llm')`,
    ]) {
      expect((await lintSyntax(file, dyn(expr))).length, expr).toBeGreaterThan(0);
    }
  });

  // 워커 진입점을 불러오면 markWorkerProcess() 가 실행되어 런타임 복호화 가드가 풀린다
  it.each([...WEB_FILES, ['공용 lib', 'src/lib/zz-boundary.ts'] as [string, string]])(
    '%s 에서 src/worker 를 import() 하면 오류다 (문자열·백틱·상대 경로)',
    async (_n, file) => {
      for (const expr of [
        `import('@/worker/main')`,
        'import(`@/worker/main`)',
        `import('../../../worker/main')`,
        'import(`../../worker/handlers`)',
      ]) {
        expect((await lintSyntax(file, dyn(expr))).length, expr).toBeGreaterThan(0);
      }
    },
  );

  it('src/lib 에서도 core/llm 동적 import 를 막는다', async () => {
    const file = 'src/lib/zz-boundary.ts';
    for (const expr of [`import('@/core/llm/resolve')`, 'import(`@/core/llm/decrypt`)']) {
      expect((await lintSyntax(file, dyn(expr))).length, expr).toBeGreaterThan(0);
    }
    expect(await lintSyntax(file, dyn(`import('./llm-settings')`))).toEqual([]);
  });

  it('core/llm-settings 에서는 상대 경로(../llm/…) 동적 import 도 막는다', async () => {
    const file = 'src/core/llm-settings/zz-boundary.ts';
    for (const expr of [`import('../llm/decrypt')`, 'import(`../llm/decrypt`)']) {
      expect((await lintSyntax(file, dyn(expr))).length, expr).toBeGreaterThan(0);
    }
  });

  it.each(WEB_FILES)(
    '%s 에서 core/llm-settings·일반 모듈의 동적 import 는 오류가 아니다 (양성 대조)',
    async (_n, file) => {
      for (const expr of [
        `import('@/core/llm-settings/secret-box')`,
        'import(`@/core/llm-settings/secret-box`)',
        `import('@/lib/llm-settings')`,
        `import('./foo')`,
        `import('next/dynamic')`,
        // 표현식이 있는 템플릿은 정적으로 판별할 수 없어 이 규칙의 대상이 아니다
        'import(`@/lib/${name}`)',
        // 키워드 llm 이 이름 일부일 뿐인 경로
        `import('@/lib/llm-settings-helper')`,
        `import('../llm-settings/repository')`,
      ]) {
        expect(await lintSyntax(file, dyn(expr)), expr).toEqual([]);
      }
    },
  );

  it('워커 코드(src/worker, src/core/llm)에서는 core/llm 동적 import 가 허용된다 (양성 대조)', async () => {
    for (const file of ['src/worker/zz-boundary.ts', 'src/core/llm/zz-boundary.ts']) {
      expect(await lintSyntax(file, dyn(`import('@/core/llm/decrypt')`)), file).toEqual([]);
    }
  });
});
