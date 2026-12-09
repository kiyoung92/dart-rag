// D3: api_call_ledger 의 purpose 는 DB CHECK 없이 코드(isDartCallPurpose)에서 검증한다 (이후 Phase 가 용도를 추가).
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { recordDartCall } from '@/core/opendart/ledger';
import {
  DART_CALL_PURPOSES,
  apiCallLedger,
  isDartCallPurpose,
  type DartCallPurpose,
} from '@/db/schema/ops';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const base = {
  calledAt: new Date('2026-03-02T00:00:00.000Z'),
  endpoint: 'list.json' as const,
  httpStatus: 200,
  dartStatus: '000',
  durationMs: 12,
  errorClass: null,
};

beforeEach(async () => truncateAll(db));
afterAll(async () => close());

describe('recordDartCall 용도 검증', () => {
  it.each(DART_CALL_PURPOSES)('알려진 용도 %s 는 기록된다', async (purpose) => {
    await recordDartCall(db, { ...base, purpose });
    const rows = await db.select().from(apiCallLedger);
    expect(rows.map((r) => r.purpose)).toEqual([purpose]);
  });

  it.each(['', 'POLL', 'poll ', 'financials', 'drop table'])(
    '알 수 없는 용도 %j 는 TypeError 이고 행을 남기지 않는다',
    async (purpose) => {
      await expect(
        recordDartCall(db, { ...base, purpose: purpose as DartCallPurpose }),
      ).rejects.toBeInstanceOf(TypeError);
      expect(await db.select().from(apiCallLedger)).toHaveLength(0);
    },
  );

  it('오류 메시지는 한국어이고 용도 이름만 담는다', async () => {
    const err = (await recordDartCall(db, { ...base, purpose: 'bogus' as DartCallPurpose }).catch(
      (e: unknown) => e,
    )) as Error;
    expect(err.message).toContain('bogus');
    expect(err.message).toMatch(/[가-힣]/);
  });

  it('isDartCallPurpose 타입 가드', () => {
    for (const p of DART_CALL_PURPOSES) expect(isDartCallPurpose(p)).toBe(true);
    for (const v of ['x', '', null, undefined, 1, {}]) expect(isDartCallPurpose(v)).toBe(false);
  });

  it('DB 에는 purpose CHECK 가 없다 (이후 Phase 가 새 용도를 추가해도 마이그레이션이 필요 없다)', async () => {
    const checks = (
      await db.execute(
        sql`SELECT conname FROM pg_constraint WHERE conrelid = 'api_call_ledger'::regclass AND contype = 'c'`,
      )
    ).rows.map((r) => (r as { conname: string }).conname);
    expect(checks).not.toContain('api_call_ledger_purpose_chk');
    await db.execute(
      sql`INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, duration_ms) VALUES (now(), '2026-03-02', 'x', 'future_purpose', 1)`,
    );
    expect(await db.select().from(apiCallLedger)).toHaveLength(1);
  });
});
