// 배너 계산 (순수 함수): 마스터 없음 / 워크스페이스 미구성 / 설정 오류 halt (M1),
// poll_stale(M6, ADR-048)과 공개 범위 필터(BANNER_AUDIENCE, ADR-047)
import { describe, expect, it } from 'vitest';
import type { DartHaltValue } from '@/db/schema/ops';
import {
  BANNER_AUDIENCE,
  POLL_STALE_MESSAGE,
  POLL_STALE_NO_SUCCESS_DETAIL,
  type BannerId,
} from '@/server/contracts';
import { pollStaleThresholdMs, type PollScheduleConfig } from '@/core/shared/poll-schedule';
import { computeBanners, HALT_MESSAGES, type BannerInput } from '@/server/queries/status';

const ADMIN = { includeAdminDetails: true };
const NOW = new Date('2026-03-02T05:00:00.000Z'); // KST 월요일 14:00 (피크)

const base: BannerInput = {
  halt: null,
  masterRowCount: 10,
  isConfigured: true,
  softCapReached: false,
  lastPollSuccessAt: null,
  now: NOW,
  hasPollTarget: false,
  pollReference: null,
  pollReferenceIsSuccess: false,
  pollThresholdMs: null,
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
    const ids = computeBanners({ ...base, masterRowCount: 0, isConfigured: false }, ADMIN).map(
      (b) => b.id,
    );
    expect(ids).toEqual(['master_missing', 'workspace_unconfigured']);
  });

  it('WL14: workspace_unconfigured 문구는 관심 회사 기준이고 예전 역할 용어를 쓰지 않는다', () => {
    const b = computeBanners({ ...base, isConfigured: false }, ADMIN).find(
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

describe('공개 범위 (BANNER_AUDIENCE, M6-8)', () => {
  it('모든 배너 id 가 공개 범위를 가진다 (선언 누락 방지)', () => {
    const ids: BannerId[] = [
      'dart_config_error',
      'dart_rate_limited',
      'dart_maintenance',
      'master_missing',
      'workspace_unconfigured',
      'soft_cap_reached',
      'poll_stale',
      'slack_disabled',
    ];
    for (const id of ids) expect(['all', 'admin']).toContain(BANNER_AUDIENCE[id]);
  });

  it('방문자(기본값)는 설정 안내 배너(master_missing, workspace_unconfigured)를 받지 않는다', () => {
    const input = { ...base, masterRowCount: 0, isConfigured: false };
    expect(computeBanners(input)).toEqual([]);
    expect(computeBanners(input, { includeAdminDetails: false })).toEqual([]);
    expect(computeBanners(input, ADMIN).map((b) => b.id)).toEqual([
      'master_missing',
      'workspace_unconfigured',
    ]);
  });

  it('방문자도 중단(halt)·소프트 상한 배너는 받는다', () => {
    for (const reason of ['config_error', 'rate_limited', 'maintenance'] as const) {
      const [b] = computeBanners({ ...base, halt: halt(reason) });
      expect(b?.id).toBe(
        {
          config_error: 'dart_config_error',
          rate_limited: 'dart_rate_limited',
          maintenance: 'dart_maintenance',
        }[reason],
      );
    }
    expect(computeBanners({ ...base, softCapReached: true }).map((b) => b.id)).toEqual([
      'soft_cap_reached',
    ]);
  });

  it('관리자 배너 순서: 중단 → poll_stale → 설정 안내 → 소프트 상한', () => {
    const stale = staleInput({ lastSuccessMinAgo: 500 });
    const ids = computeBanners(
      { ...stale, masterRowCount: 0, isConfigured: false, softCapReached: true },
      ADMIN,
    ).map((b) => b.id);
    expect(ids).toEqual([
      'poll_stale',
      'master_missing',
      'workspace_unconfigured',
      'soft_cap_reached',
    ]);
  });

  it('AC14: rate_limited 배너는 재개 예정과 마지막 성공 시각(KST)을 담는다 (문구 불변)', () => {
    const [b] = computeBanners({
      ...base,
      halt: halt('rate_limited', { until: '2026-03-02T15:05:00.000Z', dartStatus: '020' }),
      lastPollSuccessAt: new Date('2026-03-02T03:00:00.000Z'),
    });
    expect(b!.message).toBe('OpenDART 일일 호출 한도 초과 — 한도 초기화 후 자동으로 재개합니다.');
    expect(b!.detail).toContain('재개 예정');
    expect(b!.detail).toContain('마지막 성공');
    expect(b!.detail).toContain('(KST)');
  });

  it('AC15: maintenance 문구, AC18: soft cap 문구 불변', () => {
    expect(
      computeBanners({ ...base, halt: halt('maintenance', { dartStatus: '800' }) })[0]!.message,
    ).toBe('DART 점검 중 — 점검이 끝나면 자동으로 다시 수집합니다.');
    expect(computeBanners({ ...base, softCapReached: true })[0]!.message).toBe(
      '오늘 OpenDART 호출이 소프트 상한에 도달해 백필·원문 수집을 보류했습니다.',
    );
  });
});

// poll_stale 입력 생성 — 피크(10분 간격) 시각 NOW 기준, 임계값은 실제 순수 함수로 계산
const cfg: PollScheduleConfig = {
  peakDays: [1, 2, 3, 4, 5],
  peakStartMin: 7 * 60,
  peakEndMin: 20 * 60,
  peakIntervalMin: 10,
  offpeakIntervalMin: 60,
};
function staleInput(opts: {
  now?: Date;
  lastSuccessMinAgo?: number | null;
  backfillDoneMinAgo?: number | null;
  hasTarget?: boolean;
}): BannerInput {
  const now = opts.now ?? NOW;
  const success =
    opts.lastSuccessMinAgo != null
      ? new Date(now.getTime() - opts.lastSuccessMinAgo * 60_000)
      : null;
  const backfill =
    opts.backfillDoneMinAgo != null
      ? new Date(now.getTime() - opts.backfillDoneMinAgo * 60_000)
      : null;
  const reference = success ?? backfill;
  return {
    ...base,
    now,
    hasPollTarget: opts.hasTarget ?? true,
    pollReference: reference,
    pollReferenceIsSuccess: success !== null,
    pollThresholdMs: reference ? pollStaleThresholdMs(now, reference, cfg) : null,
  };
}

describe('poll_stale (M6-7, ADR-048)', () => {
  it('임계값(피크 10분 간격 → 30분) 이내이면 배너가 없다', () => {
    expect(computeBanners(staleInput({ lastSuccessMinAgo: 5 }))).toEqual([]);
    expect(computeBanners(staleInput({ lastSuccessMinAgo: 30 }))).toEqual([]); // 경계: 초과여야 한다
  });

  it('임계값을 넘으면 warning 배너 + 마지막 성공 KST 상세 + /status 링크', () => {
    const [b] = computeBanners(staleInput({ lastSuccessMinAgo: 31 }));
    expect(b).toMatchObject({
      id: 'poll_stale',
      level: 'warning',
      message: POLL_STALE_MESSAGE,
      href: '/status',
    });
    // 05:00Z - 31분 = 04:29Z = KST 13:29
    expect(b!.detail).toMatch(/^마지막 성공 .*13:29.* \(KST\)$/);
  });

  it('방문자에게도 보인다 (audience all)', () => {
    expect(computeBanners(staleInput({ lastSuccessMinAgo: 200 })).map((b) => b.id)).toEqual([
      'poll_stale',
    ]);
  });

  it('중단(halt)이 있으면 poll_stale 은 억제된다 (halt 배너가 이유를 설명)', () => {
    const ids = computeBanners({
      ...staleInput({ lastSuccessMinAgo: 500 }),
      halt: halt('maintenance'),
    }).map((b) => b.id);
    expect(ids).toEqual(['dart_maintenance']);
  });

  it('폴링 대상(백필 완료 활성 회사)이 없으면 배너가 없다 (백필 중이거나 회사 없음)', () => {
    expect(computeBanners(staleInput({ lastSuccessMinAgo: 500, hasTarget: false }))).toEqual([]);
  });

  it('성공 기록이 없으면 백필 완료 시각을 기준으로 하고, 상세는 "아직 성공한 수집이 없습니다"', () => {
    expect(computeBanners(staleInput({ lastSuccessMinAgo: null, backfillDoneMinAgo: 10 }))).toEqual(
      [],
    );
    const [b] = computeBanners(staleInput({ lastSuccessMinAgo: null, backfillDoneMinAgo: 90 }));
    expect(b?.id).toBe('poll_stale');
    expect(b!.detail).toBe(POLL_STALE_NO_SUCCESS_DETAIL);
  });

  it('기준 시각이 전혀 없으면 (성공·백필 완료 모두 없음) 배너가 없다', () => {
    expect(
      computeBanners(staleInput({ lastSuccessMinAgo: null, backfillDoneMinAgo: null })),
    ).toEqual([]);
  });

  it('비피크→피크 경계: 06:30 비피크 마지막 성공, 07:01 피크 → 임계 130분, 거짓 경보 없음', () => {
    // KST 월요일 06:00 은 비피크(07:00 시작). 마지막 성공 06:30(60분 간격), 지금 07:01(10분 간격)
    const now = new Date('2026-03-02T07:01:00+09:00');
    const input = staleInput({ now, lastSuccessMinAgo: 31 });
    expect(input.pollThresholdMs).toBe((2 * 60 + 10) * 60_000);
    expect(computeBanners(input)).toEqual([]);
    // 130분을 넘기면 경보
    expect(computeBanners(staleInput({ now, lastSuccessMinAgo: 131 })).map((b) => b.id)).toEqual([
      'poll_stale',
    ]);
  });

  it('비피크(주말) 60분 간격: 임계 130분', () => {
    const now = new Date('2026-03-07T12:00:00+09:00'); // 토
    expect(computeBanners(staleInput({ now, lastSuccessMinAgo: 130 }))).toEqual([]);
    expect(computeBanners(staleInput({ now, lastSuccessMinAgo: 131 })).map((b) => b.id)).toEqual([
      'poll_stale',
    ]);
  });
});
