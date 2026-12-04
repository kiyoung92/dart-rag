// M4-17: system_state['slack_notify'] 의 방어적 해석 (워커가 보고한 Slack 사용 여부)
import { describe, expect, it } from 'vitest';
import { SYSTEM_STATE_KEYS, parseSlackNotifyStateValue } from '@/db/schema/ops';

const valid = { enabled: true, maxRetries: 3, reportedAt: '2026-12-04T01:00:00.000Z' };

describe('parseSlackNotifyStateValue', () => {
  it('키 이름은 slack_notify', () => {
    expect(SYSTEM_STATE_KEYS.slackNotify).toBe('slack_notify');
  });

  it('정상 값을 해석한다 (enabled true/false, maxRetries 0..10)', () => {
    expect(parseSlackNotifyStateValue(valid)).toEqual(valid);
    expect(parseSlackNotifyStateValue({ ...valid, enabled: false, maxRetries: 0 })).toEqual({
      ...valid,
      enabled: false,
      maxRetries: 0,
    });
    expect(parseSlackNotifyStateValue({ ...valid, maxRetries: 10 })?.maxRetries).toBe(10);
  });

  it('reportedAt 은 ISO 로 정규화된다', () => {
    expect(
      parseSlackNotifyStateValue({ ...valid, reportedAt: '2026-12-04T10:00:00+09:00' })?.reportedAt,
    ).toBe('2026-12-04T01:00:00.000Z');
  });

  it.each([null, undefined, 'x', 1, true, []])('객체가 아니면 null: %j', (v) => {
    expect(parseSlackNotifyStateValue(v)).toBeNull();
  });

  it.each([
    ['enabled 없음', { ...valid, enabled: undefined }],
    ['enabled 문자열', { ...valid, enabled: 'true' }],
    ['enabled 숫자', { ...valid, enabled: 1 }],
    ['maxRetries 없음', { ...valid, maxRetries: undefined }],
    ['maxRetries 음수', { ...valid, maxRetries: -1 }],
    ['maxRetries 11', { ...valid, maxRetries: 11 }],
    ['maxRetries 소수', { ...valid, maxRetries: 1.5 }],
    ['maxRetries 문자열', { ...valid, maxRetries: '3' }],
    ['reportedAt 없음', { ...valid, reportedAt: undefined }],
    ['reportedAt 형식 오류', { ...valid, reportedAt: 'yesterday' }],
    ['reportedAt 숫자', { ...valid, reportedAt: 1764853200000 }],
  ])('형식이 틀리면 null: %s', (_name, v) => {
    expect(parseSlackNotifyStateValue(v)).toBeNull();
  });

  it('알 수 없는 추가 키(예: webhookUrl)는 결과에 담지 않는다', () => {
    const parsed = parseSlackNotifyStateValue({
      ...valid,
      webhookUrl: 'https://hooks.slack.com/services/T000/B000/xxxx',
    });
    expect(parsed).toEqual(valid);
    expect(JSON.stringify(parsed)).not.toContain('hooks.slack.com');
  });
});
