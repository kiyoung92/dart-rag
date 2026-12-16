// 전 화면 교차 스펙(a11y / responsive / auth-mutations / key-leak / xss)이 공유하는 화면 목록과 시드 (M6, T2).
// 화면: 알림함(/), 피드, 공시 상세(요약 포함), 원문 뷰어(인용), 설정, 상태, 로그인, 404,
// 사업보고서 Q&A 5개(이력, 답변 완료, 근거 없음, 실패, 생성 중 — P2-M4), 재무 비교 5개(빈 선택, 두 회사, 기준 혼합·외화, 금융업·자본잠식, 잘못된 입력 — P3-M2). 전체 재무제표 6개(빈 선택, 두 회사, 손익계산서·기준 혼합, 외화·현금흐름표, 자료 없음·조회 실패, 잘못된 입력 — P3-M3). 지분 4개(목록, 상세 전 구획, 상세 자료 없음, 잘못된 코드 — P4-M2, a11y 는 별도 테스트).
// 모든 화면을 방문자와 관리자로 점검한다 (/login 은 방문자만 — 관리자는 이미 로그인 상태라 이동한다).
import { sql } from 'drizzle-orm';
import type { Db } from '../../../src/db/client';
import { addAlert, addDelivery, setSlackReport } from './alerts-data';
import { C, seedCompareData } from './compare-data';
import { F, seedFullStatements } from './full-statement-data';
import { O, seedOwnershipRows } from './ownership-data';
import { ECO_BM, LNF, POSCO, addMember, rno } from './feed-data';
import { resetStatusData, seedFinPeriods, setHalt, setPollState } from './status-data';
import { LONG_TOKEN, QA_ADMIN_INPUT_TOKENS, seedQaQuestion, seedQaReport } from './qa-data';
import { addSummaryFiling, seedDocument, seedSummary } from './summary-data';

export type Audience = 'visitor' | 'admin';

export interface MatrixPage {
  name: string;
  path: string;
  audiences: Audience[];
  /** 화면이 그려졌는지 기다릴 선택자 (main 안의 제목 등) */
  ready: string;
  /** 관리자가 방문하면 마운트 시 읽음 요청을 보내고 화면을 갱신하는 화면 (MarkReadOnView) */
  marksReadOnView?: boolean;
  /**
   * 점검 묶음. 'ownership' 화면은 a11y 의 전 화면 점검(제한 90초)에서 빼고 별도 테스트에서 점검한다 (P4-M2).
   * responsive·xss·key-leak 등 다른 교차 스펙은 모두 점검한다.
   */
  suite?: 'ownership';
}

export const LONG_REPORT = `주요사항보고서(유상증자결정) ${'매우긴보고서명'.repeat(12)}`;
export const MAIN_FILE = '20260210000001.xml';

export interface MatrixData {
  rceptNo: string;
  citationId: number;
  /** 공시 상세에서 자동 읽음 대상이 되는 알림 ID */
  detailAlertId: number;
  /** P2-M4 Q&A 시드 (질문 ID, 사업보고서 접수번호, 인용 ID) */
  qa: {
    reportRceptNo: string;
    readyId: number;
    noEvidenceId: number;
    failedId: number;
    pendingId: number;
    citationIds: number[];
  };
  pages: MatrixPage[];
}

/** 모든 화면을 채우는 시드: 관심 회사 11곳, 요약 ready 공시, 긴 보고서명 알림, Slack 문제 항목 10건, 수집 오류, 중단 */
export async function seedMatrix(
  db: Db,
  opts: { halt?: boolean; stale?: boolean; slackIssues?: number } = {},
): Promise<MatrixData> {
  await resetStatusData(db);
  const codes = [LNF.code, ECO_BM.code, POSCO.code];
  for (const c of codes) await addMember(db, c, { largeHoldingAlert: c === LNF.code });
  // 관심 회사 11곳 (회사별 수집 상태 표의 세로 길이)
  const extra = await db.execute(
    sql`SELECT corp_code FROM corp WHERE corp_name LIKE '후보회사%' ORDER BY corp_code LIMIT 8`,
  );
  for (const r of extra.rows as Array<{ corp_code: string }>) await addMember(db, r.corp_code);

  const rceptNo = rno('2026-02-10', 1);
  const detailAlertId = await addSummaryFiling(db, rceptNo);
  const p1 = '보통주식 1,000,000주를 발행하며 발행가액은 5,000원입니다.';
  const quote = '1,000,000주를 발행';
  const start = p1.indexOf(quote);
  await seedDocument(db, rceptNo, 'fetched', [
    {
      fileName: MAIN_FILE,
      paragraphs: [
        { kind: 'heading', text: '유상증자 결정' },
        { kind: 'para', text: p1 },
        {
          kind: 'table_row',
          text: `표행 | ${'가나다라마바사아자차'.repeat(15)} | ${'A1B2C3D4E5'.repeat(15)}`,
        },
      ],
    },
  ]);
  const s = await seedSummary(db, rceptNo, {
    status: 'ready',
    provider: 'ollama',
    modelUsed: 'qwen3:8b',
    promptVersion: 'filing-summary@1',
    completedAt: new Date('2026-02-10T05:30:00.000Z'),
    bullets: [
      {
        text: '유상증자로 보통주 100만 주를 발행합니다.',
        citations: [
          {
            fileName: MAIN_FILE,
            paraId: 'p00001',
            charStart: start,
            charEnd: start + quote.length,
            quote,
          },
        ],
      },
    ],
  });
  // 긴 보고서명 알림 (알림함·피드·상태 화면 가로 스크롤 점검)
  await addAlert(db, {
    rceptNo: rno('2026-02-11', 2),
    corpCode: POSCO.code,
    corpName: POSCO.name,
    reportNm: LONG_REPORT,
    rceptDt: '2026-02-11',
    createdAt: new Date(Date.now() - 60_000),
  });
  // 수집 오류와 Slack 문제 항목 (관리자 화면에서만 보임)
  await setPollState(db, LNF.code, {
    successMinAgo: opts.stale ? 400 : 5,
    errorClass: 'http_5xx',
    dartStatus: '800',
    failures: 2,
  });
  await setPollState(db, ECO_BM.code, { successMinAgo: opts.stale ? 500 : 6 });
  await setSlackReport(db, { enabled: true });
  const issues = opts.slackIssues ?? 10;
  for (let i = 0; i < issues; i++) {
    const id = await addAlert(db, {
      rceptNo: rno('2026-02-12', 10 + i),
      corpCode: LNF.code,
      corpName: LNF.name,
      reportNm: `${LONG_REPORT} ${i}`,
      rceptDt: '2026-02-12',
      createdAt: new Date(Date.now() - (100 + i) * 60_000),
    });
    await addDelivery(db, id, {
      status: i % 2 ? 'failed' : 'unknown',
      lastError: i % 2 ? 'http_404:no_service' : 'timeout',
      updatedAt: new Date(Date.now() - (50 + i) * 60_000),
    });
  }
  // P3-M1: 재무 적재 현황 (/status 재무 섹션 — 완료·일시 중단 기간과 관리자 전용 실패 배치 2건)
  await seedFinPeriods(db);
  // P3-M2: 재무 비교 화면용 주요계정 값 (2021·2022 기간만 보태고 /status 용 기간은 그대로 둔다)
  await seedCompareData(db);
  // P3-M3: 전체 재무제표 스냅숏 (엘앤에프·포스코퓨처엠 연결, 에코프로비엠 별도, USD, 자료 없음, 조회 실패). 공시는 위에서 이미 넣었다
  await seedFullStatements(db, { filing: false });
  // P4-M2: 지분 화면용 지분 데이터 (최대주주 현황·대량보유·D001·주식 수·실패 항목) + 이전 관심 회사 1곳.
  // 관심 회사 구성은 위에서 이미 만들었다 (엘앤에프·에코프로비엠·포스코퓨처엠·후보회사 1~8)
  await addMember(db, O.FORMER.code, { ended: true });
  await seedOwnershipRows(db);
  if (opts.halt) {
    await setHalt(db, {
      reason: 'config_error',
      dartStatus: '010',
      dartMessage: `등록되지 않은 인증키입니다 ${'긴응답메시지'.repeat(30)}`,
    });
  }
  // P2-M4: 사업보고서 Q&A. 질의 가능한 보고서 1개 + 질문 불가 보고서 1개, 질문 4건
  // (긴 토큰이 든 완료 답변(부분 답변 + 숫자 경고), 근거 없음, 실패(관리자 전용 값 포함), 생성 중 1건)
  const qaReport = await seedQaReport(db, { corpCode: LNF.code, corpName: LNF.name });
  await seedQaReport(db, { corpCode: ECO_BM.code, corpName: ECO_BM.name, indexStatus: 'indexing' });
  const ready = await seedQaQuestion(db, {
    reportId: qaReport.reportId,
    question: `${LONG_TOKEN} 매출액과 원재료 가격은 어떻게 달라졌나요?`,
    status: 'ready',
    droppedStatements: 1,
    statements: [
      {
        text: `매출액은 1,234억원입니다. ${LONG_TOKEN}`,
        citations: [{ paraId: 'p00001', quote: '매출액은 1,234억원' }],
      },
      {
        text: '니켈 가격은 톤당 2만 달러였습니다.',
        numberWarning: true,
        citations: [{ paraId: 'p00002', quote: '니켈의 가격은 톤당 1만 6천 달러' }],
      },
    ],
  });
  const noEvidence = await seedQaQuestion(db, {
    reportId: qaReport.reportId,
    question: '임원 보수 한도는 얼마인가요?',
    status: 'no_evidence',
    errorClass: 'model_no_evidence',
  });
  const failed = await seedQaQuestion(db, {
    reportId: qaReport.reportId,
    question: '배당 계획은 무엇인가요?',
    status: 'failed',
    errorClass: 'embedding_unavailable',
    inputTokens: QA_ADMIN_INPUT_TOKENS,
  });
  const pending = await seedQaQuestion(db, {
    reportId: qaReport.reportId,
    question: '설비 투자 계획을 알려 주세요.',
    status: 'queued',
  });

  const citationId = s.citationIds[0]![0]!;
  return {
    rceptNo,
    citationId,
    detailAlertId,
    qa: {
      reportRceptNo: qaReport.rceptNo,
      readyId: ready.questionId,
      noEvidenceId: noEvidence.questionId,
      failedId: failed.questionId,
      pendingId: pending.questionId,
      citationIds: ready.citationIds.flat(),
    },
    pages: [
      { name: '알림함', path: '/', audiences: ['visitor', 'admin'], ready: 'main h1' },
      { name: '피드', path: '/feed', audiences: ['visitor', 'admin'], ready: 'main h1' },
      {
        name: '공시 상세',
        path: `/filings/${rceptNo}`,
        audiences: ['visitor', 'admin'],
        ready: 'main h1',
        marksReadOnView: true,
      },
      {
        name: '원문 뷰어(인용)',
        path: `/filings/${rceptNo}/source?cite=${citationId}`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="source-viewer"]',
      },
      { name: '설정', path: '/settings', audiences: ['visitor', 'admin'], ready: 'main h1' },
      { name: '상태', path: '/status', audiences: ['visitor', 'admin'], ready: 'main h1' },
      { name: '로그인', path: '/login', audiences: ['visitor'], ready: 'main h1, form' },
      { name: 'Q&A 이력', path: '/qa', audiences: ['visitor', 'admin'], ready: 'main h1' },
      {
        name: 'Q&A 답변',
        path: `/qa/${ready.questionId}`,
        audiences: ['visitor', 'admin'],
        ready: 'main h1',
      },
      {
        name: 'Q&A 근거 없음',
        path: `/qa/${noEvidence.questionId}`,
        audiences: ['visitor', 'admin'],
        ready: 'main h1',
      },
      {
        name: 'Q&A 실패',
        path: `/qa/${failed.questionId}`,
        audiences: ['visitor', 'admin'],
        ready: 'main h1',
      },
      {
        name: 'Q&A 생성 중',
        path: `/qa/${pending.questionId}`,
        audiences: ['visitor', 'admin'],
        ready: 'main h1',
      },
      // P3-M2: 재무 비교 — 빈 선택, 깨끗한 두 회사(연결·원화), 기준 혼합 + 외화, 잘못된 입력
      {
        name: '재무 비교 (빈 선택)',
        path: '/compare',
        audiences: ['visitor', 'admin'],
        ready: 'main h1',
      },
      {
        name: '재무 비교 (두 회사)',
        path: `/compare?a=${C.LNF.code}&b=${C.POSCO.code}`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="compare-table"]',
      },
      {
        name: '재무 비교 (기준 혼합·외화·금융업)',
        path: `/compare?a=${C.ECO_BM.code}&b=${C.USD.code}&unit=won`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="compare-table"]',
      },
      {
        name: '재무 비교 (금융업·자본잠식·전환)',
        path: `/compare?a=${C.FIN.code}&b=${C.NEG.code}&unit=mil`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="compare-table"]',
      },
      // P3-M4: 추세 차트 상태 — 비율 지표, 통화 혼합 안내, 음수 지표, 값 없음
      {
        name: '재무 비교 (차트: 부채비율)',
        path: `/compare?a=${C.LNF.code}&b=${C.POSCO.code}&metric=debt_ratio`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="compare-chart-svg"]',
      },
      {
        name: '재무 비교 (차트: 통화 혼합 안내)',
        path: `/compare?a=${C.ECO_BM.code}&b=${C.USD.code}`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="compare-chart"][data-state="currency_mixed"]',
      },
      {
        name: '재무 비교 (차트: 음수·값 없음)',
        path: `/compare?a=${C.NEG.code}&b=${C.FIN.code}&metric=total_equity`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="compare-chart-svg"]',
      },
      {
        name: '재무 비교 (잘못된 입력)',
        path: `/compare?a=abc&b=99999999&unit=zz&basis=zz`,
        audiences: ['visitor', 'admin'],
        ready: 'main h1',
      },
      // P3-M3: 전체 재무제표 비교 — 빈 선택, 두 회사(재무상태표), 손익계산서 + 기준 혼합, 외화·원 단위, 자료 없음·조회 실패, 잘못된 입력
      {
        name: '전체 재무제표 (빈 선택)',
        path: '/compare/statements',
        audiences: ['visitor', 'admin'],
        ready: 'main h1',
      },
      {
        name: '전체 재무제표 (두 회사)',
        path: `/compare/statements?a=${F.A.code}&b=${F.B.code}`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="full-table"]',
      },
      {
        name: '전체 재무제표 (손익계산서·기준 혼합)',
        path: `/compare/statements?a=${F.ECO.code}&b=${F.A.code}&sj=pl&unit=won`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="full-table"]',
      },
      {
        name: '전체 재무제표 (외화·현금흐름표)',
        path: `/compare/statements?a=${F.A.code}&b=${F.USD.code}&sj=cf&unit=mil`,
        audiences: ['visitor', 'admin'],
        ready: 'main h1',
      },
      {
        name: '전체 재무제표 (자료 없음·조회 실패)',
        path: `/compare/statements?a=${F.NODATA.code}&b=${F.FAILED.code}`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="full-no-table"]',
      },
      {
        name: '전체 재무제표 (잘못된 입력)',
        path: '/compare/statements?a=abc&b=99999999&year=zz&sj=zz&unit=zz&basis=zz',
        audiences: ['visitor', 'admin'],
        ready: 'main h1',
      },
      // P4-M2: 지분 현황 — 목록(관심 회사 + 이전 관심 회사), 상세(전 구획·실패 항목), 상세(자료 없음), 잘못된 코드
      {
        name: '지분 현황',
        path: '/ownership',
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="ownership-overview-table"]',
        suite: 'ownership',
      },
      {
        name: '지분 상세 (전 구획)',
        path: `/ownership/${O.FULL.code}`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="ownership-large-section"]',
        suite: 'ownership',
      },
      // P4-M3: 추세 차트(두 점 + 빈 칸 연도)가 있는 상세
      {
        name: '지분 상세 (추세 차트)',
        path: `/ownership/${O.CHART.code}`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="ownership-chart-svg"]',
        suite: 'ownership',
      },
      {
        name: '지분 상세 (자료 없음)',
        path: `/ownership/${O.EMPTY.code}`,
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="ownership-no-data"]',
        suite: 'ownership',
      },
      {
        name: '지분 상세 (잘못된 코드)',
        path: '/ownership/abc',
        audiences: ['visitor', 'admin'],
        ready: '[data-testid="ownership-detail-notice"]',
        suite: 'ownership',
      },
      {
        name: '404',
        path: '/filings/99999999999999',
        audiences: ['visitor', 'admin'],
        ready: 'main',
      },
    ],
  };
}

export function matrixCells(pages: MatrixPage[]): Array<{ page: MatrixPage; audience: Audience }> {
  return pages.flatMap((page) => page.audiences.map((audience) => ({ page, audience })));
}

/** 점검 묶음으로 화면을 나눈다 (suite 가 없으면 기본 묶음) */
export function pagesOfSuite(pages: MatrixPage[], suite: 'ownership' | undefined): MatrixPage[] {
  return pages.filter((p) => p.suite === suite);
}
