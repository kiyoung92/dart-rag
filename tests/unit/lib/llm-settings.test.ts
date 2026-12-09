// M3 (LS2, LS4, LS8): LLM 설정 공용 상수·형식 검사
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  API_KEY_PROVIDERS,
  API_KEY_RE,
  CLOUD_MODEL_NAME_RE,
  LLM_ACTIVE_PROVIDERS,
  LLM_ERROR_CODES,
  LLM_ERROR_LABELS,
  LLM_PROVIDER_IDS,
  LLM_PROVIDER_LABELS,
  OLLAMA_EXCLUDED_REASONS,
  OLLAMA_EXCLUDED_REASON_LABELS,
  OLLAMA_MODEL_NAME_RE,
  isApiKeyProvider,
  isLlmActiveProvider,
  isLlmErrorCode,
  isLlmProviderId,
  isValidModelName,
} from '@/lib/llm-settings';

describe('제공자 목록', () => {
  it('mock 은 저장 가능한 활성 제공자에 없다 (LS9)', () => {
    expect(LLM_ACTIVE_PROVIDERS).toEqual(['none', 'ollama', 'anthropic', 'openai']);
    expect(isLlmActiveProvider('mock')).toBe(false);
    expect(isLlmProviderId('mock')).toBe(false);
    expect(isLlmProviderId('none')).toBe(false);
  });

  it('API 키 제공자는 anthropic/openai 뿐이다 (Ollama 는 키 없음)', () => {
    expect([...API_KEY_PROVIDERS]).toEqual(['anthropic', 'openai']);
    expect(isApiKeyProvider('ollama')).toBe(false);
    expect(isApiKeyProvider('anthropic')).toBe(true);
  });

  it('모든 제공자(+none, mock)에 한국어 라벨이 있다', () => {
    for (const p of [...LLM_ACTIVE_PROVIDERS, 'mock'] as const) {
      expect(LLM_PROVIDER_LABELS[p], p).toMatch(/\S/);
    }
    expect(LLM_PROVIDER_IDS).toHaveLength(3);
  });

  it('타입 가드는 문자열이 아닌 값을 거부한다', () => {
    for (const v of [undefined, null, 1, {}, ['ollama']]) {
      expect(isLlmProviderId(v)).toBe(false);
      expect(isLlmActiveProvider(v)).toBe(false);
      expect(isApiKeyProvider(v)).toBe(false);
      expect(isLlmErrorCode(v)).toBe(false);
    }
  });
});

describe('모델 이름 형식', () => {
  it.each(['qwen3:8b', 'exaone3.5:7.8b', 'llama3.1:8b', 'hf.co/user/repo:Q4_K_M', 'a'])(
    'Ollama 이름 허용: %s',
    (name) => {
      expect(OLLAMA_MODEL_NAME_RE.test(name)).toBe(true);
      expect(isValidModelName('ollama', name)).toBe(true);
    },
  );

  it.each([
    '',
    ' qwen3:8b',
    'qwen3:8b ',
    'qwen 3',
    '-qwen',
    '.hidden',
    'a;rm -rf',
    'a\nb',
    '한글모델',
    'a'.repeat(201),
  ])('Ollama 이름 거부: %j', (name) => {
    expect(isValidModelName('ollama', name)).toBe(false);
  });

  it('Ollama 이름은 200자까지 허용한다', () => {
    expect(OLLAMA_MODEL_NAME_RE.test('a'.repeat(200))).toBe(true);
  });

  it.each(['claude-opus-5-5', 'gpt-5.1', 'ft:gpt-4o-mini:org:x:id', 'o3'])(
    '클라우드 이름 허용: %s',
    (name) => {
      expect(CLOUD_MODEL_NAME_RE.test(name)).toBe(true);
      expect(isValidModelName('anthropic', name)).toBe(true);
      expect(isValidModelName('openai', name)).toBe(true);
    },
  );

  it.each(['', 'gpt 5', 'a/b', 'hf.co/u/r', '-x', 'a'.repeat(129), 'x\ty'])(
    '클라우드 이름 거부: %j',
    (name) => {
      expect(isValidModelName('anthropic', name)).toBe(false);
      expect(isValidModelName('openai', name)).toBe(false);
    },
  );
});

describe('API 키 형식 (LS4)', () => {
  it('공백 없는 출력 가능 ASCII 20–512자만 허용한다', () => {
    expect(API_KEY_RE.test('a'.repeat(20))).toBe(true);
    expect(API_KEY_RE.test('a'.repeat(512))).toBe(true);
    expect(API_KEY_RE.test('sk-ant-example_key-000000000000')).toBe(true);
    expect(API_KEY_RE.test('a'.repeat(19))).toBe(false);
    expect(API_KEY_RE.test('a'.repeat(513))).toBe(false);
  });

  it.each([
    ['공백 포함', 'aaaaaaaaaa aaaaaaaaaaa'],
    ['개행 포함', 'aaaaaaaaaa\naaaaaaaaaaa'],
    ['탭 포함', 'aaaaaaaaaa\taaaaaaaaaaa'],
    ['한글 포함', 'aaaaaaaaaa한글aaaaaaaaaaa'],
    ['제어 문자', 'aaaaaaaaaa\x00aaaaaaaaaaa'],
    ['빈 문자열', ''],
  ])('거부: %s', (_n, v) => {
    expect(API_KEY_RE.test(v)).toBe(false);
  });
});

describe('오류 코드 (LS8)', () => {
  it('모든 코드에 비어 있지 않은 한국어 라벨이 있고 라벨 키와 코드 목록이 일치한다', () => {
    expect(Object.keys(LLM_ERROR_LABELS).sort()).toEqual([...LLM_ERROR_CODES].sort());
    for (const code of LLM_ERROR_CODES) {
      expect(LLM_ERROR_LABELS[code], code).toMatch(/[가-힣]/);
      expect(isLlmErrorCode(code)).toBe(true);
    }
    expect(isLlmErrorCode('vendor_said_no')).toBe(false);
  });

  it('제외 사유 라벨이 모두 있다', () => {
    for (const r of OLLAMA_EXCLUDED_REASONS) {
      expect(OLLAMA_EXCLUDED_REASON_LABELS[r]).toMatch(/\S/);
    }
  });
});

describe('웹 번들 안전성', () => {
  it('이 모듈은 외부 서비스 비밀 변수 이름을 담지 않는다', () => {
    const src = readFileSync(
      path.resolve(import.meta.dirname, '../../../src/lib/llm-settings.ts'),
      'utf8',
    );
    expect(src).not.toMatch(/ANTHROPIC_API_KEY|OPENAI_API_KEY/);
  });
});
