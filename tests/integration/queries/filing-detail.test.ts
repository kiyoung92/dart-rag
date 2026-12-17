// M4-13 (D5, D6): 공시 상세 읽기 모델 — 저장된 모든 공시(알림 여부 무관), 정정·원본, 읽음 상태는 관리자에게만
// M5-21 (P3, P5, P6, P8, P9): 요약 행이 없으면 summary null, 있으면 상태·글머리표·인용·notice 플래그, output_raw 비노출, 방문자=관리자
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getFilingDetail } from '@/server/queries/filing';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedCorps, seedMember } from '../../support/ingestion';
import { seedAlert } from '../../support/slack';
import { seedDocument, seedSummary } from '../../support/summary-seed';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');
const admin = { includeReadState: true };
const visitor = { includeReadState: false };

beforeEach(async () => {
  clock.set('2026-03-03T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
  await seedCorps(db, 2);
  await seedMember(db, { n: 1 });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

describe('getFilingDetail', () => {
  it('P4-28: 현재 관심 회사의 공시는 지분 현황 링크가 있고, 구성원 이력이 없는 회사의 공시는 없다', async () => {
    const watched = await seedAlert(db, clock, { corpCode: '00000001' });
    const other = await seedAlert(db, clock, { corpCode: '00000002' });
    expect((await getFilingDetail(watched.rceptNo, admin))!.ownershipHref).toBe(
      '/ownership/00000001',
    );
    expect((await getFilingDetail(other.rceptNo, admin))!.ownershipHref).toBeNull();
    // 방문자도 같다 (공개 정보)
    expect((await getFilingDetail(watched.rceptNo, visitor))!.ownershipHref).toBe(
      '/ownership/00000001',
    );
  });

  it('알림이 있는 공시: filing(피드 항목) + alert{id,createdAt,readAt}, summary 는 null', async () => {
    const a = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '주요사항보고서(유상증자결정)',
      flrNm: '엘앤에프',
      rceptDt: '2026-03-02',
    });
    const detail = await getFilingDetail(a.rceptNo, admin);
    expect(detail).not.toBeNull();
    expect(detail!.filing).toMatchObject({
      rceptNo: a.rceptNo,
      corpCode: '00000001',
      corpName: '회사1',
      isFormer: false,
      category: 'rights_offering',
      categoryLabel: '유상증자',
      reportNm: '주요사항보고서(유상증자결정)',
      rceptDt: '2026-03-02',
      flrNm: '엘앤에프',
      hasAlert: true,
      dartViewerUrl: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${a.rceptNo}`,
    });
    expect(detail!.alert).toEqual({
      id: a.alertId,
      createdAt: clock.now().toISOString(),
      readAt: null,
    });
    // M5: 요약 행이 없으면 null (요약 섹션 없음, P3)
    expect(detail!.summary).toBeNull();
    expect(detail!.original).toBeNull();
  });

  it('알림이 없는 공시(알림 대상 아님·백필)도 상세가 있고 alert 는 null', async () => {
    const { rceptNo } = await seedAlert(db, clock, { corpCode: '00000001' });
    // 알림이 없는 공시를 별도로 만든다 (알림 행 삭제)
    await db.execute(sql`DELETE FROM alert WHERE rcept_no = ${rceptNo}`);
    const detail = await getFilingDetail(rceptNo, admin);
    expect(detail!.alert).toBeNull();
    expect(detail!.filing.hasAlert).toBe(false);
    expect(detail!.summary).toBeNull();
  });

  it('방문자에게는 alert.readAt 이 null 이다 (DB 에는 읽은 시각이 있어도). 관리자에게는 보인다', async () => {
    const readAt = new Date('2026-03-03T00:30:00.000Z');
    const a = await seedAlert(db, clock, { corpCode: '00000001', readAt });
    const asVisitor = await getFilingDetail(a.rceptNo, visitor);
    expect(asVisitor!.alert).toMatchObject({ id: a.alertId, readAt: null });
    expect(JSON.stringify(asVisitor)).not.toContain(readAt.toISOString());
    const asAdmin = await getFilingDetail(a.rceptNo, admin);
    expect(asAdmin!.alert!.readAt).toBe(readAt.toISOString());
  });

  it('정정 공시 + 저장된 원본: original 에 접수번호·정규화된 보고서명·접수일이 있다', async () => {
    const orig = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '주요사항보고서(유상증자결정)',
      rceptDt: '2026-02-10',
    });
    const amend = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '[기재정정]주요사항보고서(유상증자결정)',
      rceptDt: '2026-02-12',
      originalRceptNo: orig.rceptNo,
    });
    const detail = await getFilingDetail(amend.rceptNo, visitor);
    expect(detail!.filing.isAmendment).toBe(true);
    expect(detail!.filing.originalRceptNo).toBe(orig.rceptNo);
    expect(detail!.original).toEqual({
      rceptNo: orig.rceptNo,
      reportNm: '주요사항보고서(유상증자결정)',
      rceptDt: '2026-02-10',
    });
  });

  it('정정 공시인데 원본이 저장되어 있지 않으면 original 은 null, originalRceptNo 는 유지된다', async () => {
    const amend = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '[기재정정]주요사항보고서(유상증자결정)',
      originalRceptNo: '20250101000001',
    });
    const detail = await getFilingDetail(amend.rceptNo, visitor);
    expect(detail!.original).toBeNull();
    expect(detail!.filing.originalRceptNo).toBe('20250101000001');
  });

  it('정정 공시이고 원본 번호도 모르면 original null / originalRceptNo null', async () => {
    const amend = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '[기재정정]주요사항보고서(유상증자결정)',
    });
    const detail = await getFilingDetail(amend.rceptNo, visitor);
    expect(detail!.original).toBeNull();
    expect(detail!.filing.originalRceptNo).toBeNull();
  });

  it('이전 관심 회사의 공시는 isFormer=true 로 상세가 열린다', async () => {
    // 2번 회사: 구성원 이력이 있고(종료됨) 지금은 관심 회사가 아니다
    await seedMember(db, { n: 2, from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' });
    const a = await seedAlert(db, clock, { corpCode: '00000002' });
    expect((await getFilingDetail(a.rceptNo, visitor))!.filing.isFormer).toBe(true);
    expect((await getFilingDetail(a.rceptNo, admin))!.filing.isFormer).toBe(true);
  });

  it('#120 ADR-130: 관심 회사였던 적이 없는 회사의 공시는 isFormer=false (이전 관심 회사 배지 없음)', async () => {
    // 2번 회사는 구성원 이력이 한 번도 없다
    const a = await seedAlert(db, clock, { corpCode: '00000002' });
    expect((await getFilingDetail(a.rceptNo, visitor))!.filing.isFormer).toBe(false);
    expect((await getFilingDetail(a.rceptNo, admin))!.filing.isFormer).toBe(false);
  });

  it('현재 관심 회사의 공시는 isFormer=false', async () => {
    const a = await seedAlert(db, clock, { corpCode: '00000001' });
    expect((await getFilingDetail(a.rceptNo, visitor))!.filing.isFormer).toBe(false);
  });

  it('없는 접수번호는 null', async () => {
    expect(await getFilingDetail('20260302999999', admin)).toBeNull();
  });

  it.each([
    '',
    'abc',
    '2026030200012',
    '202603020001234',
    '2026030200012a',
    "20260302000123'; --",
    ' 20260302000123',
  ])('형식이 틀린 접수번호 %j 는 DB 조회 없이 null', async (bad) => {
    expect(await getFilingDetail(bad, admin)).toBeNull();
  });
});

describe('getFilingDetail: 요약 (M5-21)', () => {
  const MAIN = '20260302000001.xml';
  const RAW_SECRET = 'RAW_PROVIDER_OUTPUT_가나다_NEVER_SHOWN';
  const GENERATED = new Date('2026-03-03T00:10:00.000Z');
  const bullets = [
    {
      text: '첫째 요약',
      citations: [
        { fileName: MAIN, paraId: 'p00000', charStart: 0, charEnd: 5, quote: '유상증자 결' },
        { fileName: MAIN, paraId: 'p00001', charStart: 0, charEnd: 5, quote: '보통주식 1' },
      ],
    },
    {
      text: '둘째 요약 <script>alert(1)</script>',
      citations: [{ fileName: MAIN, paraId: 'p00001', charStart: 6, charEnd: 11, quote: '1,000' }],
    },
  ];

  async function seedReady(o: { truncated?: boolean; outputRaw?: unknown } = {}) {
    const a = await seedAlert(db, clock, { corpCode: '00000001' });
    await seedDocument(db, a.rceptNo, 'fetched', [
      { fileName: MAIN, paragraphs: [{ text: '유상증자 결정' }, { text: '보통주식 1,000,000주' }] },
    ]);
    const s = await seedSummary(db, a.rceptNo, {
      status: 'ready',
      provider: 'ollama',
      modelUsed: 'qwen3:8b',
      promptVersion: 'filing-summary@1',
      truncated: o.truncated ?? false,
      completedAt: GENERATED,
      outputRaw: o.outputRaw ?? {
        v: 1,
        text: RAW_SECRET,
        validation: { droppedCitations: 0, droppedBullets: 0, failure: null },
      },
      bullets,
    });
    return { ...a, ...s };
  }

  it('ready: 글머리표(seq 순)·인용(id 순)·제공자·모델·프롬프트 버전·생성 시각(ISO)·원문 상태', async () => {
    const a = await seedReady();
    const d = (await getFilingDetail(a.rceptNo, visitor))!;
    expect(d.summary).toEqual({
      status: 'ready',
      label: '요약 완료',
      bullets: [
        {
          text: '첫째 요약',
          citations: [
            { id: a.citationIds[0]![0], fileName: MAIN, paraId: 'p00000', quote: '유상증자 결' },
            { id: a.citationIds[0]![1], fileName: MAIN, paraId: 'p00001', quote: '보통주식 1' },
          ],
        },
        {
          text: '둘째 요약 <script>alert(1)</script>',
          citations: [
            { id: a.citationIds[1]![0], fileName: MAIN, paraId: 'p00001', quote: '1,000' },
          ],
        },
      ],
      provider: 'ollama',
      modelUsed: 'qwen3:8b',
      promptVersion: 'filing-summary@1',
      generatedAt: GENERATED.toISOString(),
      truncated: false,
      partial: false,
      sourceStatus: 'fetched',
    });
  });

  it('M5-17: output_raw 의 원시 텍스트는 어떤 필드로도 나가지 않는다 (키 집합 고정)', async () => {
    const a = await seedReady();
    const d = (await getFilingDetail(a.rceptNo, admin))!;
    expect(JSON.stringify(d)).not.toContain(RAW_SECRET);
    expect(JSON.stringify(d)).not.toMatch(/outputRaw|output_raw/);
    expect(Object.keys(d.summary!).sort()).toEqual(
      [
        'bullets',
        'generatedAt',
        'label',
        'modelUsed',
        'partial',
        'promptVersion',
        'provider',
        'sourceStatus',
        'status',
        'truncated',
      ].sort(),
    );
  });

  it('방문자와 관리자는 요약·인용이 완전히 같다 (P9) — 읽음 상태만 다르다', async () => {
    const a = await seedReady();
    const v = (await getFilingDetail(a.rceptNo, visitor))!;
    const ad = (await getFilingDetail(a.rceptNo, admin))!;
    expect(ad.summary).toEqual(v.summary);
  });

  it('truncated=true 이면 DTO 에 켜진다 (P8)', async () => {
    const a = await seedReady({ truncated: true });
    expect((await getFilingDetail(a.rceptNo, visitor))!.summary!.truncated).toBe(true);
  });

  it.each([
    [
      'droppedCitations 만 > 0',
      { v: 1, validation: { droppedCitations: 2, droppedBullets: 0 } },
      true,
    ],
    [
      'droppedBullets 만 > 0',
      { v: 1, validation: { droppedCitations: 0, droppedBullets: 1 } },
      true,
    ],
    ['둘 다 0', { v: 1, validation: { droppedCitations: 0, droppedBullets: 0 } }, false],
    ['output_raw 없음', null, false],
    ['validation 없음', { v: 1, text: 'x' }, false],
    [
      '숫자가 아닌 값(문자열)',
      { v: 1, validation: { droppedCitations: 'many', droppedBullets: '3' } },
      false,
    ],
  ] as const)('partial: %s → %s (P5 안내 표시 여부)', async (_label, outputRaw, expected) => {
    const a = await seedAlert(db, clock, { corpCode: '00000001' });
    await seedSummary(db, a.rceptNo, {
      status: 'ready',
      completedAt: GENERATED,
      outputRaw,
      bullets,
    });
    expect((await getFilingDetail(a.rceptNo, visitor))!.summary!.partial).toBe(expected);
  });

  it('ready 가 아니면 partial 은 항상 false', async () => {
    const a = await seedAlert(db, clock, { corpCode: '00000001' });
    await seedSummary(db, a.rceptNo, {
      status: 'validation_failed',
      outputRaw: { v: 1, validation: { droppedCitations: 5, droppedBullets: 5 } },
    });
    expect((await getFilingDetail(a.rceptNo, visitor))!.summary!.partial).toBe(false);
  });

  it.each([
    ['queued', '요약 생성 중'],
    ['waiting_source', '요약 생성 중'],
    ['generating', '요약 생성 중'],
    ['no_source', '원문 없음'],
    ['validation_failed', '요약 검증 실패 — 원문 확인'],
    ['cap_exceeded', '요약 한도 초과'],
    ['failed', '요약 실패'],
    ['disabled', '요약 비활성'],
  ] as const)(
    '%s: 라벨 "%s", 글머리표·생성 시각 없음 (남아 있는 글머리표도 내보내지 않는다)',
    async (status, label) => {
      const a = await seedAlert(db, clock, { corpCode: '00000001' });
      await seedSummary(db, a.rceptNo, {
        status,
        completedAt: GENERATED,
        errorClass: status === 'failed' ? 'timeout' : null,
        outputRaw: { v: 1, text: RAW_SECRET },
        bullets,
      });
      const d = (await getFilingDetail(a.rceptNo, visitor))!;
      expect(d.summary).toMatchObject({ status, label, bullets: [], generatedAt: null });
      expect(JSON.stringify(d)).not.toContain(RAW_SECRET);
      expect(JSON.stringify(d)).not.toContain('timeout'); // error_class 도 화면에 나가지 않는다
    },
  );

  it('sourceStatus: 문서 행이 없으면 null, 있으면 상태 그대로', async () => {
    const a = await seedAlert(db, clock, { corpCode: '00000001' });
    await seedSummary(db, a.rceptNo, { status: 'disabled' });
    expect((await getFilingDetail(a.rceptNo, visitor))!.summary!.sourceStatus).toBeNull();
    const b = await seedAlert(db, clock, { corpCode: '00000001' });
    await seedDocument(db, b.rceptNo, 'deferred_cap');
    await seedSummary(db, b.rceptNo, { status: 'waiting_source' });
    expect((await getFilingDetail(b.rceptNo, visitor))!.summary!.sourceStatus).toBe('deferred_cap');
  });

  it('요약 행이 없는 공시(M5 이전·백필·알림 없음)는 summary null — 문서 행만 있어도 null (P3)', async () => {
    const a = await seedAlert(db, clock, { corpCode: '00000001' });
    await seedDocument(db, a.rceptNo, 'pending');
    expect((await getFilingDetail(a.rceptNo, visitor))!.summary).toBeNull();
  });

  it('다른 공시의 글머리표·인용이 섞이지 않는다', async () => {
    const a = await seedReady();
    const b = await seedAlert(db, clock, { corpCode: '00000001' });
    await seedSummary(db, b.rceptNo, {
      status: 'ready',
      completedAt: GENERATED,
      bullets: [
        {
          text: '다른 공시 요약',
          citations: [
            { fileName: MAIN, paraId: 'p00000', charStart: 0, charEnd: 5, quote: '다른 공시 인' },
          ],
        },
      ],
    });
    const da = (await getFilingDetail(a.rceptNo, visitor))!;
    expect(da.summary!.bullets.map((x) => x.text)).not.toContain('다른 공시 요약');
    const db_ = (await getFilingDetail(b.rceptNo, visitor))!;
    expect(db_.summary!.bullets).toHaveLength(1);
  });

  it('웹은 DB 만 읽는다 (fetch 호출 0)', async () => {
    const a = await seedReady();
    const orig = globalThis.fetch;
    let called = 0;
    globalThis.fetch = (() => {
      called += 1;
      return Promise.reject(new Error('외부 호출 금지'));
    }) as typeof fetch;
    try {
      await getFilingDetail(a.rceptNo, visitor);
    } finally {
      globalThis.fetch = orig;
    }
    expect(called).toBe(0);
  });
});
