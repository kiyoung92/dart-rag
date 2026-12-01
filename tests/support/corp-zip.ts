// corpCode.xml ZIP 합성 헬퍼 (키 없는 테스트 픽스처). 실제 OpenDART 응답과 같은 구조:
// ZIP 안의 단일 엔트리 CORPCODE.xml, 루트 <result>, 반복 <list>(corp_code, corp_name, corp_eng_name, stock_code, modify_date).
import { strToU8, zipSync } from 'fflate';

export interface CorpFixtureRow {
  corpCode: string;
  corpName: string;
  corpEngName?: string;
  /** 비상장사는 ' ' (공백 1칸, 실제 응답 형식). 생략하면 공백 1칸 */
  stockCode?: string;
  /** YYYYMMDD. 생략하면 20240102 */
  modifyDate?: string;
}

const esc = (v: string) =>
  v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function buildCorpCodeXml(rows: readonly CorpFixtureRow[]): string {
  const body = rows
    .map(
      (r) =>
        `  <list>\n` +
        `    <corp_code>${r.corpCode}</corp_code>\n` +
        `    <corp_name>${esc(r.corpName)}</corp_name>\n` +
        `    <corp_eng_name>${esc(r.corpEngName ?? '')}</corp_eng_name>\n` +
        `    <stock_code>${r.stockCode ?? ' '}</stock_code>\n` +
        `    <modify_date>${r.modifyDate ?? '20240102'}</modify_date>\n` +
        `  </list>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<result>\n${body}\n</result>\n`;
}

/** corpCode ZIP 바이트 생성 (기본 엔트리 이름 CORPCODE.xml) */
export function buildCorpCodeZip(
  rows: readonly CorpFixtureRow[],
  options: { entryName?: string; level?: 0 | 1 | 6 | 9 } = {},
): Uint8Array {
  const xml = buildCorpCodeXml(rows);
  return zipSync(
    { [options.entryName ?? 'CORPCODE.xml']: strToU8(xml) },
    { level: options.level ?? 6, mtime: new Date('2024-01-02T00:00:00Z') },
  );
}

/** 8자리 corp_code 생성 */
export const corpCodeOf = (n: number) => String(n).padStart(8, '0');

/** 데모 시드 6개(스파이크 S1 에서 확인한 실제 corp_code) + 함정 데이터가 섞인 소형 마스터 */
export const DEMO_CORP_CODES = {
  our: { name: '엘앤에프', code: '00398701', stock: '066970' },
  peers: [
    { name: '에코프로비엠', code: '01160363', stock: '247540' },
    { name: '포스코퓨처엠', code: '00155276', stock: '003670' },
    { name: '코스모신소재', code: '00129989', stock: '005070' },
    { name: '에코프로', code: '00536541', stock: '086520' },
    { name: 'LG화학', code: '00356361', stock: '051910' },
  ],
} as const;

export function demoMasterRows(): CorpFixtureRow[] {
  const rows: CorpFixtureRow[] = [
    {
      corpCode: DEMO_CORP_CODES.our.code,
      corpName: DEMO_CORP_CODES.our.name,
      stockCode: DEMO_CORP_CODES.our.stock,
    },
    ...DEMO_CORP_CODES.peers.map((p) => ({
      corpCode: p.code,
      corpName: p.name,
      stockCode: p.stock,
    })),
    // 함정: 같은 이름의 비상장사(상장사만 정확 일치로 해석해야 함), 이름이 비슷한 상장사
    { corpCode: '00000111', corpName: '엘앤에프' },
    { corpCode: '00000112', corpName: '엘앤에프플러스', stockCode: '999991' },
    { corpCode: '00000113', corpName: '에코프로에이치엔', stockCode: '383310' },
    { corpCode: '00000114', corpName: 'LG화학우', stockCode: '051915' },
  ];
  return rows;
}
