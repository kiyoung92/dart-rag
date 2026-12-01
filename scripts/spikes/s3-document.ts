// 스파이크 S3 (G2): document.xml(공시 원문 ZIP) 형식 확인.
// 확인 항목: ZIP 엔트리, 파일별 인코딩, 태그 목록(대소문자 원형), 크기, 텍스트 길이,
//           아주 최근 공시에 대한 응답(014 여부), 오류 응답 형식(JSON vs XML).
// 사용법: pnpm spike:document [--rcept=XXXXXXXXXXXXXX ...] [--limit=10]
//   --rcept 미지정 시 spikes-output/s2-list 결과에서 유형별로 약 10건을 자동 선택한다
//   (주요사항보고서, 대량보유, 정정, 사업보고서, 가장 최근 공시).
// 출력: spikes-output/s3-document/{<rcept_no>.zip, <rcept_no>.json, summary.json, calls.jsonl}

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { Parser } from 'htmlparser2';
import {
  argInt,
  dartGet,
  decodeBytes,
  fatal,
  finish,
  isZip,
  log,
  OUTPUT_ROOT,
  parseArgs,
  readJsonIfExists,
  requireOpenDartKey,
  tryParseJson,
  writeBytes,
  writeJson,
} from './lib';

const SPIKE = 's3-document';
const NOT_FOUND_PROBE = '00000000000000'; // 존재하지 않는 접수번호로 오류 응답 형식 확인

interface ListItem {
  report_nm: string;
  rcept_no: string;
  rcept_dt: string;
  corp_name: string;
}

interface Pick {
  rceptNo: string;
  reason: string;
  reportNm?: string;
}

/** S2 결과에서 유형별 샘플 선택 */
function pickFromS2(limit: number): Pick[] {
  const dir = path.join(OUTPUT_ROOT, 's2-list');
  const items: ListItem[] = [];
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.startsWith('company-') || f === 'B-pblntf-D-raw.json');
  } catch {
    return [];
  }
  for (const f of files) {
    const data = readJsonIfExists<{ items?: ListItem[] }>(path.join(dir, f));
    items.push(...(data?.items ?? []));
  }
  const harvest = readJsonIfExists<
    Array<{ report_nm: string; rcept_no: string; rcept_dt: string; corp_name: string }>
  >(path.join(dir, 'D-report-name-examples.json'));
  items.push(...(harvest ?? []));
  if (items.length === 0) return [];

  const picks: Pick[] = [];
  const used = new Set<string>();
  const add = (reason: string, pred: (it: ListItem) => boolean, n = 1) => {
    for (const it of items) {
      if (picks.length >= limit || n <= 0) return;
      if (used.has(it.rcept_no) || !pred(it)) continue;
      used.add(it.rcept_no);
      picks.push({ rceptNo: it.rcept_no, reason, reportNm: it.report_nm });
      n--;
    }
  };
  const newest = [...items].sort((a, b) => b.rcept_no.localeCompare(a.rcept_no))[0];
  if (newest) {
    used.add(newest.rcept_no);
    picks.push({
      rceptNo: newest.rcept_no,
      reason: 'newest (014 지연 확인)',
      reportNm: newest.report_nm,
    });
  }
  add('주요사항보고서', (it) => it.report_nm.includes('주요사항보고서'), 3);
  add('대량보유', (it) => it.report_nm.includes('대량보유'), 1);
  add('정정', (it) => /^\s*\[[^\]]*정정[^\]]*\]/.test(it.report_nm), 1);
  add('사업보고서', (it) => /사업보고서/.test(it.report_nm) && !it.report_nm.includes('['), 1);
  add('전환사채/신주인수권', (it) => /전환사채|신주인수권|교환사채/.test(it.report_nm), 1);
  add('자기주식', (it) => it.report_nm.includes('자기주식'), 1);
  add('기타', () => true, limit);
  return picks.slice(0, limit);
}

interface FileReport {
  name: string;
  bytes: number;
  encoding: string;
  encodingReason: string;
  declaredEncoding: string | null;
  textChars: number;
  visibleTextChars: number;
  tagCounts: Record<string, number>;
  attributeNames: Record<string, number>;
  head: string;
}

function inspectFile(name: string, data: Uint8Array): FileReport {
  const decoded = decodeBytes(data);
  const tagCounts = new Map<string, number>();
  const attrNames = new Map<string, number>();
  let visible = 0;
  const parser = new Parser(
    {
      onopentag(tag, attrs) {
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
        for (const a of Object.keys(attrs)) attrNames.set(a, (attrNames.get(a) ?? 0) + 1);
      },
      ontext(text) {
        visible += text.replace(/\s+/g, ' ').trim().length;
      },
    },
    // 원형 태그 대소문자를 보기 위해 소문자 변환을 끈다. DART 마크업은 well-formed 가 아닐 수 있어 lenient 모드 사용
    {
      lowerCaseTags: false,
      lowerCaseAttributeNames: false,
      decodeEntities: true,
      recognizeSelfClosing: true,
    },
  );
  parser.write(decoded.text);
  parser.end();
  const sorted = (m: Map<string, number>) => Object.fromEntries([...m].sort((a, b) => b[1] - a[1]));
  return {
    name,
    bytes: data.byteLength,
    encoding: decoded.encoding,
    encodingReason: decoded.reason,
    declaredEncoding: decoded.declared,
    textChars: decoded.text.length,
    visibleTextChars: visible,
    tagCounts: sorted(tagCounts),
    attributeNames: sorted(attrNames),
    head: decoded.text.slice(0, 400),
  };
}

async function fetchDocument(key: string, pick: Pick) {
  const res = await dartGet(SPIKE, key, 'document.xml', { rcept_no: pick.rceptNo });
  const base = {
    ...pick,
    httpStatus: res.httpStatus,
    contentType: res.contentType,
    bytes: res.bytes.byteLength,
    durationMs: res.durationMs,
  };
  if (!isZip(res.bytes)) {
    const asJson = tryParseJson(res.bytes);
    const decoded = decodeBytes(res.bytes);
    return {
      ...base,
      kind: 'status' as const,
      format: asJson ? 'json' : decoded.text.trimStart().startsWith('<') ? 'xml' : 'unknown',
      body: asJson ?? decoded.text.slice(0, 1000),
    };
  }
  writeBytes(SPIKE, `${pick.rceptNo}.zip`, res.bytes);
  const entries = unzipSync(res.bytes);
  const files = Object.entries(entries).map(([name, data]) => inspectFile(name, data));
  const report = {
    ...base,
    kind: 'zip' as const,
    entries: files.map((f) => ({ name: f.name, bytes: f.bytes })),
    files,
  };
  writeJson(SPIKE, `${pick.rceptNo}.json`, report);
  return report;
}

async function main(): Promise<void> {
  const args = parseArgs();
  const key = requireOpenDartKey();
  const limit = argInt(args, 'limit', 10);

  let picks: Pick[] = (args.get('rcept') ?? []).map((r) => ({ rceptNo: r, reason: 'cli' }));
  for (const p of picks) if (!/^\d{14}$/.test(p.rceptNo)) fatal(`잘못된 rcept_no: ${p.rceptNo}`);
  if (picks.length === 0) picks = pickFromS2(limit);
  if (picks.length === 0)
    fatal(
      '대상 rcept_no 가 없습니다. 먼저 `pnpm spike:list` 를 실행하거나 --rcept=XXXXXXXXXXXXXX 를 지정하세요.',
    );

  const results: unknown[] = [];
  for (const pick of picks) {
    log(`[S3] ${pick.rceptNo} (${pick.reason}) ${pick.reportNm ?? ''}`);
    results.push(await fetchDocument(key, pick));
  }

  log('[S3] 존재하지 않는 접수번호로 오류 응답 형식 확인');
  const notFound = await fetchDocument(key, {
    rceptNo: NOT_FOUND_PROBE,
    reason: 'not-found probe',
  });

  // 전체 태그 인벤토리
  const tagTotals = new Map<string, number>();
  for (const r of results) {
    if ((r as { kind: string }).kind !== 'zip') continue;
    for (const f of (r as { files: FileReport[] }).files) {
      for (const [t, n] of Object.entries(f.tagCounts))
        tagTotals.set(t, (tagTotals.get(t) ?? 0) + n);
    }
  }

  const file = writeJson(SPIKE, 'summary.json', {
    generatedAt: new Date().toISOString(),
    documents: results.map((r) => {
      const x = r as Record<string, unknown>;
      return x.kind === 'zip'
        ? {
            rceptNo: x.rceptNo,
            reason: x.reason,
            reportNm: x.reportNm,
            bytes: x.bytes,
            entries: x.entries,
            encodings: (x.files as FileReport[]).map(
              (f) => `${f.name}: ${f.encoding} (${f.encodingReason})`,
            ),
            visibleTextChars: (x.files as FileReport[]).map((f) => f.visibleTextChars),
          }
        : x;
    }),
    notFoundProbe: notFound,
    tagInventory: Object.fromEntries([...tagTotals].sort((a, b) => b[1] - a[1])),
  });
  finish(SPIKE, file);
}

main().catch((err: unknown) => fatal(err instanceof Error ? err.message : String(err)));
