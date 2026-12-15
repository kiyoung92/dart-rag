// P3-M3 (ADR-047, P3-17, P3-16 읽기 부분): getFullStatements 읽기 모델
// 빈 입력·모르는 회사, 연도 창, 방문자 DTO(관리자 필드 없음) vs 관리자 DTO, 대기 중(pending) 플래그, 결산일, 출처 링크 선택(저장 공시 vs DART),
// 행은 ok 스냅숏의 표시 연도만, 형식이 틀린 저장 행 처리, 2^53 정확성, 관심 회사 여부, REPEATABLE READ 읽기 전용 스냅숏
import { PgDialect } from 'drizzle-orm/pg-core';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbOrTx } from '@/db/client';
import { claim } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { buildFullStatementView } from '@/lib/full-statement-view';
import { parseFullStatementQuery } from '@/lib/full-statement-query';
import { fullStatementWindow, getFullStatements } from '@/server/queries/full-statements';
import { createFakeClock } from '../../support/clock';
import { seedCompany, seedFin, seedStoredFiling, seedWatch } from '../../support/compare-seed';
import { createTestDb, truncateAll } from '../../support/db';
import { seedSnapshot, type StoredRowSeed } from '../../support/fin-full';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-15T03:00:00.000Z');
const dialect = new PgDialect();
const AT = new Date('2026-12-14T03:30:00.000Z');

beforeEach(async () => {
  clock.set('2026-12-15T03:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const q = (a: string | null, b: string | null = null, over: Record<string, unknown> = {}) => ({
  a,
  b,
  year: null as number | null,
  basis: 'auto' as const,
  ...over,
});

const BS: StoredRowSeed[] = [
  { sj: 'BS', id: 'ifrs-full_Assets', nm: '자산총계', amt: '5000000000' },
  { sj: 'BS', id: '-표준계정코드 미사용-', nm: '기타', amt: '7' },
];

describe('빈 상태와 입력', () => {
  it('a/b 가 모두 없으면 창만 돌려주고 읽지 않는다', async () => {
    const d = await getFullStatements(q(null));
    expect(d).toEqual({
      years: [2025, 2024, 2023, 2022, 2021],
      year: 2025,
      adminDetails: false,
      companies: [],
      snapshots: [],
      statements: [],
    });
  });

  it('형식이 틀린 코드는 읽지 않는다 (8자리 숫자만)', async () => {
    await seedCompany(db, 1);
    const d = await getFullStatements(q('abc', '0000001'));
    expect(d.companies).toEqual([]);
  });

  it('corp 에 없는 회사는 companies 에서 빠진다 (뷰 모델이 unknown_company 로 안내한다)', async () => {
    const a = await seedCompany(db, 1);
    const d = await getFullStatements(q(a, '99999999'));
    expect(d.companies.map((c) => c.corpCode)).toEqual([a]);
  });

  it('같은 코드를 두 번 넘겨도 한 번만 읽는다', async () => {
    const a = await seedCompany(db, 1);
    const d = await getFullStatements(q(a, a));
    expect(d.companies).toHaveLength(1);
  });

  it('스냅숏이 없는 회사도 companies 에 있고 스냅숏·행은 비어 있다', async () => {
    const a = await seedCompany(db, 1, { corpName: '가나다' });
    const d = await getFullStatements(q(a));
    expect(d.companies).toEqual([
      { corpCode: a, corpName: '가나다', stockCode: '100001', isWatched: false, pending: false },
    ]);
    expect(d.snapshots).toEqual([]);
    expect(d.statements).toEqual([]);
    expect(d.year).toBe(2025);
  });

  it('표시 창은 KST 기준 최신 사업연도부터 5개이다 (연말 경계)', () => {
    expect(fullStatementWindow(new Date('2026-12-31T14:59:00.000Z'))).toEqual([
      2025, 2024, 2023, 2022, 2021,
    ]);
    expect(fullStatementWindow(new Date('2026-12-31T15:00:00.000Z'))).toEqual([
      2026, 2025, 2024, 2023, 2022,
    ]);
  });

  it('창 밖 연도의 스냅숏은 읽지 않는다', async () => {
    const a = await seedCompany(db, 1);
    await seedSnapshot(db, { corp: a, year: 2019, rows: BS });
    await seedSnapshot(db, { corp: a, year: 2025, rows: BS });
    const d = await getFullStatements(q(a));
    expect(d.snapshots.map((s) => s.bsnsYear)).toEqual([2025]);
  });
});

describe('DTO 형태 (스냅숏 메타데이터 / 행)', () => {
  it('스냅숏: 상태·접수번호·통화·조회 시각(ISO)·행 수·결산일을 담고 행(rows)은 메타데이터에 없다', async () => {
    const a = await seedCompany(db, 1);
    await seedFin(db, { corp: a, year: 2025, periodEnd: '2025-12-31', values: { revenue: 1n } });
    await seedSnapshot(db, { corp: a, year: 2025, rows: BS, fetchedAt: AT });
    const d = await getFullStatements(q(a));
    expect(d.snapshots).toHaveLength(1);
    expect(d.snapshots[0]).toEqual({
      corpCode: a,
      bsnsYear: 2025,
      fsDiv: 'CFS',
      status: 'ok',
      rceptNo: expect.stringMatching(/^[0-9]{14}$/),
      currency: 'KRW',
      fetchedAt: AT.toISOString(),
      rowCount: 2,
      // P3-M4 H7: 저장하지 않은 금액·행 수 (공개 열)
      rejectedCount: 0,
      periodEnd: '2025-12-31',
      sourceHref: expect.any(String),
      sourceKind: 'dart',
      errorClass: null,
      dartStatus: null,
      consecutiveFailures: null,
    });
    expect(Object.keys(d.snapshots[0]!)).not.toContain('rows');
    expect(d.statements).toHaveLength(1);
    expect(d.statements[0]).toMatchObject({
      corpCode: a,
      bsnsYear: 2025,
      fsDiv: 'CFS',
      invalidRows: 0,
    });
    expect(d.statements[0]!.rows.map((r) => r.id)).toEqual([
      'ifrs-full_Assets',
      '-표준계정코드 미사용-',
    ]);
  });

  it('금액은 정확 정수 문자열 그대로 읽는다 (2^53+1, int64 경계, 음수)', async () => {
    const a = await seedCompany(db, 1);
    await seedSnapshot(db, {
      corp: a,
      year: 2025,
      rows: [
        { sj: 'BS', id: 'ifrs-full_Assets', nm: '자산', amt: '9007199254740993' },
        { sj: 'BS', id: 'ifrs-full_Liabilities', nm: '부채', amt: '-9223372036854775808' },
        { sj: 'BS', id: 'ifrs-full_Equity', nm: '자본', amt: '9223372036854775807' },
        { sj: 'BS', id: 'dart_X', nm: '없음', amt: null },
      ],
    });
    const d = await getFullStatements(q(a));
    expect(d.statements[0]!.rows.map((r) => r.amt)).toEqual([
      '9007199254740993',
      '-9223372036854775808',
      '9223372036854775807',
      null,
    ]);
    // 뷰 모델까지 이어서 정확히 표시된다
    const { query, problems } = parseFullStatementQuery(new URLSearchParams(`a=${a}&unit=won`));
    const view = buildFullStatementView(d, query, problems);
    expect(view.bodies[0]!.rows[0]!.cells[0]).toMatchObject({ text: '9,007,199,254,740,993' });
  });

  it('ok 가 아닌 스냅숏(no_data/failed)은 메타데이터만 있고 행을 읽지 않는다', async () => {
    const a = await seedCompany(db, 1);
    await seedSnapshot(db, { corp: a, year: 2025, fs: 'CFS', status: 'no_data' });
    await seedSnapshot(db, {
      corp: a,
      year: 2025,
      fs: 'OFS',
      status: 'failed',
      consecutiveFailures: 1,
      lastErrorClass: 'invalid_response',
    });
    const d = await getFullStatements(q(a));
    expect(d.snapshots.map((s) => [s.fsDiv, s.status, s.rceptNo, s.sourceHref])).toEqual([
      ['CFS', 'no_data', null, null],
      ['OFS', 'failed', null, null],
    ]);
    expect(d.statements).toEqual([]);
  });

  it('행은 표시 연도의 ok 스냅숏(회사 × 기준)만 읽는다 (다른 연도·다른 상태는 읽지 않는다)', async () => {
    const a = await seedCompany(db, 1);
    const b = await seedCompany(db, 2);
    await seedSnapshot(db, { corp: a, year: 2025, fs: 'CFS', rows: BS });
    await seedSnapshot(db, { corp: a, year: 2025, fs: 'OFS', rows: BS });
    await seedSnapshot(db, { corp: a, year: 2024, fs: 'CFS', rows: BS });
    await seedSnapshot(db, { corp: b, year: 2025, fs: 'CFS', status: 'no_data' });
    const d = await getFullStatements(q(a, b));
    expect(d.year).toBe(2025);
    expect(d.statements.map((s) => [s.corpCode, s.bsnsYear, s.fsDiv]).sort()).toEqual([
      [a, 2025, 'CFS'],
      [a, 2025, 'OFS'],
    ]);
    const d2 = await getFullStatements(q(a, b, { year: 2024 }));
    expect(d2.year).toBe(2024);
    expect(d2.statements.map((s) => [s.corpCode, s.bsnsYear, s.fsDiv])).toEqual([[a, 2024, 'CFS']]);
  });

  it('기본 연도: ok 스냅숏이 있는 가장 최근 연도, 요청 연도가 창 밖이면 기본으로 돌아간다', async () => {
    const a = await seedCompany(db, 1);
    await seedSnapshot(db, { corp: a, year: 2023, rows: BS });
    expect((await getFullStatements(q(a))).year).toBe(2023);
    expect((await getFullStatements(q(a, null, { year: 2010 }))).year).toBe(2023);
    expect((await getFullStatements(q(a, null, { year: 2022 }))).year).toBe(2022);
    // 엄격한 별도(ofs) 기준으로는 2023 에 별도가 없어 창의 최신 연도가 된다
    expect((await getFullStatements(q(a, null, { basis: 'ofs' }))).year).toBe(2025);
  });

  it('저장 행 중 형식이 틀린 원소는 버리고 개수만 센다 (읽기 쪽 방어)', async () => {
    const a = await seedCompany(db, 1);
    await seedSnapshot(db, { corp: a, year: 2025, rows: BS });
    await db.execute(sql`
      UPDATE fin_full_statement SET rows = rows || ${JSON.stringify([
        { sj: 'XX', id: 'x', nm: 'n', detail: '-', ord: 1, amt: '1' },
        { sj: 'BS', id: 'ifrs-full_Assets', nm: 'n', detail: '-', ord: 1, amt: 123 }, // JSON 숫자 금지
        { sj: 'BS', id: 'ifrs-full_Assets', nm: 'n', detail: '-', ord: 1, amt: '1.5' },
        'string',
        null,
      ])}::jsonb`);
    const d = await getFullStatements(q(a));
    expect(d.statements[0]!.rows).toHaveLength(2);
    expect(d.statements[0]!.invalidRows).toBe(5);
    const { query, problems } = parseFullStatementQuery(new URLSearchParams(`a=${a}`));
    const view = buildFullStatementView(d, query, problems);
    expect(view.notices.map((n) => n.code)).toContain('invalid_rows');
  });

  it('rows 가 배열이 아니면 (직접 손댄 데이터) 빈 행으로 읽고 던지지 않는다', async () => {
    const a = await seedCompany(db, 1);
    await seedSnapshot(db, { corp: a, year: 2025, rows: BS });
    await db.execute(
      sql`ALTER TABLE fin_full_statement DROP CONSTRAINT fin_full_statement_rows_chk`,
    );
    try {
      await db.execute(sql`UPDATE fin_full_statement SET rows = '{"a":1}'::jsonb`);
      const d = await getFullStatements(q(a));
      expect(d.statements[0]!.rows).toEqual([]);
    } finally {
      await db.execute(sql`DELETE FROM fin_full_statement`);
      await db.execute(
        sql`ALTER TABLE fin_full_statement ADD CONSTRAINT fin_full_statement_rows_chk CHECK (jsonb_typeof(rows) = 'array')`,
      );
    }
  });
});

describe('H7 (P3-M4): rejectedCount 는 방문자에게도 보이는 공개 열이다', () => {
  it('저장하지 않은 금액·행 수가 방문자·관리자 DTO 모두에 같은 값으로 들어온다', async () => {
    const a = await seedCompany(db, 1);
    await seedFin(db, { corp: a, year: 2025, currency: 'USD', values: { revenue: 1n } });
    await seedSnapshot(db, { corp: a, year: 2025, currency: 'USD', rows: BS, rejectedCount: 3 });
    await seedSnapshot(db, { corp: a, year: 2025, fs: 'OFS', rows: BS });
    const visitor = await getFullStatements(q(a));
    expect(visitor.adminDetails).toBe(false);
    const cfs = visitor.snapshots.find((s) => s.fsDiv === 'CFS')!;
    const ofs = visitor.snapshots.find((s) => s.fsDiv === 'OFS')!;
    expect(cfs.rejectedCount).toBe(3);
    expect(typeof cfs.rejectedCount).toBe('number');
    expect(ofs.rejectedCount).toBe(0);
    const admin = await getFullStatements(q(a), { includeAdminDetails: true });
    expect(admin.snapshots.find((s) => s.fsDiv === 'CFS')!.rejectedCount).toBe(3);
  });

  it('뷰 모델: 원화가 아닌 표시 열의 rejectedCount > 0 이면 fraction_rejected 안내가 나온다', async () => {
    const a = await seedCompany(db, 1);
    await seedFin(db, { corp: a, year: 2025, currency: 'USD', values: { revenue: 1n } });
    await seedSnapshot(db, { corp: a, year: 2025, currency: 'USD', rows: BS, rejectedCount: 2 });
    const p = parseFullStatementQuery(new URLSearchParams(`a=${a}`));
    const view = buildFullStatementView(await getFullStatements(p.query), p.query, p.problems);
    const n = view.notices.find((x) => x.code === 'fraction_rejected');
    expect(n?.level).toBe('info');
    expect(n?.message).toContain('저장하지 않은 금액·행이 있습니다(예: 소수 단위 주당이익)');
    expect(n?.message).toContain('(USD)');
  });

  it('원화 열은 rejectedCount 가 있어도 안내하지 않는다', async () => {
    const a = await seedCompany(db, 1);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 1n } });
    await seedSnapshot(db, { corp: a, year: 2025, rows: BS, rejectedCount: 5 });
    const p = parseFullStatementQuery(new URLSearchParams(`a=${a}`));
    const view = buildFullStatementView(await getFullStatements(p.query), p.query, p.problems);
    expect(view.notices.map((x) => x.code)).not.toContain('fraction_rejected');
  });
});

describe('ADR-047: 방문자 DTO 에는 관리자 필드가 없다', () => {
  async function seedFailing() {
    const a = await seedCompany(db, 1);
    await seedSnapshot(db, {
      corp: a,
      year: 2025,
      fs: 'CFS',
      status: 'failed',
      consecutiveFailures: 3,
      lastErrorClass: 'invalid_response',
      lastDartStatus: '021',
    });
    await seedSnapshot(db, { corp: a, year: 2025, fs: 'OFS', rows: BS });
    return a;
  }

  it('기본(방문자) 읽기: errorClass·dartStatus·consecutiveFailures 가 모두 null 이고 DTO 어디에도 오류 문자열이 없다', async () => {
    const a = await seedFailing();
    const d = await getFullStatements(q(a));
    expect(d.adminDetails).toBe(false);
    for (const s of d.snapshots) {
      expect(s.errorClass).toBeNull();
      expect(s.dartStatus).toBeNull();
      expect(s.consecutiveFailures).toBeNull();
    }
    const json = JSON.stringify(d);
    expect(json).not.toContain('invalid_response');
    expect(json).not.toContain('dart_021');
    // includeAdminDetails 를 명시적으로 false 로 넘겨도 같다
    expect(await getFullStatements(q(a), { includeAdminDetails: false })).toEqual(d);
    const view = buildFullStatementView(
      d,
      ...(Object.values(parseFullStatementQuery(new URLSearchParams(`a=${a}`))) as [never, never]),
    );
    expect(JSON.stringify(view)).not.toContain('invalid_response');
    expect(view.columns.every((c) => c.adminErrorLabel === null)).toBe(true);
  });

  it('관리자 읽기(includeAdminDetails): 같은 스냅숏에서 오류 분류·상태 코드·연속 실패 수를 읽는다', async () => {
    const a = await seedFailing();
    const d = await getFullStatements(q(a), { includeAdminDetails: true });
    expect(d.adminDetails).toBe(true);
    const failed = d.snapshots.find((s) => s.fsDiv === 'CFS')!;
    expect(failed).toMatchObject({
      status: 'failed',
      errorClass: 'invalid_response',
      dartStatus: '021',
      consecutiveFailures: 3,
    });
    const ok = d.snapshots.find((s) => s.fsDiv === 'OFS')!;
    expect(ok).toMatchObject({ errorClass: null, dartStatus: null, consecutiveFailures: 0 });
  });

  it('관리자 뷰 모델만 한국어 오류 라벨을 가진다', async () => {
    const a = await seedFailing();
    const p = parseFullStatementQuery(new URLSearchParams(`a=${a}&basis=cfs`));
    const admin = buildFullStatementView(
      await getFullStatements(p.query, { includeAdminDetails: true }),
      p.query,
      p.problems,
    );
    const visitor = buildFullStatementView(await getFullStatements(p.query), p.query, p.problems);
    expect(admin.columns[0]!.adminErrorLabel).toBe('응답 형식 오류, 상태 코드 021');
    expect(visitor.columns[0]!.adminErrorLabel).toBeNull();
    expect(JSON.stringify(visitor)).not.toContain('응답 형식 오류');
  });

  it('스냅숏 SQL 이 방문자에게는 진단 열을 선택하지 않는다 (쿼리 단계에서 비운다)', async () => {
    const a = await seedFailing();
    const captured: string[] = [];
    const wrapped = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'execute') {
          return (query: SQL) => {
            captured.push(dialect.sqlToQuery(query).sql);
            return target.execute(query);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as DbOrTx;
    await getFullStatements(q(a), {}, wrapped);
    const snapSql = captured.find(
      (s) => /FROM fin_full_statement s\s+WHERE/.test(s) && /row_count/.test(s),
    )!;
    expect(snapSql).toMatch(/NULL::text AS last_error_class/);
    expect(snapSql).not.toMatch(/s\.last_error_class/);
    captured.length = 0;
    await getFullStatements(q(a), { includeAdminDetails: true }, wrapped);
    const adminSql = captured.find((s) => /row_count/.test(s))!;
    expect(adminSql).toMatch(/s\.last_error_class/);
  });
});

describe('pending 플래그 (공개)', () => {
  it('활성(queued/running) fin.fetch_full 작업이 있으면 그 회사만 pending 이다', async () => {
    const a = await seedCompany(db, 1);
    const b = await seedCompany(db, 2);
    await enqueueJob(db, 'fin.fetch_full', { corpCode: a, reason: 'scheduled' }, { now: AT });
    const d = await getFullStatements(q(a, b));
    expect(d.companies.map((c) => [c.corpCode, c.pending])).toEqual([
      [a, true],
      [b, false],
    ]);
  });

  it('끝난(succeeded/failed/dead) 작업은 pending 이 아니고 running 은 pending 이다', async () => {
    const a = await seedCompany(db, 1);
    await enqueueJob(db, 'fin.fetch_full', { corpCode: a, reason: 'scheduled' }, { now: AT });
    for (const st of ['succeeded', 'failed', 'dead', 'cancelled']) {
      await db
        .execute(
          sql`UPDATE jobs SET status = ${st}, finished_at = now() WHERE queue = 'fin.fetch_full'`,
        )
        .catch(() => undefined);
      const c = (await getFullStatements(q(a))).companies[0]!;
      if (['succeeded', 'failed', 'dead'].includes(st)) expect(c.pending, st).toBe(false);
    }
    await db.execute(sql`UPDATE jobs SET status = 'queued', finished_at = NULL`);
    await claim(db, {
      queues: ['fin.fetch_full'],
      workerId: 'w',
      now: AT,
      leaseMs: 60_000,
      limit: 1,
    });
    expect((await db.execute(sql`SELECT status FROM jobs`)).rows).toEqual([{ status: 'running' }]);
    expect((await getFullStatements(q(a))).companies[0]!.pending).toBe(true);
  });

  it('다른 큐(fin.bulk_load)나 다른 회사의 작업은 pending 에 영향이 없다', async () => {
    const a = await seedCompany(db, 1);
    const b = await seedCompany(db, 2);
    await enqueueJob(db, 'fin.bulk_load', { reason: 'manual' }, { now: AT });
    await enqueueJob(db, 'fin.fetch_full', { corpCode: b, reason: 'manual' }, { now: AT });
    const d = await getFullStatements(q(a));
    expect(d.companies[0]!.pending).toBe(false);
  });

  it('뷰 모델: pending 이면 안내가 바뀌고 전체 pending 플래그가 켜진다', async () => {
    const a = await seedCompany(db, 1);
    await enqueueJob(db, 'fin.fetch_full', { corpCode: a, reason: 'manual' }, { now: AT });
    const p = parseFullStatementQuery(new URLSearchParams(`a=${a}`));
    const view = buildFullStatementView(await getFullStatements(p.query), p.query, p.problems);
    expect(view.pending).toBe(true);
    expect(view.columns[0]!.stateMessage).toBe('전체 재무제표를 불러오는 중입니다');
  });
});

describe('관심 회사 여부', () => {
  it('활성 관심 회사만 isWatched (제외한 회사는 false)', async () => {
    const a = await seedCompany(db, 1);
    const b = await seedCompany(db, 2);
    const c = await seedCompany(db, 3);
    await seedWatch(db, a);
    await seedWatch(db, b, { ended: true });
    const d = await getFullStatements(q(a, b));
    expect(d.companies.map((x) => [x.corpCode, x.isWatched])).toEqual([
      [a, true],
      [b, false],
    ]);
    expect((await getFullStatements(q(c))).companies[0]!.isWatched).toBe(false);
  });
});

describe('P3-17: 출처 링크와 결산일', () => {
  it('저장된 공시(filing)면 /filings/{rceptNo}(내부), 아니면 DART 뷰어 URL(외부)이다', async () => {
    const a = await seedCompany(db, 1);
    const b = await seedCompany(db, 2);
    await seedSnapshot(db, { corp: a, year: 2025, rows: BS, rceptNo: '20260301000011' });
    await seedSnapshot(db, { corp: b, year: 2025, rows: BS, rceptNo: '20260301000022' });
    await seedStoredFiling(db, '20260301000011', a);
    const d = await getFullStatements(q(a, b));
    const sa = d.snapshots.find((s) => s.corpCode === a)!;
    const sb = d.snapshots.find((s) => s.corpCode === b)!;
    expect(sa).toMatchObject({ sourceKind: 'filing', sourceHref: '/filings/20260301000011' });
    expect(sb.sourceKind).toBe('dart');
    expect(sb.sourceHref).toContain('20260301000022');
    expect(sb.sourceHref).toMatch(/^https?:\/\//);
    const view = buildFullStatementView(
      d,
      { ...parseFullStatementQuery(new URLSearchParams(`a=${a}&b=${b}`)).query },
      [],
    );
    expect(view.columns[0]!.source).toMatchObject({ kind: 'filing', external: false });
    expect(view.columns[1]!.source).toMatchObject({ kind: 'dart', external: true });
    expect(view.sourceNote).toBe('출처: 금융감독원 DART');
  });

  it('접수번호가 없는 스냅숏(no_data/failed)은 출처가 없다', async () => {
    const a = await seedCompany(db, 1);
    await seedSnapshot(db, { corp: a, year: 2025, status: 'no_data' });
    const s = (await getFullStatements(q(a))).snapshots[0]!;
    expect([s.rceptNo, s.sourceHref, s.sourceKind]).toEqual([null, null, null]);
  });

  it('정정으로 접수번호가 바뀌면 출처 링크도 새 접수번호를 가리킨다 (P3-6 analog)', async () => {
    const a = await seedCompany(db, 1);
    await seedSnapshot(db, { corp: a, year: 2025, rows: BS, rceptNo: '20260301000011' });
    await seedStoredFiling(db, '20260301000011', a);
    await seedStoredFiling(db, '20260315000012', a);
    expect((await getFullStatements(q(a))).snapshots[0]!.sourceHref).toBe(
      '/filings/20260301000011',
    );
    await db.execute(sql`UPDATE fin_full_statement SET rcept_no = '20260315000012'`);
    expect((await getFullStatements(q(a))).snapshots[0]!.sourceHref).toBe(
      '/filings/20260315000012',
    );
  });

  it('결산일은 같은 회사·연도·기준의 주요계정(fin_key_account) period_end 에서 가져온다 (기준별로 다를 수 있다)', async () => {
    const a = await seedCompany(db, 1);
    await seedFin(db, {
      corp: a,
      year: 2025,
      fs: 'CFS',
      periodEnd: '2025-03-31',
      values: { revenue: 1n },
    });
    await seedFin(db, {
      corp: a,
      year: 2025,
      fs: 'OFS',
      periodEnd: '2025-12-31',
      values: { revenue: 1n },
    });
    await seedSnapshot(db, { corp: a, year: 2025, fs: 'CFS', rows: BS });
    await seedSnapshot(db, { corp: a, year: 2025, fs: 'OFS', rows: BS });
    await seedSnapshot(db, { corp: a, year: 2024, fs: 'CFS', rows: BS });
    const d = await getFullStatements(q(a));
    const by = Object.fromEntries(d.snapshots.map((s) => [`${s.bsnsYear}${s.fsDiv}`, s.periodEnd]));
    expect(by).toEqual({ '2025CFS': '2025-03-31', '2025OFS': '2025-12-31', '2024CFS': null });
    // 결산일이 없으면 뷰에서 "결산일 정보 없음", 12월이 아니면 nonDecember
    const p = parseFullStatementQuery(new URLSearchParams(`a=${a}`));
    const view = buildFullStatementView(d, p.query, p.problems);
    expect(view.columns[0]).toMatchObject({
      periodEndLabel: '결산일 2025.03.31',
      nonDecember: true,
    });
    const p2 = parseFullStatementQuery(new URLSearchParams(`a=${a}&year=2024`));
    const v2 = buildFullStatementView(await getFullStatements(p2.query), p2.query, p2.problems);
    expect(v2.columns[0]!.periodEndLabel).toBe('결산일 정보 없음');
  });

  it('주요계정이 11011 이 아닌 보고서(분기)의 결산일은 쓰지 않는다', async () => {
    const a = await seedCompany(db, 1);
    await seedFin(db, {
      corp: a,
      year: 2025,
      reprt: '11012',
      periodEnd: '2025-06-30',
      values: { revenue: 1n },
    });
    await seedSnapshot(db, { corp: a, year: 2025, rows: BS });
    expect((await getFullStatements(q(a))).snapshots[0]!.periodEnd).toBeNull();
  });
});

describe('읽기 전용', () => {
  it('db 를 넘기지 않으면 REPEATABLE READ 읽기 전용 트랜잭션 하나에서 모든 SELECT 를 실행한다', async () => {
    const a = await seedCompany(db, 1);
    await seedSnapshot(db, { corp: a, year: 2025, rows: BS });
    const spy = vi.spyOn(db, 'transaction');
    await getFullStatements(q(a));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![1]).toEqual({
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  });

  it('읽은 뒤에도 스냅숏·작업 테이블의 행 수와 내용이 그대로다 (읽기 전용 REPEATABLE READ 트랜잭션은 정적 검사로 고정)', async () => {
    const a = await seedCompany(db, 1);
    await seedSnapshot(db, { corp: a, year: 2025, rows: BS });
    const dump = () =>
      db.execute(sql`SELECT (SELECT count(*)::int FROM fin_full_statement) AS s,
        (SELECT count(*)::int FROM jobs) AS j, (SELECT md5(string_agg(t::text, ',')) FROM fin_full_statement t) AS h`);
    const before = await dump();
    await getFullStatements(q(a));
    await getFullStatements(q(a), { includeAdminDetails: true });
    expect((await dump()).rows).toEqual(before.rows);
  });
});
