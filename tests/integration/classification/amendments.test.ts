// AC12: 정정 접두는 is_amendment=true. 같은 corp_code + 같은 base_report_nm 의 더 이른 비정정 공시가 있으면
// original_rcept_no 로 연결(추정 원본), 없으면 null 이고 알림은 그대로 만들어진다.
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { findOriginalRceptNo } from '@/core/classify/amendments';
import { runPoll } from '@/core/ingestion/poll';
import { alert } from '@/db/schema/alerts';
import { filing } from '@/db/schema/filings';
import { createTestDb, truncateAll } from '../../support/db';
import {
  createIngestHarness,
  listItem,
  paged,
  seedCorps,
  seedMember,
  code,
} from '../../support/ingestion';

const { db, close } = createTestDb();
const POLL = { lookbackDays: 7, pageCount: 100 };
const BASE = '주요사항보고서(유상증자결정)';

beforeEach(async () => {
  await truncateAll(db);
  await seedCorps(db, 2);
  await seedMember(db, { n: 1, role: 'our' });
  await seedMember(db, { n: 2, role: 'peer' });
});
afterAll(async () => close());

async function ingest(items: Array<Record<string, string>>) {
  const h = createIngestHarness({ db });
  h.onList((q) => paged([items.filter((i) => i.corp_code === q.corpCode)])(q));
  await runPoll({ db, client: h.client, clock: h.clock, logger: h.captured.logger }, POLL, {
    kind: 'manual',
  });
  return h;
}
const row = async (rceptNo: string) =>
  (await db.select().from(filing).where(eq(filing.rceptNo, rceptNo)))[0]!;

describe('AC12: 추정 원본 연결', () => {
  it('같은 회사·같은 base 의 더 이른 비정정 공시를 original_rcept_no 로 연결하고 알림도 생성한다', async () => {
    await ingest([
      listItem(1, { rcept_no: '20260302000001', report_nm: BASE, rcept_dt: '20260302' }),
      listItem(1, {
        rcept_no: '20260303000005',
        report_nm: `[기재정정]${BASE}`,
        rcept_dt: '20260303',
      }),
    ]);
    const amend = await row('20260303000005');
    expect(amend).toMatchObject({
      isAmendment: true,
      prefixes: ['기재정정'],
      originalRceptNo: '20260302000001',
      baseReportNm: BASE,
    });
    expect((await row('20260302000001')).originalRceptNo).toBeNull();
    expect((await db.select().from(alert)).map((a) => a.rceptNo).sort()).toEqual([
      '20260302000001',
      '20260303000005',
    ]);
  });

  it('API 응답 순서가 정정 → 원본이어도 같은 배치에서 연결된다 (rcept_dt/rcept_no 오름차순 저장)', async () => {
    await ingest([
      listItem(1, {
        rcept_no: '20260303000005',
        report_nm: `[첨부정정]${BASE}`,
        rcept_dt: '20260303',
      }),
      listItem(1, { rcept_no: '20260302000001', report_nm: BASE, rcept_dt: '20260302' }),
    ]);
    expect((await row('20260303000005')).originalRceptNo).toBe('20260302000001');
  });

  it('원본이 없으면 링크는 null 이고 알림은 그대로 만들어진다', async () => {
    await ingest([
      listItem(1, {
        rcept_no: '20260303000005',
        report_nm: `[기재정정]${BASE}`,
        rcept_dt: '20260303',
      }),
    ]);
    const amend = await row('20260303000005');
    expect(amend).toMatchObject({ isAmendment: true, originalRceptNo: null });
    expect((await db.select().from(alert)).map((a) => a.rceptNo)).toEqual(['20260303000005']);
  });

  it('다른 회사의 같은 base 공시, 더 늦은 공시, 정정 공시는 원본 후보가 아니다', async () => {
    await ingest([
      listItem(2, { rcept_no: '20260301000001', report_nm: BASE, rcept_dt: '20260301' }), // 다른 회사
      listItem(1, { rcept_no: '20260305000001', report_nm: BASE, rcept_dt: '20260305' }), // 더 늦음
      listItem(1, {
        rcept_no: '20260302000001',
        report_nm: `[기재정정]${BASE}`,
        rcept_dt: '20260302',
      }),
    ]);
    expect((await row('20260302000001')).originalRceptNo).toBeNull();
  });

  it('더 이른 비정정 공시가 여럿이면 가장 최근(큰 rcept_no) 것을 고른다. 정정의 정정도 비정정 원본을 가리킨다', async () => {
    await ingest([
      listItem(1, { rcept_no: '20260301000001', report_nm: BASE, rcept_dt: '20260301' }),
      listItem(1, { rcept_no: '20260302000001', report_nm: BASE, rcept_dt: '20260302' }),
      listItem(1, {
        rcept_no: '20260303000001',
        report_nm: `[기재정정]${BASE}`,
        rcept_dt: '20260303',
      }),
      listItem(1, {
        rcept_no: '20260304000001',
        report_nm: `[첨부정정]${BASE}`,
        rcept_dt: '20260304',
      }),
    ]);
    expect((await row('20260303000001')).originalRceptNo).toBe('20260302000001');
    expect((await row('20260304000001')).originalRceptNo).toBe('20260302000001');
  });

  it('패딩/자유 텍스트 접미가 달라도 base 가 같으면 연결된다', async () => {
    await ingest([
      listItem(1, {
        rcept_no: '20260302000001',
        report_nm: `${BASE}              `,
        rcept_dt: '20260302',
      }),
      listItem(1, {
        rcept_no: '20260303000001',
        report_nm: `[기재정정]${BASE}              (정정 사유)`,
        rcept_dt: '20260303',
      }),
    ]);
    const amend = await row('20260303000001');
    expect(amend.originalRceptNo).toBe('20260302000001');
    expect(amend.reportNmDetail).toBe('(정정 사유)');
  });

  it('가운뎃점 표기가 달라도(ㆍ vs ·) 같은 base 로 연결된다', async () => {
    await ingest([
      listItem(1, {
        rcept_no: '20260302000001',
        report_nm: '주식교환ㆍ이전결정',
        rcept_dt: '20260302',
      }),
      listItem(1, {
        rcept_no: '20260303000001',
        report_nm: '[기재정정]주식교환·이전결정',
        rcept_dt: '20260303',
      }),
    ]);
    expect((await row('20260303000001')).originalRceptNo).toBe('20260302000001');
  });

  it('[발행조건확정] 은 정정이 아니라 원본을 찾지 않는다', async () => {
    await ingest([
      listItem(1, {
        rcept_no: '20260302000001',
        report_nm: '증권신고서(지분증권)',
        rcept_dt: '20260302',
      }),
      listItem(1, {
        rcept_no: '20260303000001',
        report_nm: '[발행조건확정]증권신고서(지분증권)',
        rcept_dt: '20260303',
      }),
    ]);
    expect(await row('20260303000001')).toMatchObject({
      isAmendment: false,
      originalRceptNo: null,
      prefixes: ['발행조건확정'],
    });
  });

  it('findOriginalRceptNo: 같은 rcept_no 자신은 후보가 아니다', async () => {
    await ingest([listItem(1, { rcept_no: '20260302000001', report_nm: BASE })]);
    expect(
      await findOriginalRceptNo(db, {
        corpCode: code(1),
        baseReportNm: BASE,
        rceptNo: '20260302000001',
      }),
    ).toBeNull();
    expect(
      await findOriginalRceptNo(db, {
        corpCode: code(1),
        baseReportNm: BASE,
        rceptNo: '20260302000002',
      }),
    ).toBe('20260302000001');
  });

  // B1: 접두 뒤 공백이 넓은 정정 공시도 분류·연결·알림이 정상이어야 한다
  it('[기재정정] 뒤 공백이 넓은 공시도 원래 카테고리로 저장되어 알림이 생기고 원본과 연결된다 (B1)', async () => {
    await ingest([
      listItem(1, { rcept_no: '20260302000001', report_nm: BASE, rcept_dt: '20260302' }),
      listItem(1, {
        rcept_no: '20260303000001',
        report_nm: `[기재정정]  ${BASE}`,
        rcept_dt: '20260303',
      }),
    ]);
    const amend = await row('20260303000001');
    expect(amend).toMatchObject({
      category: 'rights_offering',
      baseReportNm: BASE,
      isAmendment: true,
      originalRceptNo: '20260302000001',
    });
    expect((await db.select().from(alert)).map((a) => a.rceptNo).sort()).toEqual([
      '20260302000001',
      '20260303000001',
    ]);
  });

  // B2: 자기주식 결과보고서는 알림이 없다
  it('자기주식취득결과보고서/처분결과보고서는 공시만 저장하고 알림은 없다, 취득결정은 알림 (B2)', async () => {
    await ingest([
      listItem(1, { rcept_no: '20260302000010', report_nm: '자기주식취득결과보고서' }),
      listItem(1, { rcept_no: '20260302000011', report_nm: '자기주식처분결과보고서' }),
      listItem(1, { rcept_no: '20260302000012', report_nm: '주요사항보고서(자기주식취득결정)' }),
    ]);
    expect((await row('20260302000010')).category).toBe('other');
    expect((await row('20260302000011')).category).toBe('other');
    expect((await row('20260302000012')).category).toBe('treasury_stock');
    expect((await db.select().from(alert)).map((a) => a.rceptNo)).toEqual(['20260302000012']);
  });
});
