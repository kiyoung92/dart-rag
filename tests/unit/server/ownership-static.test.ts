// P4-M2 (P4-10, P4-9, ADR-047, ADR-121): 지분 현황 화면·읽기 모델은 DB 읽기만 한다.
// - 새 웹 파일은 core/ownership·core/opendart 등 워커 모듈을 import 하지 않고, fetch·쓰기 SQL·dangerouslySetInnerHTML 이 없다
// - 읽기 모델은 읽기 전용 REPEATABLE READ 트랜잭션이고 관리자 진단 열·raw·content_sha256 을 선택하지 않는다
// - 포맷터·뷰 모델은 서버 모듈을 import 하지 않고 Number/parseFloat/toFixed/Math.* 를 쓰지 않는다 (2^53 초과)
// - 클라이언트 컴포넌트는 버튼·폴러 둘뿐이고, 관리자 버튼은 서버 컴포넌트가 showRefreshButton 일 때만 렌더링한다
// - 실제 파일이 웹 경계 ESLint 규칙을 통과한다
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../..');

function listTs(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return listTs(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

const rel = (f: string) => path.relative(ROOT, f);
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const read = (f: string) => strip(readFileSync(f, 'utf8'));

const UI_FILES = [
  ...listTs(path.join(ROOT, 'src/app/ownership')),
  ...listTs(path.join(ROOT, 'src/components/ownership')),
];
const LIB_FILES = [
  path.join(ROOT, 'src/lib/ownership-format.ts'),
  path.join(ROOT, 'src/lib/ownership-view.ts'),
  // P4-M3: 추세 차트 뷰 모델과 CSV 빌더도 같은 isomorphic·Number 금지 규칙을 따른다
  path.join(ROOT, 'src/lib/ownership-chart.ts'),
  path.join(ROOT, 'src/lib/ownership-csv.ts'),
];
const QUERY_FILE = path.join(ROOT, 'src/server/queries/ownership.ts');
// P4-M3: 공개 CSV 내보내기 라우트도 DB 읽기만 한다 (P4-27)
const EXPORT_ROUTE_FILE = path.join(ROOT, 'src/app/api/ownership/export/route.ts');
const FILES = [...UI_FILES, ...LIB_FILES, QUERY_FILE, EXPORT_ROUTE_FILE];

describe('지분 현황 웹 모듈 정적 가드 (P4-10)', () => {
  it('대상 파일이 모두 수집되었다 (검사가 비어 있지 않다)', () => {
    expect(FILES.map(rel)).toEqual(
      expect.arrayContaining([
        'src/app/ownership/page.tsx',
        'src/app/ownership/[corpCode]/page.tsx',
        'src/components/ownership/cells.tsx',
        'src/components/ownership/OwnershipOverviewTable.tsx',
        'src/components/ownership/MajorHolderSection.tsx',
        'src/components/ownership/LargeHoldingSection.tsx',
        'src/components/ownership/ShareTotalSection.tsx',
        'src/components/ownership/OwnershipRefreshButton.tsx',
        'src/components/ownership/OwnershipPoller.tsx',
        'src/components/ownership/OwnershipTrendChart.tsx',
        'src/lib/ownership-format.ts',
        'src/lib/ownership-view.ts',
        'src/lib/ownership-chart.ts',
        'src/lib/ownership-csv.ts',
        'src/server/queries/ownership.ts',
        'src/app/api/ownership/export/route.ts',
      ]),
    );
    for (const f of FILES) expect(read(f).length, rel(f)).toBeGreaterThan(100);
  });

  it('워커 전용 모듈(core/ownership, core/opendart, core/llm, worker 등)과 외부 SDK 를 import 하지 않는다 (정적·동적·상대 경로)', () => {
    const pattern =
      /(['"`])[^'"`\n]*(?:core\/(?:ownership|financials|opendart|qa|summaries|notifications|ingestion|documents|llm)|\.\.\/(?:ownership|financials|opendart)|worker\/|@anthropic-ai|openai)(?:\/[^'"`\n]*)?\1/;
    expect(FILES.filter((f) => pattern.test(read(f))).map(rel)).toEqual([]);
  });

  it('fetch 호출 계열이 없다 (서버·클라이언트 모두). 관리자 버튼은 apiRequest 로 같은 출처 API 만 부른다', () => {
    for (const f of FILES) {
      expect(read(f), rel(f)).not.toMatch(/\bfetch\s*\(/);
      expect(read(f), rel(f)).not.toMatch(/\b(XMLHttpRequest|WebSocket|EventSource)\b/);
    }
    const button = read(path.join(ROOT, 'src/components/ownership/OwnershipRefreshButton.tsx'));
    expect(button).toMatch(/apiRequest/);
    expect(button).toContain("'/api/admin/ownership/refresh'");
  });

  it('OpenDART 도메인·인증키·외부 서비스 비밀 변수 참조가 없다', () => {
    const pattern =
      /(opendart\.fss\.or\.kr|crtfc_key|OPENDART_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|SLACK_WEBHOOK_URL|hooks\.slack\.com)/;
    expect(FILES.filter((f) => pattern.test(read(f))).map(rel)).toEqual([]);
  });

  it('쓰기 SQL(INSERT/UPDATE/DELETE/TRUNCATE/ALTER/DROP/CREATE)과 drizzle 쓰기 호출이 없다', () => {
    const sqlWrite =
      /\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|TRUNCATE|ALTER\s+TABLE|DROP\s+(TABLE|INDEX)|CREATE\s+(TABLE|INDEX))\b/i;
    const drizzleWrite = /\.(insert|update|delete)\s*\(/;
    const offenders = FILES.filter((f) => {
      const code = read(f);
      return sqlWrite.test(code) || drizzleWrite.test(code);
    }).map(rel);
    expect(offenders).toEqual([]);
  });

  it('작업 등록(enqueueJob)·원장·LLM 호출 기록 모듈을 참조하지 않는다 (방문자 읽기는 작업을 만들지 않는다)', () => {
    const pattern =
      /\b(enqueueJob|enqueueOwnership|api_call_ledger|apiCallLedger|llm_call|llmCall|admin_audit_log)\b/;
    expect(FILES.filter((f) => pattern.test(read(f))).map(rel)).toEqual([]);
  });

  it('UI 는 dangerouslySetInnerHTML·innerHTML 을 쓰지 않는다 (보고자·주주 이름·사유는 텍스트 노드)', () => {
    expect(
      UI_FILES.filter((f) => /dangerouslySetInnerHTML|\.innerHTML\b/.test(read(f))).map(rel),
    ).toEqual([]);
  });

  it('인라인 style 속성·<style> 태그가 없다 (CSP style-src nonce)', () => {
    expect(
      UI_FILES.filter((f) => /\bstyle\s*=|<style\b|\bstyle\s*:\s*\{/.test(read(f))).map(rel),
    ).toEqual([]);
  });
});

describe('읽기 모델 getOwnershipOverview / getOwnershipDetail (ADR-047, ADR-099)', () => {
  const code = read(QUERY_FILE);

  it('server-only 이고 읽기 전용 REPEATABLE READ 트랜잭션이다', () => {
    expect(code).toMatch(/import\s+['"]server-only['"]/);
    expect(code).toContain("isolationLevel: 'repeatable read'");
    expect(code).toContain("accessMode: 'read only'");
  });

  it('관리자 진단 열(last_error_class·last_dart_status·consecutive_failures)과 원본(raw·content_sha256)을 선택하지 않는다', () => {
    expect(code).not.toMatch(/last_error_class|lastErrorClass/);
    expect(code).not.toMatch(/last_dart_status|lastDartStatus/);
    expect(code).not.toMatch(/consecutive_failures|consecutiveFailures/);
    expect(code).not.toMatch(/\braw\b/);
    expect(code).not.toMatch(/content_sha256|contentSha256/);
    expect(code).not.toMatch(/\bSELECT\s+\*|\.\*\s*FROM/i);
  });

  it('지분 표만 읽고 응답 원본·다른 도메인 원본 테이블은 읽지 않는다', () => {
    expect(code).not.toMatch(/fin_raw_statement|finRawStatement|\bfin_full_statement\b/);
    for (const t of [
      'own_period_report',
      'own_holder',
      'own_major_holding',
      'own_filing_meta',
      'own_source_state',
    ]) {
      expect(code, t).toContain(t);
    }
  });

  it('정정으로 대체된 대량보유 행·D001 행은 superseded_at IS NULL 로 걸러 읽고, 대량보유에 있는 접수번호는 D001 에서 뺀다 (ADR-120)', () => {
    expect(code).toMatch(/superseded_at IS NULL/);
    expect(code).toMatch(/m\.superseded_at IS NULL/);
    expect(code).toMatch(/NOT EXISTS\s*\(\s*SELECT 1 FROM own_major_holding h/);
  });

  it('주식 수·지분율은 ::text 로 읽고 합산·형변환(SUM/Number)을 하지 않는다 (ADR-121)', () => {
    expect(code).toMatch(/stkqy::text/);
    expect(code).toMatch(/stkrt::text/);
    expect(code).toMatch(/trmend_posesn_stock_qota_rt::text/);
    expect(code).not.toMatch(/\bsum\s*\(/i);
    expect(code).not.toMatch(/\bavg\s*\(/i);
    expect(code).not.toMatch(/parseFloat|toFixed|Math\./);
  });

  it('조회는 PK 접두(corp_code), jobs 활성 조건(status in queued/running), 잘못된 코드는 조회 전에 invalid 로 끝낸다', () => {
    expect(code).toMatch(/dedupe_key = ANY/);
    expect(code).toMatch(/status IN \('queued', 'running'\)/);
    expect(code).toMatch(/if \(!isCorpCode\(corpCode\)\) return \{ kind: 'invalid' \}/);
    // 목록 제한: 이전 관심 회사와 타임라인은 LIMIT 으로 막는다
    expect(code).toMatch(/LIMIT \$\{OWNERSHIP_FORMER_LIMIT\}/);
    expect(code).toMatch(/LIMIT \$\{ROW_FETCH_LIMIT\}/);
  });
});

describe('포맷터·뷰 모델은 isomorphic 이고 값을 Number 로 바꾸지 않는다 (ADR-121)', () => {
  it('서버 모듈·Node 전용 API 를 import 하지 않는다', () => {
    for (const f of LIB_FILES) {
      const c = read(f);
      expect(c, rel(f)).not.toMatch(
        /from\s+['"](?:@\/server|@\/db|@\/core|\.\.\/server|server-only|node:|pg|drizzle-orm)/,
      );
      expect(c, rel(f)).not.toMatch(/\bprocess\.env\b/);
    }
  });

  it('parseFloat/parseInt/Number()/toFixed/Math.* 를 쓰지 않는다 (2^53 초과 값)', () => {
    for (const f of LIB_FILES) {
      const c = read(f);
      expect(c, rel(f)).not.toMatch(/\bparseFloat\s*\(/);
      expect(c, rel(f)).not.toMatch(/\bparseInt\s*\(/);
      expect(c, rel(f)).not.toMatch(/(?<![\w.])Number\s*\(/);
      expect(c, rel(f)).not.toMatch(/\.toFixed\s*\(/);
      expect(c, rel(f)).not.toMatch(/Math\.(round|floor|ceil|trunc|abs|max|min)\s*\(/);
    }
  });

  it('뷰 모델에는 bigint 리터럴·BigInt 가 새어 나오지 않는다 (RSC 경계에는 문자열만)', () => {
    const view = read(path.join(ROOT, 'src/lib/ownership-view.ts'));
    expect(view).not.toMatch(/\bBigInt\s*\(/);
    expect(view).not.toMatch(/\b\d+n\b/);
  });
});

describe('관리자 컨트롤은 서버가 정할 때만 렌더링된다 (P4-9)', () => {
  const read2 = (r: string) => readFileSync(path.join(ROOT, r), 'utf8');

  it("'use client' 컴포넌트는 버튼과 폴러 둘뿐이다 (나머지는 서버 컴포넌트)", () => {
    const clients = UI_FILES.filter((f) => /^['"]use client['"]/.test(readFileSync(f, 'utf8'))).map(
      (f) => path.basename(f),
    );
    expect(clients.sort()).toEqual(['OwnershipPoller.tsx', 'OwnershipRefreshButton.tsx']);
  });

  it('갱신 버튼은 상세 페이지에서만, header.showRefreshButton 조건으로만 렌더링한다', () => {
    const importers = UI_FILES.filter((f) => /OwnershipRefreshButton/.test(read(f))).map(rel);
    expect(importers.sort()).toEqual([
      'src/app/ownership/[corpCode]/page.tsx',
      'src/components/ownership/OwnershipRefreshButton.tsx',
    ]);
    const page = read(path.join(ROOT, 'src/app/ownership/[corpCode]/page.tsx'));
    expect(page).toMatch(
      /header\.showRefreshButton\s*\?\s*\(\s*<div[^>]*>\s*<OwnershipRefreshButton/,
    );
    // 관리자 여부는 서버 세션으로만 정한다
    expect(page).toMatch(/getSession\(\)\.catch\(\(\) => \(\{ isAdmin: false \}\)\)/);
    expect(page).toMatch(/isAdmin: session\.isAdmin/);
  });

  it('목록 화면에는 관리자 컨트롤·API 경로가 없다', () => {
    const page = read(path.join(ROOT, 'src/app/ownership/page.tsx'));
    expect(page).not.toMatch(/OwnershipRefreshButton|\/api\/admin|ResultDialog/);
    const table = read(path.join(ROOT, 'src/components/ownership/OwnershipOverviewTable.tsx'));
    expect(table).not.toMatch(/OwnershipRefreshButton|\/api\/admin|ResultDialog|<button/);
  });

  it('잘못된 코드·없는 회사는 notFound·throw·ResultDialog 없이 인라인 안내로 끝낸다 (상태 200, ADR-096)', () => {
    const page = read(path.join(ROOT, 'src/app/ownership/[corpCode]/page.tsx'));
    expect(page).not.toMatch(/\bnotFound\s*\(/);
    expect(page).not.toMatch(/\bthrow\b/);
    expect(page).not.toMatch(/ResultDialog/);
    expect(page).toContain('data-testid="ownership-detail-notice"');
  });

  it('페이지 메타데이터 제목이 있다', () => {
    expect(read2('src/app/ownership/page.tsx')).toMatch(/export const metadata/);
    expect(read2('src/app/ownership/[corpCode]/page.tsx')).toMatch(/export const metadata/);
  });

  it('클라이언트 컴포넌트에는 스칼라 props 만 넘긴다 (DTO·뷰 객체를 넘기지 않는다)', () => {
    const page = read(path.join(ROOT, 'src/app/ownership/[corpCode]/page.tsx'));
    const button = /<OwnershipRefreshButton([\s\S]*?)\/>/.exec(page)?.[1] ?? '';
    expect([...button.matchAll(/(\w+)=\{([^}]*)\}/g)].map((m) => m[1])).toEqual([
      'corpCode',
      'corpName',
      'pending',
      'fallbackFocusId',
    ]);
    for (const m of button.matchAll(/\w+=\{([^}]*)\}/g)) {
      expect(m[1], '객체 전체를 넘기지 않는다').toMatch(/^header\.\w+$|^HEADING_ID$/);
    }
    expect(page).toMatch(/<OwnershipPoller pending=\{header\.pending\}/);
  });
});

describe('내비게이션', () => {
  it('"지분 현황" 항목이 공개 항목(관리자 전용 조건 밖)으로 /ownership 을 가리키고 하위 경로에서도 활성이다', () => {
    const nav = read(path.join(ROOT, 'src/components/NavLinks.tsx'));
    expect(nav).toMatch(/\{ href: '\/ownership', label: '지분 현황' \}/);
    // 활성 판정: 정확히 같거나 `${href}/` 로 시작하는 하위 경로
    expect(nav).toContain('pathname.startsWith(`${href}/`)');
  });
});

describe('웹 경계 ESLint', () => {
  it('실제 파일이 웹 경계 ESLint 규칙(no-restricted-imports 등)을 통과한다', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const results = await eslint.lintFiles(FILES.map((f) => path.relative(ROOT, f)));
    const problems = results.flatMap((r) =>
      r.messages.map((m) => `${rel(r.filePath)}:${m.line} ${m.ruleId}: ${m.message}`),
    );
    expect(problems).toEqual([]);
  });

  it('웹 파일이 core/ownership 을 import 하면 규칙이 막는다 (대조: 규칙이 실제로 동작한다)', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const [res] = await eslint.lintText(
      "import { x } from '@/core/ownership/refresh';\nexport const y = x;\n",
      { filePath: path.join(ROOT, 'src/components/ownership/Probe.tsx') },
    );
    expect(res!.messages.some((m) => m.ruleId === 'no-restricted-imports')).toBe(true);
  });
});
