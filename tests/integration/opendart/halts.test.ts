// OpenDART halt (AC14 020 / AC15 800 / AC16 010·011·012·901 의 클라이언트 핵심)
// - 020: dart_halt{rate_limited, until=다음 KST 초기화 시각+5분}, 이후 모든 용도/엔드포인트 호출은 fetch 0회
// - 800: maintenance halt (기본 10분) 후 재개
// - 010/011/012/901: config_error halt (만료 없음), 키가 메시지에 남지 않음
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearConfigErrorIfKeyChanged,
  clearDartHalt,
  clearExpiredDartHalt,
} from '@/core/opendart/guard';
import { keyFingerprint } from '@/core/opendart/mask';
import { DartApiStatusError, DartHaltedError } from '@/core/opendart/types';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { SYSTEM_STATE_KEYS, systemState } from '@/db/schema/ops';
import {
  FAKE_DART_KEY,
  createDartHarness,
  currentHalt,
  ledgerRows,
  listJson,
  sampleItem,
  statusJson,
  zipResponse,
} from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const params = {
  corpCode: '00126380',
  bgnDe: '20260223',
  endDe: '20260302',
  pageNo: 1,
  pageCount: 100,
};
const DAY = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
});
afterEach(() => clearRegisteredSecrets());
afterAll(async () => close());

describe('020 요청 제한 초과 (AC14)', () => {
  it('rate_limited halt 를 기록하고(재개 = 다음 KST 00:05) 호출은 재시도 없이 실패한다', async () => {
    // 2026-03-02T00:00Z = 09:00 KST
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: statusJson('020', '요청 제한을 초과하였습니다.') }],
    });
    const err = await h.client.listFilings(params, { purpose: 'poll' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartApiStatusError);
    expect(err).toMatchObject({ dartStatus: '020', retryable: false });
    expect(h.fetch.calls).toHaveLength(1);
    expect(h.sleep.calls).toEqual([]);

    const halt = await currentHalt(db);
    expect(halt).toMatchObject({
      reason: 'rate_limited',
      dartStatus: '020',
      until: '2026-03-02T15:05:00.000Z',
      keyFingerprint: keyFingerprint(FAKE_DART_KEY),
    });
    expect(await ledgerRows(db)).toHaveLength(1);
  });

  it('halt 동안 어떤 엔드포인트/용도로도 fetch 호출이 0회이고 원장도 늘지 않는다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        { match: '/list.json', respond: [statusJson('020')] },
        { match: '/document.xml', respond: zipResponse() },
        { match: '/corpCode.xml', respond: zipResponse() },
      ],
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    expect(h.fetch.calls).toHaveLength(1);
    const ledgerBefore = (await ledgerRows(db)).length;

    h.clock.advance(60 * 60 * 1000); // 1시간 후, 아직 halt 중
    const attempts: Array<Promise<unknown>> = [
      h.client.listFilings(params, { purpose: 'poll' }),
      h.client.listFilings(params, { purpose: 'backfill' }),
      h.client.downloadDocument('20260302000001', { purpose: 'document' }),
      h.client.downloadCorpCode(),
      h.client.request('company.json', { corp_code: '00126380' }, { purpose: 'spike' }),
    ];
    const results = await Promise.allSettled(attempts);
    for (const r of results) {
      expect(r.status).toBe('rejected');
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(DartHaltedError);
      expect((r as PromiseRejectedResult).reason).toMatchObject({ reason: 'rate_limited' });
    }
    expect(h.fetch.calls).toHaveLength(1); // 추가 호출 0회
    expect(await ledgerRows(db)).toHaveLength(ledgerBefore);
    expect(h.sleep.calls).toEqual([]); // halt 오류는 재시도하지 않는다
  });

  it('초기화 시각(+5분) 직전까지 막고, 도달하면 다시 호출한다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: [statusJson('020'), listJson([sampleItem()])] }],
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    const until = new Date('2026-03-02T15:05:00.000Z');

    h.clock.set(new Date(until.getTime() - 1));
    await expect(h.client.listFilings(params, { purpose: 'poll' })).rejects.toBeInstanceOf(
      DartHaltedError,
    );
    expect(h.fetch.calls).toHaveLength(1);

    h.clock.set(until);
    const res = await h.client.listFilings(params, { purpose: 'poll' });
    expect(res.list).toHaveLength(1);
    expect(h.fetch.calls).toHaveLength(2);
  });

  it('DART_QUOTA_RESET_HOUR_KST 를 반영한다 (리셋 18시 → 같은 날 18:05 KST)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: statusJson('020') }],
      overrides: { quotaResetHourKst: 18 },
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    expect((await currentHalt(db))?.until).toBe('2026-03-02T09:05:00.000Z');
  });

  it('020 응답은 backfill/document 용도에서도 halt 를 건다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/document.xml', respond: statusJson('020') }],
    });
    await h.client.downloadDocument('20260302000001', { purpose: 'document' }).catch(() => {});
    expect((await currentHalt(db))?.reason).toBe('rate_limited');
    await expect(h.client.listFilings(params, { purpose: 'poll' })).rejects.toBeInstanceOf(
      DartHaltedError,
    );
  });

  it('halt 로 거부된 호출은 DartHaltedError.until 로 재개 시각을 알려준다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: statusJson('020') }],
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    const err = (await h.client
      .listFilings(params, { purpose: 'poll' })
      .catch((e: unknown) => e)) as DartHaltedError;
    expect(err.until?.toISOString()).toBe('2026-03-02T15:05:00.000Z');
  });
});

describe('800 점검 중 (AC15)', () => {
  it('maintenance halt(기본 10분)를 걸고, 기간이 지나면 재개한다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: [statusJson('800', '시스템 점검중입니다.'), listJson([sampleItem()])],
        },
      ],
    });
    await expect(h.client.listFilings(params, { purpose: 'poll' })).rejects.toMatchObject({
      dartStatus: '800',
      retryable: false,
    });
    expect(await currentHalt(db)).toMatchObject({
      reason: 'maintenance',
      dartStatus: '800',
      until: '2026-03-02T00:10:00.000Z',
    });

    h.clock.advance(9 * 60 * 1000);
    await expect(h.client.listFilings(params, { purpose: 'poll' })).rejects.toBeInstanceOf(
      DartHaltedError,
    );
    expect(h.fetch.calls).toHaveLength(1);

    h.clock.advance(60 * 1000);
    await expect(h.client.listFilings(params, { purpose: 'poll' })).resolves.toMatchObject({
      status: '000',
    });
    expect(h.fetch.calls).toHaveLength(2);
  });

  it('점검 halt 기간은 옵션으로 조정할 수 있다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: statusJson('800') }],
      overrides: { maintenanceHaltMs: 60_000 },
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    expect((await currentHalt(db))?.until).toBe('2026-03-02T00:01:00.000Z');
  });

  it('만료된 halt 는 clearExpiredDartHalt 가 정리하고 유효한 halt 는 남긴다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: statusJson('800') }],
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    expect(await clearExpiredDartHalt(db, h.clock.now())).toBe(false);
    expect(await currentHalt(db)).not.toBeNull();
    h.clock.advance(11 * 60 * 1000);
    expect(await clearExpiredDartHalt(db, h.clock.now())).toBe(true);
    expect(await currentHalt(db)).toBeNull();
  });
});

describe('010/011/012/901 인증키 오류 (AC16)', () => {
  it.each(['010', '011', '012', '901'])(
    'status %s → config_error halt (만료 없음), 이후 호출 0회',
    async (code) => {
      const h = createDartHarness({
        db,
        routes: [{ match: '/list.json', respond: statusJson(code, '인증키 오류') }],
      });
      await expect(h.client.listFilings(params, { purpose: 'poll' })).rejects.toMatchObject({
        dartStatus: code,
        retryable: false,
      });
      expect(await currentHalt(db)).toMatchObject({
        reason: 'config_error',
        dartStatus: code,
        until: null,
        keyFingerprint: keyFingerprint(FAKE_DART_KEY),
      });
      expect(h.sleep.calls).toEqual([]);

      // 1년이 지나도 풀리지 않는다 (관리자 해제 또는 키 교체 전까지)
      h.clock.advance(365 * DAY);
      await expect(h.client.listFilings(params, { purpose: 'poll' })).rejects.toBeInstanceOf(
        DartHaltedError,
      );
      await expect(h.client.downloadCorpCode()).rejects.toMatchObject({
        reason: 'config_error',
        until: null,
      });
      expect(h.fetch.calls).toHaveLength(1);
      expect(await clearExpiredDartHalt(db, h.clock.now())).toBe(false);
      expect(await currentHalt(db)).not.toBeNull();
    },
  );

  it('OpenDART 메시지에 키가 들어 있어도 저장된 halt·로그·오류에는 키가 없다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: statusJson(
            '010',
            `등록되지 않은 인증키입니다 crtfc_key=${FAKE_DART_KEY} (${FAKE_DART_KEY})`,
          ),
        },
      ],
    });
    const err = await h.client.listFilings(params, { purpose: 'poll' }).catch((e: unknown) => e);
    expect(
      JSON.stringify([err, (err as Error).message, (err as DartApiStatusError).dartMessage]),
    ).not.toContain(FAKE_DART_KEY);
    const rows = await db.select().from(systemState);
    expect(JSON.stringify(rows)).not.toContain(FAKE_DART_KEY);
    expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
    expect(JSON.stringify(await ledgerRows(db))).not.toContain(FAKE_DART_KEY);
  });

  it('OpenDART 메시지가 없으면 관리자용 설정 오류 문구를 저장한다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: statusJson('901', '') }],
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    expect((await currentHalt(db))?.dartMessage).toBe(
      'OpenDART 인증키 설정 오류 — 관리자 확인 필요',
    );
  });

  it('키가 교체되면(지문이 다르면) config_error 만 자동 해제된다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: statusJson('010') }],
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    expect(await clearConfigErrorIfKeyChanged(db, keyFingerprint(FAKE_DART_KEY))).toBe(false);
    expect(await currentHalt(db)).not.toBeNull();
    expect(
      await clearConfigErrorIfKeyChanged(
        db,
        keyFingerprint('another-example-key-00000000000000000000'),
      ),
    ).toBe(true);
    expect(await currentHalt(db)).toBeNull();
  });

  it('config_error 가 아닌 halt 는 키 교체로 해제되지 않는다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: statusJson('020') }],
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    expect(await clearConfigErrorIfKeyChanged(db, 'deadbeef')).toBe(false);
    expect((await currentHalt(db))?.reason).toBe('rate_limited');
  });

  it('clearDartHalt(reason) 은 사유가 일치할 때만 지운다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: statusJson('010') }],
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    expect(await clearDartHalt(db, 'rate_limited')).toBe(false);
    expect(await clearDartHalt(db, 'config_error')).toBe(true);
    expect(await currentHalt(db)).toBeNull();
    await expect(h.client.listFilings(params, { purpose: 'poll' })).rejects.toMatchObject({
      dartStatus: '010',
    });
  });
});

describe('halt 저장 형식', () => {
  it('system_state 의 dart_halt 한 행에 덮어쓴다 (최신 halt 가 유효)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: [statusJson('800'), statusJson('010')] }],
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    h.clock.advance(11 * 60 * 1000);
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    const rows = await db.select().from(systemState);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.key).toBe(SYSTEM_STATE_KEYS.dartHalt);
    expect((await currentHalt(db))?.reason).toBe('config_error');
  });
});
