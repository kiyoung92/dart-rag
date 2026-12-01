// 스파이크 S2 (G4, G5, G6, G14): list.json 동작 확인.
//  A. 데모 6개사 365일 공시 목록 → report_nm 종류, 대괄호 접두어, rm 값 (G4)
//  B. 제3자 '주식등의대량보유상황보고서' 가 발행회사 corp_code 로 조회되는지 (G5)
//     → corp_code 없는 pblntf_ty=D 조회 결과와 비교
//  C. 같은 페이지 1을 두 번 조회해 정렬 안정성 확인 (G14)
//  D. corp_code 없이 pblntf_ty=B 를 3개월 창으로 12개월 수집 → 알림 대상 report_nm 40개 이상 확보 (AC10 픽스처용)
//  G6(색인 지연)은 rcept_dt 와 조회 시각 차이로 간접 기록한다.
// 사용법: pnpm spike:list [--corp=00000000 ...] [--days=365] [--max-pages=20] [--skip-harvest]
//   --corp 미지정 시 spikes-output/s1-corpcode/summary.json 의 시드 corp_code 를 사용한다.
// 출력: spikes-output/s2-list/*.json

import path from 'node:path';
import {
  addKstDays,
  argInt,
  dartGet,
  fatal,
  finish,
  log,
  OUTPUT_ROOT,
  parseArgs,
  readJsonIfExists,
  requireOpenDartKey,
  toCompactDate,
  toKstDate,
  tryParseJson,
  writeJson,
} from './lib';

const SPIKE = 's2-list';
const PAGE_COUNT = 100;
/** corp_code 없는 조회의 기간 제한(3개월)을 넘지 않도록 89일 창 사용 */
const NO_CORP_WINDOW_DAYS = 89;

interface ListItem {
  corp_cls: string;
  corp_name: string;
  corp_code: string;
  stock_code: string;
  report_nm: string;
  rcept_no: string;
  flr_nm: string;
  rcept_dt: string;
  rm: string;
}

interface ListResponse {
  status: string;
  message: string;
  page_no?: number;
  page_count?: number;
  total_count?: number;
  total_page?: number;
  list?: ListItem[];
}

interface PageLog {
  label: string;
  page: number;
  status: string;
  message: string;
  totalCount?: number;
  totalPage?: number;
  items: number;
}

const pageLogs: PageLog[] = [];

async function fetchPage(
  key: string,
  label: string,
  params: Record<string, string | number | undefined>,
  page: number,
): Promise<ListResponse> {
  const res = await dartGet(SPIKE, key, 'list.json', {
    ...params,
    page_no: page,
    page_count: PAGE_COUNT,
  });
  const json = tryParseJson<ListResponse>(res.bytes);
  if (!json)
    fatal(`list.json 응답을 JSON 으로 해석하지 못했습니다 (HTTP ${res.httpStatus}, ${label}).`);
  pageLogs.push({
    label,
    page,
    status: json.status,
    message: json.message,
    totalCount: json.total_count,
    totalPage: json.total_page,
    items: json.list?.length ?? 0,
  });
  // 인증키 오류·한도 초과는 즉시 중단
  if (['010', '011', '012', '020', '901'].includes(json.status)) {
    fatal(`OpenDART 상태 ${json.status}: ${json.message} — 스파이크를 중단합니다.`);
  }
  return json;
}

/** 모든 페이지 수집 (maxPages 상한). total_count 변화도 기록 */
async function fetchAll(
  key: string,
  label: string,
  params: Record<string, string | number | undefined>,
  maxPages: number,
) {
  const items: ListItem[] = [];
  const first = await fetchPage(key, label, params, 1);
  items.push(...(first.list ?? []));
  const totalPage = first.total_page ?? 1;
  const totalCounts = new Set<number>([first.total_count ?? 0]);
  const pages = Math.min(totalPage, maxPages);
  for (let p = 2; p <= pages; p++) {
    const r = await fetchPage(key, label, params, p);
    if (r.total_count !== undefined) totalCounts.add(r.total_count);
    items.push(...(r.list ?? []));
  }
  return {
    status: first.status,
    message: first.message,
    totalCount: first.total_count ?? 0,
    totalPage,
    fetchedPages: first.status === '000' ? pages : 0,
    truncated: totalPage > maxPages,
    totalCountChangedDuringPaging: totalCounts.size > 1,
    items,
  };
}

const PREFIX_RE = /^\s*((?:\[[^\]]*\]\s*)+)/;

function analyze(items: ListItem[]) {
  const reportNames = new Map<string, number>();
  const prefixes = new Map<string, number>();
  const rmValues = new Map<string, number>();
  const baseNames = new Map<string, number>();
  for (const it of items) {
    reportNames.set(it.report_nm, (reportNames.get(it.report_nm) ?? 0) + 1);
    rmValues.set(it.rm ?? '', (rmValues.get(it.rm ?? '') ?? 0) + 1);
    const m = PREFIX_RE.exec(it.report_nm);
    if (m)
      for (const p of m[1]!.match(/\[[^\]]*\]/g) ?? []) prefixes.set(p, (prefixes.get(p) ?? 0) + 1);
    const base = it.report_nm.replace(PREFIX_RE, '').trim();
    baseNames.set(base, (baseNames.get(base) ?? 0) + 1);
  }
  const sorted = (m: Map<string, number>) => Object.fromEntries([...m].sort((a, b) => b[1] - a[1]));
  return {
    items: items.length,
    distinctReportNm: reportNames.size,
    reportNm: sorted(reportNames),
    baseReportNm: sorted(baseNames),
    prefixes: sorted(prefixes),
    rm: sorted(rmValues),
  };
}

async function main(): Promise<void> {
  const args = parseArgs();
  const key = requireOpenDartKey();
  const days = argInt(args, 'days', 365);
  const maxPages = argInt(args, 'max-pages', 20);
  const today = toKstDate(new Date());

  // 대상 회사
  let corps: Array<{ name: string; corpCode: string }> = (args.get('corp') ?? []).map((c) => ({
    name: c,
    corpCode: c,
  }));
  if (corps.length === 0) {
    const s1 = readJsonIfExists<{ seed: Array<{ name: string; corpCode: string | null }> }>(
      path.join(OUTPUT_ROOT, 's1-corpcode', 'summary.json'),
    );
    corps = (s1?.seed ?? [])
      .filter((s) => s.corpCode)
      .map((s) => ({ name: s.name, corpCode: s.corpCode! }));
  }
  if (corps.length === 0)
    fatal(
      '대상 corp_code 가 없습니다. 먼저 `pnpm spike:corpcode` 를 실행하거나 --corp=XXXXXXXX 를 지정하세요.',
    );
  for (const c of corps) if (!/^\d{8}$/.test(c.corpCode)) fatal(`잘못된 corp_code: ${c.corpCode}`);

  // A. 회사별 365일
  const perCompany: Record<string, unknown> = {};
  const allCompanyItems: ListItem[] = [];
  const bgn = toCompactDate(addKstDays(today, -days));
  const end = toCompactDate(today);
  for (const c of corps) {
    log(`[S2-A] ${c.name} (${c.corpCode}) ${bgn}~${end}`);
    const r = await fetchAll(
      key,
      `company:${c.corpCode}`,
      { corp_code: c.corpCode, bgn_de: bgn, end_de: end },
      maxPages,
    );
    allCompanyItems.push(...r.items);
    writeJson(SPIKE, `company-${c.corpCode}.json`, r);
    perCompany[c.corpCode] = {
      name: c.name,
      status: r.status,
      totalCount: r.totalCount,
      truncated: r.truncated,
      ...analyze(r.items),
    };
  }
  writeJson(SPIKE, 'A-company-analysis.json', {
    range: { bgn, end },
    all: analyze(allCompanyItems),
    perCompany,
  });

  // B. 대량보유 보고서가 발행회사 corp_code 아래에 나타나는지
  const companyCodes = new Set(corps.map((c) => c.corpCode));
  const companyNames = new Set(corps.map((c) => c.name));
  const majorUnderIssuer = allCompanyItems.filter((it) => it.report_nm.includes('대량보유'));
  const bBgn = toCompactDate(addKstDays(today, -NO_CORP_WINDOW_DAYS));
  log(`[S2-B] pblntf_ty=D (corp_code 없음) ${bBgn}~${end}`);
  const dAll = await fetchAll(
    key,
    'noCorp:D',
    { pblntf_ty: 'D', bgn_de: bBgn, end_de: end },
    maxPages,
  );
  writeJson(SPIKE, 'B-pblntf-D-raw.json', dAll);
  const dRelated = dAll.items.filter(
    (it) =>
      companyCodes.has(it.corp_code) ||
      companyNames.has(it.corp_name) ||
      corps.some((c) => it.report_nm.includes(c.name)),
  );
  writeJson(SPIKE, 'B-major-holdings.json', {
    note: '발행회사 corp_code 조회 결과 중 대량보유 보고서 vs corp_code 없는 D 조회 중 데모 회사 관련 건',
    underIssuerCorpCode: majorUnderIssuer.map((it) => ({
      rcept_no: it.rcept_no,
      corp_code: it.corp_code,
      corp_name: it.corp_name,
      flr_nm: it.flr_nm,
      report_nm: it.report_nm,
      rcept_dt: it.rcept_dt,
      filerDiffersFromCorp: it.flr_nm !== it.corp_name,
    })),
    noCorpDQuery: {
      totalCount: dAll.totalCount,
      fetched: dAll.items.length,
      truncated: dAll.truncated,
      corpCodeEqualsFilerSample: dAll.items.slice(0, 30).map((it) => ({
        corp_code: it.corp_code,
        corp_name: it.corp_name,
        flr_nm: it.flr_nm,
        report_nm: it.report_nm,
      })),
      relatedToDemoCompanies: dRelated,
    },
  });

  // C. 정렬 안정성: 같은 조회의 페이지 1을 두 번
  const cParams = { pblntf_ty: 'B', bgn_de: toCompactDate(addKstDays(today, -7)), end_de: end };
  log('[S2-C] 정렬 안정성 확인 (페이지 1 두 번)');
  const p1a = await fetchPage(key, 'stability:1a', cParams, 1);
  const p1b = await fetchPage(key, 'stability:1b', cParams, 1);
  const orderA = (p1a.list ?? []).map((i) => i.rcept_no);
  const orderB = (p1b.list ?? []).map((i) => i.rcept_no);
  const sortCheck = orderA.every(
    (r, i) => i === 0 || p1a.list![i - 1]!.rcept_dt >= p1a.list![i]!.rcept_dt,
  );
  writeJson(SPIKE, 'C-sort-stability.json', {
    params: cParams,
    sameOrder: JSON.stringify(orderA) === JSON.stringify(orderB),
    sameSet: orderA.length === orderB.length && orderA.every((r) => orderB.includes(r)),
    rceptDtDescending: sortCheck,
    totalCountA: p1a.total_count,
    totalCountB: p1b.total_count,
    orderA,
    orderB,
    // G6 간접 지표: 최신 항목의 접수일과 조회 시각
    newest: p1a.list?.[0]
      ? {
          rcept_no: p1a.list[0].rcept_no,
          rcept_dt: p1a.list[0].rcept_dt,
          observedAt: new Date().toISOString(),
        }
      : null,
  });

  // D. 알림 카테고리 report_nm 수집 (pblntf_ty=B, 3개월 창 × 4)
  if (args.get('skip-harvest')?.at(-1) !== 'true') {
    const harvested: ListItem[] = [];
    const windows: Array<{
      bgn: string;
      end: string;
      totalCount: number;
      fetched: number;
      truncated: boolean;
    }> = [];
    let windowEnd = today;
    while (windows.length < Math.ceil(365 / (NO_CORP_WINDOW_DAYS + 1))) {
      const windowBgn = addKstDays(windowEnd, -NO_CORP_WINDOW_DAYS);
      log(`[S2-D] pblntf_ty=B ${windowBgn}~${windowEnd}`);
      const r = await fetchAll(
        key,
        `harvest:B:${windowBgn}`,
        { pblntf_ty: 'B', bgn_de: toCompactDate(windowBgn), end_de: toCompactDate(windowEnd) },
        maxPages,
      );
      harvested.push(...r.items);
      windows.push({
        bgn: windowBgn,
        end: windowEnd,
        totalCount: r.totalCount,
        fetched: r.items.length,
        truncated: r.truncated,
      });
      windowEnd = addKstDays(windowBgn, -1);
    }
    const analysis = analyze(harvested);
    writeJson(SPIKE, 'D-harvest-B.json', { windows, ...analysis });
    // 픽스처 큐레이션용: report_nm 별 예시 1건 (사람이 라벨링해야 함)
    const examples = new Map<string, ListItem>();
    for (const it of [...harvested, ...allCompanyItems])
      if (!examples.has(it.report_nm)) examples.set(it.report_nm, it);
    writeJson(
      SPIKE,
      'D-report-name-examples.json',
      [...examples.values()].map((it) => ({
        report_nm: it.report_nm,
        rcept_no: it.rcept_no,
        corp_name: it.corp_name,
        rcept_dt: it.rcept_dt,
        rm: it.rm,
      })),
    );
    log(`[S2-D] 고유 report_nm ${analysis.distinctReportNm}개`);
  }

  const file = writeJson(SPIKE, 'summary.json', {
    generatedAt: new Date().toISOString(),
    today,
    corps,
    pages: pageLogs,
  });
  finish(SPIKE, file);
}

main().catch((err: unknown) => fatal(err instanceof Error ? err.message : String(err)));
