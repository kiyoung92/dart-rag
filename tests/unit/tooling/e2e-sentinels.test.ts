// E2E 키 유출 점검용 합성 sentinel 값의 형식 보증:
// - 워커 환경 스키마를 통과한다 (워커 프로세스가 같은 값을 받아도 부팅 검증에 걸리지 않는다)
// - 실제 비밀 형식(Anthropic·OpenAI·Slack 웹훅·OpenDART 헥스)과 겹치지 않아 외부 비밀 스캐너가 오탐하지 않는다
// - 식별 조각은 정확히 한 sentinel 에만 들어 있고 앱 소스(src/)에는 없어서 유출 스캔이 오탐·미탐하지 않는다
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseWorkerEnv, type EnvSource } from '@/core/config/env';
import { E2E_SENTINEL_FRAGMENTS, E2E_SENTINELS } from '../../e2e/support/env';

const entries = Object.entries(E2E_SENTINELS);

// .githooks/pre-commit 내장 규칙 + 벤더 접두사. 이 파일이 훅에 걸리지 않도록 조각을 이어 만든다
const SECRET_SHAPES: Array<[string, RegExp]> = [
  ['Anthropic(훅)', new RegExp('sk-ant-' + '[A-Za-z0-9_-]{20,}')],
  ['OpenAI(훅)', new RegExp('sk-(proj-)?' + '[A-Za-z0-9_-]{32,}')],
  [
    'Slack 웹훅(훅)',
    new RegExp(
      'hooks\\.slack\\.com/services/T' + '[A-Za-z0-9]{6,}/B[A-Za-z0-9]{6,}/[A-Za-z0-9]{16,}',
    ),
  ],
  ['sk- 접두사', new RegExp('(^|[^A-Za-z0-9])sk-')],
  ['Slack 호스트', new RegExp('hooks\\.slack\\.com')],
  ['Slack 토큰 접두사', new RegExp('xox[abposr]-')],
  ['소문자 헥스 40자(OpenDART 실제 키 형식)', /^[0-9a-f]{40}$/],
  ['Slack T…/B… 경로', new RegExp('/T[A-Z0-9]{6,}/B[A-Z0-9]{6,}')],
];

const baseWorker: EnvSource = { DATABASE_URL: 'postgres://dart:pw-do-not-leak@localhost:54339/x' };

describe('E2E sentinel 값', () => {
  it('4개 키가 모두 있고 서로 다르며 20자보다 길다 (스캔이 "없어서 통과"하지 않게)', () => {
    expect(entries.map(([k]) => k).sort()).toEqual(
      ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENDART_API_KEY', 'SLACK_WEBHOOK_URL'].sort(),
    );
    const values = entries.map(([, v]) => v as string);
    expect(new Set(values).size).toBe(values.length);
    for (const v of values) expect(v.length).toBeGreaterThan(20);
  });

  it('워커 환경 스키마를 통과한다 (OpenDART 40자 영숫자, Slack https)', () => {
    const env = parseWorkerEnv({ ...baseWorker, ...E2E_SENTINELS });
    expect(env.OPENDART_API_KEY).toBe(E2E_SENTINELS.OPENDART_API_KEY);
    expect(env.OPENDART_API_KEY).toMatch(/^[A-Za-z0-9]{40}$/);
    expect(env.SLACK_WEBHOOK_URL).toBe(E2E_SENTINELS.SLACK_WEBHOOK_URL);
    expect(env.ANTHROPIC_API_KEY).toBe(E2E_SENTINELS.ANTHROPIC_API_KEY);
    expect(env.OPENAI_API_KEY).toBe(E2E_SENTINELS.OPENAI_API_KEY);
  });

  it.each(entries)('%s 는 실제 비밀 형식과 겹치지 않는다', (_key, value) => {
    for (const [name, re] of SECRET_SHAPES) {
      expect(re.test(value), `${name} 와 일치`).toBe(false);
    }
  });
});

describe('E2E sentinel 식별 조각', () => {
  const values = Object.values(E2E_SENTINELS) as string[];

  it('조각마다 정확히 한 sentinel 에만 들어 있다', () => {
    expect(E2E_SENTINEL_FRAGMENTS.length).toBeGreaterThanOrEqual(values.length);
    for (const f of E2E_SENTINEL_FRAGMENTS) {
      const hits = values.filter((v) => v.includes(f));
      expect(hits, `조각 ${f}`).toHaveLength(1);
    }
    // 모든 sentinel 이 적어도 하나의 조각으로 식별된다
    for (const v of values) {
      expect(
        E2E_SENTINEL_FRAGMENTS.some((f) => v.includes(f)),
        `식별 조각이 없는 sentinel: ${v.slice(0, 12)}…`,
      ).toBe(true);
    }
  });

  it('조각과 값 어느 것도 앱 소스(src/)에 나타나지 않는다', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(join(process.cwd(), 'src'));
    expect(files.length).toBeGreaterThan(50);
    const needles = [...E2E_SENTINEL_FRAGMENTS, ...values];
    const found: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const n of needles) if (text.includes(n)) found.push(`${f}: ${n}`);
    }
    expect(found).toEqual([]);
  });
});
