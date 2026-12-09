// 스파이크 S1 (G1): corpCode.xml ZIP 형식 확인.
// 확인 항목: ZIP 엔트리 이름·크기, 인코딩, 요소 이름, 행 수, 상장사 수, 데모 시드 회사명 정확 일치 여부,
//           (DATABASE_URL 이 있으면) show_trgm('엘앤에프') 결과.
// 사용법: pnpm spike:corpcode
// 출력: spikes-output/s1-corpcode/{summary.json, corpCode.zip, seed-candidates.json, calls.jsonl}

import { unzipSync } from 'fflate';
import { Parser } from 'htmlparser2';
import pg from 'pg';
import { maskString } from '../../src/core/shared/logger';
import {
  decodeBytes,
  dartGet,
  fatal,
  finish,
  isZip,
  log,
  requireOpenDartKey,
  tryParseJson,
  writeBytes,
  writeJson,
} from './lib';

const SPIKE = 's1-corpcode';
const SEED_NAMES = [
  '엘앤에프',
  '에코프로비엠',
  '포스코퓨처엠',
  '코스모신소재',
  '에코프로',
  'LG화학',
];

interface CorpRow {
  [field: string]: string;
}

async function main(): Promise<void> {
  const key = requireOpenDartKey();

  log('[S1] corpCode.xml 다운로드 중…');
  const res = await dartGet(SPIKE, key, 'corpCode.xml', {});
  if (!isZip(res.bytes)) {
    const status = tryParseJson(res.bytes) ?? decodeBytes(res.bytes).text.slice(0, 500);
    writeJson(SPIKE, 'error-response.json', {
      httpStatus: res.httpStatus,
      contentType: res.contentType,
      body: status,
    });
    fatal(
      `ZIP 이 아닌 응답을 받았습니다 (HTTP ${res.httpStatus}). error-response.json 을 확인하세요.`,
    );
  }
  writeBytes(SPIKE, 'corpCode.zip', res.bytes);

  const entries = unzipSync(res.bytes);
  const entryInfo = Object.entries(entries).map(([name, data]) => ({
    name,
    bytes: data.byteLength,
  }));
  const xmlEntry = Object.entries(entries).find(([name]) => name.toLowerCase().endsWith('.xml'));
  if (!xmlEntry) fatal('ZIP 안에서 .xml 엔트리를 찾지 못했습니다.');

  const decoded = decodeBytes(xmlEntry[1]);

  // SAX 파싱: 요소 이름 집계 + <list> 행 수집
  const elementCounts = new Map<string, number>();
  const rows: CorpRow[] = [];
  let current: CorpRow | null = null;
  let field: string | null = null;
  let buf = '';
  let rowElement: string | null = null;
  const parser = new Parser(
    {
      onopentag(name) {
        elementCounts.set(name, (elementCounts.get(name) ?? 0) + 1);
        if (name === 'list') {
          rowElement = name;
          current = {};
        } else if (current) {
          field = name;
          buf = '';
        }
      },
      ontext(text) {
        if (field) buf += text;
      },
      onclosetag(name) {
        if (current && field === name) {
          current[name] = buf.trim();
          field = null;
        } else if (name === rowElement && current) {
          rows.push(current);
          current = null;
        }
      },
    },
    { xmlMode: true, decodeEntities: true },
  );
  parser.write(decoded.text);
  parser.end();

  const fields = new Set<string>();
  for (const r of rows.slice(0, 1000)) for (const f of Object.keys(r)) fields.add(f);
  const listed = rows.filter((r) => (r.stock_code ?? '').trim() !== '');
  const corpCodeFormatOk = rows.every((r) => /^\d{8}$/.test(r.corp_code ?? ''));
  const stockCodeFormats = new Map<string, number>();
  for (const r of listed) {
    const fmt = (r.stock_code ?? '').replace(/\d/g, '9').replace(/[A-Za-z]/g, 'A');
    stockCodeFormats.set(fmt, (stockCodeFormats.get(fmt) ?? 0) + 1);
  }

  // 데모 시드: 상장사 중 회사명 정확 일치
  const seed = SEED_NAMES.map((name) => {
    const exact = listed.filter((r) => r.corp_name === name);
    const exactAll = rows.filter((r) => r.corp_name === name);
    const contains = listed.filter((r) => (r.corp_name ?? '').includes(name)).slice(0, 10);
    return {
      name,
      resolution: exact.length === 1 ? 'resolved' : exact.length === 0 ? 'not_found' : 'ambiguous',
      exactListed: exact,
      exactAnyCount: exactAll.length,
      containsListed: contains,
    };
  });
  writeJson(SPIKE, 'seed-candidates.json', seed);

  // pg_trgm 한글 트라이그램 확인 (선택)
  let trgm: unknown = 'DATABASE_URL 미설정 — 건너뜀';
  const dbUrl = process.env.DATABASE_URL;
  if (dbUrl) {
    const client = new pg.Client({ connectionString: dbUrl });
    try {
      await client.connect();
      const r1 = await client.query("SELECT show_trgm('엘앤에프') AS t");
      const r2 = await client.query("SELECT show_trgm('LG화학') AS t");
      const r3 = await client.query("SELECT similarity('에코프로비엠', '에코프로') AS s");
      const coll = await client.query(
        'SELECT datcollate, datctype, pg_encoding_to_char(encoding) AS enc FROM pg_database WHERE datname = current_database()',
      );
      trgm = {
        엘앤에프: r1.rows[0]?.t,
        LG화학: r2.rows[0]?.t,
        similarity: r3.rows[0]?.s,
        database: coll.rows[0],
      };
    } catch (err) {
      trgm = { error: maskString(err instanceof Error ? err.message : String(err)) };
    } finally {
      await client.end().catch(() => {});
    }
  }

  const summary = {
    fetchedAt: new Date().toISOString(),
    http: {
      status: res.httpStatus,
      contentType: res.contentType,
      zipBytes: res.bytes.byteLength,
      durationMs: res.durationMs,
    },
    zipEntries: entryInfo,
    xml: {
      entry: xmlEntry[0],
      encoding: decoded.encoding,
      encodingReason: decoded.reason,
      declaredEncoding: decoded.declared,
      head: decoded.text.slice(0, 300),
    },
    elementCounts: Object.fromEntries([...elementCounts].sort((a, b) => b[1] - a[1])),
    rowFields: [...fields],
    rows: rows.length,
    listedRows: listed.length,
    corpCodeFormatAll8Digits: corpCodeFormatOk,
    stockCodeFormats: Object.fromEntries(stockCodeFormats),
    modifyDateSamples: rows.slice(0, 5).map((r) => r.modify_date),
    sampleRows: rows.slice(0, 5),
    sampleListedRows: listed.slice(0, 5),
    seed: seed.map((s) => ({
      name: s.name,
      resolution: s.resolution,
      corpCode: s.exactListed.length === 1 ? s.exactListed[0]!.corp_code : null,
      stockCode: s.exactListed.length === 1 ? s.exactListed[0]!.stock_code : null,
    })),
    pgTrgm: trgm,
  };
  const file = writeJson(SPIKE, 'summary.json', summary);
  log(`[S1] 행 ${rows.length}건, 상장 ${listed.length}건, 인코딩 ${decoded.encoding}`);
  log('[S1] 데모 시드:', summary.seed);
  finish(SPIKE, file);
}

main().catch((err: unknown) => fatal(err instanceof Error ? err.message : String(err)));
