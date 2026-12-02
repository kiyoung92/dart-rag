// 배너 계산 (순수 함수): 마스터 없음 / 워크스페이스 미구성 / 설정 오류 halt (M1 범위)
import { describe, expect, it } from 'vitest';
import type { DartHaltValue } from '@/db/schema/ops';
import { computeBanners, HALT_MESSAGES } from '@/server/queries/status';

const base = {
  halt: null,
  masterRowCount: 10,
  isConfigured: true,
  softCapReached: false,
  lastPollSuccessAt: null,
};
const halt = (
  reason: DartHaltValue['reason'],
  extra: Partial<DartHaltValue> = {},
): DartHaltValue => ({
  reason,
  until: null,
  dartStatus: '010',
  dartMessage: null,
  keyFingerprint: 'abcd1234',
  setAt: '2026-03-02T00:00:00.000Z',
  ...extra,
});

describe('computeBanners', () => {
  it('정상 상태에서는 배너가 없다', () => {
    expect(computeBanners(base)).toEqual([]);
  });

  it('마스터가 비어 있으면 master_missing, 관심 회사가 없으면 workspace_unconfigured', () => {
    const ids = computeBanners({ ...base, masterRowCount: 0, isConfigured: false }).map(
      (b) => b.id,
    );
    expect(ids).toEqual(['master_missing', 'workspace_unconfigured']);
  });

  it('WL14: workspace_unconfigured 문구는 관심 회사 기준이고 예전 역할 용어를 쓰지 않는다', () => {
    const b = computeBanners({ ...base, isConfigured: false }).find(
      (x) => x.id === 'workspace_unconfigured',
    );
    expect(b?.message).toBe('관심 회사가 아직 없습니다. 설정 화면에서 관심 회사를 추가하세요.');
    expect(b?.message).not.toMatch(/우리 회사|경쟁사|자사/);
  });

  it('config_error halt 는 정해진 한국어 문구의 error 배너이며 키를 포함하지 않는다', () => {
    const [b] = computeBanners({ ...base, halt: halt('config_error') });
    expect(b).toMatchObject({
      id: 'dart_config_error',
      level: 'error',
      message: 'OpenDART 인증키 설정 오류 — 관리자 확인 필요',
    });
    expect(HALT_MESSAGES.config_error).toBe(b!.message);
    expect(JSON.stringify(b)).not.toContain('abcd1234');
  });

  it('rate_limited / maintenance halt 는 warning 배너', () => {
    expect(
      computeBanners({
        ...base,
        halt: halt('rate_limited', { until: '2026-03-02T15:05:00.000Z', dartStatus: '020' }),
      })[0],
    ).toMatchObject({
      id: 'dart_rate_limited',
      level: 'warning',
    });
    expect(
      computeBanners({ ...base, halt: halt('maintenance', { dartStatus: '800' }) })[0],
    ).toMatchObject({
      id: 'dart_maintenance',
      level: 'warning',
    });
  });

  it('소프트 상한 도달 시 soft_cap_reached 배너', () => {
    expect(computeBanners({ ...base, softCapReached: true }).map((b) => b.id)).toEqual([
      'soft_cap_reached',
    ]);
  });
});
