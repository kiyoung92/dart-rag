// M3 (LS3): system_state['llm_ollama_models'] 의 방어적 해석
import { describe, expect, it } from 'vitest';
import { parseLlmOllamaModelsValue } from '@/db/schema/llm';

const valid = {
  status: 'success',
  jobId: 7,
  refreshedAt: '2026-12-02T01:00:00.000Z',
  lastSuccessAt: '2026-12-02T01:00:00.000Z',
  error: null,
  models: [{ name: 'qwen3:8b', parameterSize: '8.2B', family: 'qwen3', sizeBytes: 5225388164 }],
  excluded: [{ name: 'bge-m3:latest', reason: 'no_completion' }],
};

describe('parseLlmOllamaModelsValue', () => {
  it('정상 값을 그대로 해석한다', () => {
    expect(parseLlmOllamaModelsValue(valid)).toEqual(valid);
  });

  it.each([null, undefined, 'x', 1, [], true])('객체가 아니면 null: %j', (v) => {
    expect(parseLlmOllamaModelsValue(v)).toBeNull();
  });

  it.each([
    ['status 없음', { ...valid, status: undefined }],
    ['status 알 수 없음', { ...valid, status: 'weird' }],
    ['refreshedAt 형식 오류', { ...valid, refreshedAt: 'yesterday' }],
    ['refreshedAt 없음', { ...valid, refreshedAt: undefined }],
    ['jobId 0', { ...valid, jobId: 0 }],
    ['jobId 문자열', { ...valid, jobId: '7' }],
    ['jobId 소수', { ...valid, jobId: 1.5 }],
  ])('필수 필드가 잘못되면 null: %s', (_n, v) => {
    expect(parseLlmOllamaModelsValue(v)).toBeNull();
  });

  it('잘못된 모델 항목(이름 형식, 비객체)은 버리고 나머지는 유지한다', () => {
    const out = parseLlmOllamaModelsValue({
      ...valid,
      models: [
        { name: 'ok:1b' },
        { name: 'bad name' },
        { name: 12 },
        null,
        'str',
        { name: '-lead' },
      ],
    });
    expect(out?.models).toEqual([
      { name: 'ok:1b', parameterSize: null, family: null, sizeBytes: null },
    ]);
  });

  it('제외 항목은 이름과 사유가 모두 유효해야 한다', () => {
    const out = parseLlmOllamaModelsValue({
      ...valid,
      excluded: [
        { name: 'a:1b', reason: 'no_completion' },
        { name: 'b:1b', reason: 'unknown_capabilities' },
        { name: 'c:1b', reason: 'because' },
        { name: 'bad name', reason: 'no_completion' },
      ],
    });
    expect(out?.excluded.map((e) => e.name)).toEqual(['a:1b', 'b:1b']);
  });

  it('보조 필드(parameterSize, family, sizeBytes)의 비정상 값은 null 로 정리한다', () => {
    const out = parseLlmOllamaModelsValue({
      ...valid,
      models: [{ name: 'a:1b', parameterSize: 'x'.repeat(101), family: '', sizeBytes: -5 }],
    });
    expect(out?.models[0]).toEqual({
      name: 'a:1b',
      parameterSize: null,
      family: null,
      sizeBytes: null,
    });
  });

  it('배열이 아니거나 없으면 빈 배열, 200개를 넘으면 잘라낸다', () => {
    const none = parseLlmOllamaModelsValue({ ...valid, models: 'x', excluded: undefined });
    expect(none?.models).toEqual([]);
    expect(none?.excluded).toEqual([]);
    const many = parseLlmOllamaModelsValue({
      ...valid,
      models: Array.from({ length: 300 }, (_, i) => ({ name: `m${i}:1b` })),
    });
    expect(many?.models).toHaveLength(200);
  });

  it('알 수 없는 오류 코드는 internal_error, 알려진 코드는 유지, 없으면 null', () => {
    expect(parseLlmOllamaModelsValue({ ...valid, error: 'vendor said no' })?.error).toBe(
      'internal_error',
    );
    expect(parseLlmOllamaModelsValue({ ...valid, error: 'timeout' })?.error).toBe('timeout');
    expect(parseLlmOllamaModelsValue({ ...valid, error: undefined })?.error).toBeNull();
  });

  it('lastSuccessAt 이 잘못되면 null', () => {
    expect(
      parseLlmOllamaModelsValue({ ...valid, lastSuccessAt: 'nope' })?.lastSuccessAt,
    ).toBeNull();
  });
});
