// 스파이크 S6 (Phase 2 P2-M0, 이슈 #52): 사업보고서 Q&A 기술 확인. 제품 코드는 바꾸지 않는다.
// 단계 (--phase 로 하나만 실행 가능, 기본 all):
//   dart  — list.json(corp_code + pblntf_ty=A + pblntf_detail_ty=A001, 여러 해 범위, last_reprt_at=N/Y) 와
//           최신 사업보고서 document.xml 을 받고(이미 받은 응답은 spikes-output 캐시 재사용),
//           운영 추출기 v1(src/core/documents)로 문단을 뽑아 크기·제목 통계를 내고 청크를 만든다.
//   embed — 로컬 Ollama bge-m3(/api/embed)로 청크와 골든 질문을 임베딩한다 (배치 32·16 시간 측정),
//           qwen3:8b 를 짧게 한 번 불러 두 모델 동시 상주 여부를 /api/ps 로 확인한 뒤 모든 모델을 내린다.
//   pg    — 일회용 DB(dart_api_spike)에서 CREATE EXTENSION vector(트랜잭션 안), vector(1024) 표,
//           HNSW 생성, 질의 시간, pg_trgm, 검색 평가(벡터 단독 vs 벡터+trgm RRF)를 확인하고 DB 를 지운다.
// 사용법: pnpm spike:report-qa [--phase=dart|embed|pg|all]
// 출력: spikes-output/s6-report-qa/{calls.jsonl, list-*.json, <rcept_no>.zip, extract-*.json, chunks.json,
//        embeddings.json, embed-summary.json, pg-summary.json, summary.json}
// 주의: OpenDART 호출은 SPIKE_MAX_CALLS 와 별개로 이 스크립트 자체 상한(MAX_DART_CALLS)을 넘지 않는다.
//       키는 출력에 남기지 않는다(lib 의 마스킹). DB 는 DATABASE_URL 의 호스트·사용자로 접속하되 이름만 바꾼다.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { extractDocument, type ExtractedFile } from '../../src/core/documents/extract';
import { safeUnzip } from '../../src/core/documents/unzip';
import {
  DEFAULT_DOCUMENT_MAX_ENTRIES,
  DEFAULT_DOCUMENT_MAX_PARAGRAPHS,
} from '../../src/core/documents/fetch';
import { maskString, registerSecret } from '../../src/core/shared/logger';
import {
  callsMade,
  dartGet,
  fatal,
  finish,
  isZip,
  log,
  outDir,
  parseArgs,
  readJsonIfExists,
  requireOpenDartKey,
  tryParseJson,
  writeBytes,
  writeJson,
} from './lib';

const SPIKE = 's6-report-qa';
const MAX_DART_CALLS = 12;
const OLLAMA_BASE_URL = (process.env.OLLAMA_BASE_URL?.trim() || 'http://localhost:11434').replace(
  /\/$/,
  '',
);
const EMBED_MODEL = 'bge-m3';
const GEN_MODEL = 'qwen3:8b';
const OLLAMA_NUM_CTX = Number(process.env.OLLAMA_NUM_CTX ?? 32768);
const SPIKE_DB = 'dart_api_spike';
const MIB = 1024 * 1024;

/** 대상 회사: 대형 그룹사 1곳 + 화학 1곳 (기존 픽스처에 있는 고유번호) */
const COMPANIES = [
  { corpCode: '00126380', name: '삼성전자' },
  { corpCode: '00356361', name: 'LG화학' },
] as const;

/** 임베딩·평가 대상 보고서의 회사 (청크 수가 가장 많은 대형 보고서) */
const EVAL_CORP = '00126380';

// ---------------------------------------------------------------------------
// 공통
// ---------------------------------------------------------------------------

function cacheFile(name: string): string {
  return path.join(outDir(SPIKE), name);
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)]! * 100) / 100;
}

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

// ---------------------------------------------------------------------------
// 1) OpenDART list.json / document.xml
// ---------------------------------------------------------------------------

interface ListItem {
  corp_code: string;
  corp_name: string;
  report_nm: string;
  rcept_no: string;
  rcept_dt: string;
  rm?: string;
}

interface ListResult {
  label: string;
  params: Record<string, string>;
  status?: string;
  message?: string;
  totalCount?: number;
  totalPage?: number;
  items: ListItem[];
}

let dartCalls = 0;

async function dartCall(
  key: string,
  endpoint: string,
  params: Record<string, string>,
): Promise<Uint8Array> {
  if (dartCalls >= MAX_DART_CALLS) fatal(`S6 OpenDART 호출 상한(${MAX_DART_CALLS})을 넘습니다.`);
  dartCalls++;
  const res = await dartGet(SPIKE, key, endpoint, params);
  return res.bytes;
}

/** list.json 1회 (캐시가 있으면 호출하지 않는다) */
async function listOnce(
  key: () => string,
  label: string,
  params: Record<string, string>,
): Promise<ListResult> {
  const file = cacheFile(`list-${label}.json`);
  const cached = readJsonIfExists<ListResult>(file);
  if (cached) return cached;
  const bytes = await dartCall(key(), 'list.json', params);
  const json = tryParseJson<{
    status?: string;
    message?: string;
    total_count?: number;
    total_page?: number;
    list?: ListItem[];
  }>(bytes);
  const result: ListResult = {
    label,
    params,
    status: json?.status,
    message: json?.message,
    totalCount: json?.total_count,
    totalPage: json?.total_page,
    items: json?.list ?? [],
  };
  writeJson(SPIKE, `list-${label}.json`, result);
  return result;
}

interface DocResult {
  corpCode: string;
  rceptNo: string;
  reportNm: string;
  zipBytes: number;
  entries: Array<{ name: string; bytes: number }>;
  unzippedBytes: number;
  files: Array<{
    fileName: string;
    encoding: string;
    charCount: number;
    paragraphs: number;
    kinds: Record<string, number>;
  }>;
  totalParagraphs: number;
  paragraphLimit: number;
  limitRatio: number;
  totalChars: number;
  headingKind: number;
  headingLike: number;
  headingLevels: Record<string, number>;
  extractMs: number;
  extractError?: string;
}

async function fetchDocument(key: () => string, rceptNo: string): Promise<Uint8Array> {
  const file = cacheFile(`${rceptNo}.zip`);
  if (existsSync(file)) return new Uint8Array(readFileSync(file));
  const bytes = await dartCall(key(), 'document.xml', { rcept_no: rceptNo });
  if (!isZip(bytes)) {
    const status = tryParseJson(bytes);
    fatal(`document.xml 응답이 ZIP 이 아닙니다: ${JSON.stringify(status ?? {}).slice(0, 200)}`);
  }
  writeBytes(SPIKE, `${rceptNo}.zip`, bytes);
  return bytes;
}

// ---------------------------------------------------------------------------
// 2) 제목 판별 + 청크
// ---------------------------------------------------------------------------

/**
 * 제목 수준 판별 (추출기 v1 의 section_path 가 비어 있어 청크 시점에 파생한다).
 * - 1: "I. 회사의 개요", "II. 사업의 내용" 처럼 로마 숫자 (DART 목차 1단계)
 * - 2: "1. 사업의 개요" 처럼 아라비아 숫자 + 마침표
 * - 3: "가. ..." 한글 자모 + 마침표
 * - 4: "(1) ...", "1) ..." 괄호 숫자
 * 추출기가 heading 으로 표시한 문단은 패턴이 없으면 수준 2로 본다.
 * 일반 문단(para)은 짧고(≤ 60자) 패턴이 맞을 때만 제목 후보로 본다. 표 행은 제목이 아니다.
 */
export function headingLevel(kind: string, text: string): number | null {
  if (kind === 'table_row') return null;
  const t = text.trim();
  let level: number | null = null;
  if (/^(?:[IVX]{1,5}|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]{1,2})\.\s*\S/.test(t)) level = 1;
  else if (/^\d{1,2}\.\s*\S/.test(t) && !/^\d{1,2}\.\d/.test(t)) level = 2;
  else if (/^[가-하]\.\s*\S/.test(t)) level = 3;
  else if (/^\(?\d{1,2}\)\s*\S/.test(t)) level = 4;
  if (kind === 'heading') return level ?? 2;
  if (level !== null && t.length <= 60 && !/[다요음]\.?$/.test(t)) return level;
  return null;
}

export interface Chunk {
  chunkNo: number;
  fileSeq: number;
  fileName: string;
  startSeq: number;
  endSeq: number;
  paraIds: string[];
  headingPath: string[];
  body: string;
  /** 임베딩 입력 = 제목 경로 + 표 맥락 + 본문 */
  embedText: string;
  chars: number;
}

const CHUNK_TARGET_CHARS = 1000;

/**
 * 문단 정렬 청크:
 * - 파일별로 문단 순서대로 누적한다. 누적 글자 수가 목표(1,000자)를 넘게 되면 직전에서 끊는다.
 * - 수준 1~3 제목을 만나면 새 청크를 시작하고 제목 스택을 갱신한다 (제목 문단은 새 청크의 첫 문단).
 * - 표 행(table_row)이 청크 첫 문단이면, 같은 표 직전의 마지막 일반 문단(표 제목·단위 등)을 맥락으로 붙인다.
 * - 목표보다 긴 문단 1개(최대 4,000자, 추출기 분할 한도)는 단독 청크가 된다. 겹침(overlap)은 두지 않는다.
 * 같은 입력이면 항상 같은 경계가 나온다 (결정적).
 */
export function chunkFiles(files: ExtractedFile[]): Chunk[] {
  const chunks: Chunk[] = [];
  for (const file of files) {
    const stack: Array<{ level: number; text: string }> = [];
    let lastPara: string | null = null;
    let cur: {
      paras: ExtractedFile['paragraphs'];
      chars: number;
      path: string[];
      ctx: string | null;
    } = { paras: [], chars: 0, path: [], ctx: null };
    const flush = () => {
      if (cur.paras.length === 0) return;
      const body = cur.paras.map((p) => p.text).join('\n');
      const header = [
        cur.path.length > 0 ? `[${cur.path.join(' > ')}]` : null,
        cur.ctx ? `(표: ${cur.ctx})` : null,
      ]
        .filter(Boolean)
        .join('\n');
      chunks.push({
        chunkNo: chunks.length,
        fileSeq: file.seq,
        fileName: file.fileName,
        startSeq: cur.paras[0]!.seq,
        endSeq: cur.paras.at(-1)!.seq,
        paraIds: cur.paras.map((p) => p.paraId),
        headingPath: cur.path,
        body,
        embedText: header ? `${header}\n${body}` : body,
        chars: body.length,
      });
      cur = { paras: [], chars: 0, path: [], ctx: null };
    };
    for (const p of file.paragraphs) {
      const level = headingLevel(p.kind, p.text);
      if (level !== null && level <= 3) {
        flush();
        while (stack.length > 0 && stack.at(-1)!.level >= level) stack.pop();
        stack.push({ level, text: p.text.slice(0, 60) });
      } else if (cur.chars > 0 && cur.chars + 1 + p.text.length > CHUNK_TARGET_CHARS) {
        flush();
      }
      if (cur.paras.length === 0) {
        cur.path = stack.map((s) => s.text);
        cur.ctx = p.kind === 'table_row' && lastPara ? lastPara.slice(0, 80) : null;
      }
      cur.paras.push(p);
      cur.chars += (cur.chars > 0 ? 1 : 0) + p.text.length;
      if (p.kind !== 'table_row') lastPara = p.text;
    }
    flush();
  }
  return chunks;
}

async function phaseDart(): Promise<void> {
  let keyValue: string | null = null;
  const key = () => (keyValue ??= requireOpenDartKey());
  const today = new Date();
  const endDe = today.toISOString().slice(0, 10).replace(/-/g, '');
  const lists: ListResult[] = [];

  for (const c of COMPANIES) {
    const base = {
      corp_code: c.corpCode,
      bgn_de: '20200101',
      end_de: endDe,
      pblntf_ty: 'A',
      pblntf_detail_ty: 'A001',
      page_count: '100',
    };
    lists.push(await listOnce(key, `${c.corpCode}-A001-2020-N`, { ...base, last_reprt_at: 'N' }));
    lists.push(await listOnce(key, `${c.corpCode}-A001-2020-Y`, { ...base, last_reprt_at: 'Y' }));
  }
  // 세부 유형만 지정 (pblntf_ty 없이) — pblntf_ty=A 와 함께 줄 때 A001 필터가 무시되는지 확인
  lists.push(
    await listOnce(key, `00126380-A001only-2020-Y`, {
      corp_code: '00126380',
      bgn_de: '20200101',
      end_de: endDe,
      pblntf_detail_ty: 'A001',
      last_reprt_at: 'Y',
      page_count: '100',
    }),
  );
  // 범위 상한 확인: 삼성전자 1999년부터 (A 전체, 세부 유형 없이)
  lists.push(
    await listOnce(key, `00126380-A-1999-N`, {
      corp_code: '00126380',
      bgn_de: '19990101',
      end_de: endDe,
      pblntf_ty: 'A',
      page_count: '100',
    }),
  );

  const docs: DocResult[] = [];
  const extracted: Record<string, ExtractedFile[]> = {};
  for (const c of COMPANIES) {
    const y = lists.find((l) => l.label === `${c.corpCode}-A001-2020-Y`)!;
    // 최신 사업보고서 (접수번호 내림차순 첫 행)
    const latest = [...y.items]
      .filter((it) => it.report_nm.includes('사업보고서'))
      .sort((a, b) => b.rcept_no.localeCompare(a.rcept_no))[0];
    if (!latest) {
      log(`[S6] ${c.name}: 사업보고서 목록이 비어 있습니다`);
      continue;
    }
    const zip = await fetchDocument(key, latest.rcept_no);
    const entries = safeUnzip(zip, {
      maxUnzippedBytes: 50 * MIB,
      maxEntries: DEFAULT_DOCUMENT_MAX_ENTRIES,
    });
    const started = performance.now();
    let files: ExtractedFile[] = [];
    let extractError: string | undefined;
    try {
      // 한도 초과 여부를 보려고 한도를 크게 두고 뽑은 뒤 운영 한도와 비교한다
      files = extractDocument(entries, { maxParagraphs: 1_000_000 });
    } catch (err) {
      extractError = err instanceof Error ? err.message : String(err);
    }
    const extractMs = Math.round(performance.now() - started);
    extracted[latest.rcept_no] = files;
    const total = files.reduce((s, f) => s + f.paragraphs.length, 0);
    const levels: Record<string, number> = {};
    let headingKind = 0;
    let headingLike = 0;
    for (const f of files)
      for (const p of f.paragraphs) {
        if (p.kind === 'heading') headingKind++;
        const lv = headingLevel(p.kind, p.text);
        if (lv !== null) {
          headingLike++;
          levels[`L${lv}`] = (levels[`L${lv}`] ?? 0) + 1;
        }
      }
    const doc: DocResult = {
      corpCode: c.corpCode,
      rceptNo: latest.rcept_no,
      reportNm: latest.report_nm,
      zipBytes: zip.byteLength,
      entries: entries.map((e) => ({ name: e.name, bytes: e.bytes.byteLength })),
      unzippedBytes: entries.reduce((s, e) => s + e.bytes.byteLength, 0),
      files: files.map((f) => {
        const kinds: Record<string, number> = {};
        for (const p of f.paragraphs) kinds[p.kind] = (kinds[p.kind] ?? 0) + 1;
        return {
          fileName: f.fileName,
          encoding: f.encoding,
          charCount: f.charCount,
          paragraphs: f.paragraphs.length,
          kinds,
        };
      }),
      totalParagraphs: total,
      paragraphLimit: DEFAULT_DOCUMENT_MAX_PARAGRAPHS,
      limitRatio: round(total / DEFAULT_DOCUMENT_MAX_PARAGRAPHS, 3),
      totalChars: files.reduce((s, f) => s + f.charCount, 0),
      headingKind,
      headingLike,
      headingLevels: levels,
      extractMs,
      extractError,
    };
    docs.push(doc);
    // 골든 질문 작성용 문단 덤프 (git 제외 출력)
    writeJson(
      SPIKE,
      `extract-${latest.rcept_no}.json`,
      files.map((f) => ({
        fileSeq: f.seq,
        fileName: f.fileName,
        paragraphs: f.paragraphs.map((p) => ({ id: p.paraId, kind: p.kind, text: p.text })),
      })),
    );
    log(
      `[S6] ${c.name} ${latest.rcept_no} ${latest.report_nm}: ZIP ${zip.byteLength}B, 엔트리 ${entries.length}, ` +
        `문단 ${total}/${DEFAULT_DOCUMENT_MAX_PARAGRAPHS}, ${doc.totalChars}자, 제목 ${headingKind}(유사 ${headingLike})`,
    );
  }

  // 청크 (모든 보고서 통계, 평가 보고서는 chunks.json 으로 저장)
  const chunkStats: Record<string, unknown> = {};
  for (const [rceptNo, files] of Object.entries(extracted)) {
    const chunks = chunkFiles(files);
    const sizes = chunks.map((c) => c.chars);
    chunkStats[rceptNo] = {
      chunks: chunks.length,
      perFile: files.map((f) => ({
        fileSeq: f.seq,
        chunks: chunks.filter((c) => c.fileSeq === f.seq).length,
      })),
      charsP50: percentile(sizes, 50),
      charsP95: percentile(sizes, 95),
      charsMax: Math.max(...sizes),
      under200: sizes.filter((s) => s < 200).length,
      over1000: sizes.filter((s) => s > CHUNK_TARGET_CHARS).length,
      withHeadingPath: chunks.filter((c) => c.headingPath.length > 0).length,
      withTableContext: chunks.filter((c) => c.embedText.includes('(표: ')).length,
      embedTextChars: chunks.reduce((s, c) => s + c.embedText.length, 0),
    };
    const doc = docs.find((d) => d.rceptNo === rceptNo);
    if (doc?.corpCode === EVAL_CORP) writeJson(SPIKE, 'chunks.json', { rceptNo, chunks });
  }

  writeJson(SPIKE, 'dart-summary.json', {
    generatedAt: new Date().toISOString(),
    dartCallsThisRun: callsMade(),
    lists: lists.map((l) => ({
      label: l.label,
      params: l.params,
      status: l.status,
      message: l.message,
      totalCount: l.totalCount,
      totalPage: l.totalPage,
      items: l.items.map((it) => ({
        rcept_no: it.rcept_no,
        rcept_dt: it.rcept_dt,
        report_nm: it.report_nm,
        rm: it.rm,
      })),
    })),
    documents: docs,
    chunkStats,
  });
}

// ---------------------------------------------------------------------------
// 3) Ollama 임베딩 + 동시 상주
// ---------------------------------------------------------------------------

interface GoldenQuestion {
  id: string;
  question: string;
  /** 정답 문단: fileSeq:paraId */
  gold: string[];
}

/**
 * 삼성전자 사업보고서 (2025.12, 20260310002820) 골든 질문.
 * gold 는 추출기 v1 결과(파일 seq 0 = 본문)를 직접 읽고 고른 문단이다. 질문 일부는 일부러 원문과 다른 낱말을 쓴다.
 */
export const GOLDEN: GoldenQuestion[] = [
  { id: 'q01', question: 'DS 부문의 매출액과 매출 비중은 얼마인가요?', gold: ['0:p00497'] },
  {
    id: 'q02',
    question: '2025년 매출은 얼마이며 주요 매출처는 어디인가요?',
    gold: ['0:p00491'],
  },
  {
    id: 'q03',
    question: '모바일AP 솔루션은 주로 어느 회사에서 사오나요?',
    gold: ['0:p00506', '0:p00509'],
  },
  {
    id: 'q04',
    question: '스마트폰 공장은 생산능력 대비 얼마나 가동되었나요?',
    gold: ['0:p00550', '0:p00555'],
  },
  {
    id: 'q05',
    question: '메모리 반도체 판매 단가는 전년보다 얼마나 올랐나요?',
    gold: ['0:p00504'],
  },
  {
    id: 'q06',
    question: '연구개발에 쓴 돈은 총 얼마이고 매출액 대비 비율은?',
    gold: ['0:p00783', '0:p00787'],
  },
  { id: 'q07', question: '보통주 1주당 현금배당금은 얼마인가요?', gold: ['0:p04808'] },
  {
    id: 'q08',
    question: '외부 회계감사인은 어디이고 감사의견은 무엇인가요?',
    gold: ['0:p05419', '0:p05422'],
  },
  {
    id: 'q09',
    question: '최대주주는 누구이며 지분율은 얼마인가요?',
    gold: ['0:p06126'],
  },
  { id: 'q10', question: '전체 직원은 모두 몇 명인가요?', gold: ['0:p07494'] },
];

interface OllamaEmbedResponse {
  model?: string;
  embeddings?: number[][];
  total_duration?: number;
  load_duration?: number;
  prompt_eval_count?: number;
  error?: string;
}

interface OllamaPsModel {
  name: string;
  size: number;
  size_vram: number;
  context_length?: number;
  expires_at?: string;
}

async function ollamaJson<T>(pathname: string, body?: unknown, timeoutMs = 600_000): Promise<T> {
  const res = await fetch(`${OLLAMA_BASE_URL}${pathname}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = (await res.json()) as T & { error?: string };
  if (!res.ok || json.error)
    fatal(`Ollama ${pathname} 실패: HTTP ${res.status} ${json.error ?? ''}`);
  return json;
}

async function ollamaPs(): Promise<
  Array<{ name: string; sizeMiB: number; vramMiB: number; ctx?: number }>
> {
  const ps = await ollamaJson<{ models?: OllamaPsModel[] }>('/api/ps');
  return (ps.models ?? []).map((m) => ({
    name: m.name,
    sizeMiB: Math.round(m.size / MIB),
    vramMiB: Math.round(m.size_vram / MIB),
    ctx: m.context_length,
  }));
}

function ollamaPsCli(): string {
  try {
    return execFileSync('ollama', ['ps'], { encoding: 'utf8' }).trim();
  } catch (err) {
    return `ollama ps 실패: ${err instanceof Error ? err.message : String(err)}`;
  }
}

function ollamaStop(model: string): void {
  try {
    execFileSync('ollama', ['stop', model], { encoding: 'utf8' });
  } catch {
    // 로드되지 않은 모델이면 오류가 날 수 있다 — 무시
  }
}

async function embedAll(
  texts: string[],
  batch: number,
): Promise<{
  vectors: number[][];
  totalMs: number;
  loadMs: number;
  promptTokens: number;
  batches: number[];
}> {
  const vectors: number[][] = [];
  const batches: number[] = [];
  let loadMs = 0;
  let promptTokens = 0;
  const started = performance.now();
  for (let i = 0; i < texts.length; i += batch) {
    const input = texts.slice(i, i + batch);
    const t0 = performance.now();
    const res = await ollamaJson<OllamaEmbedResponse>('/api/embed', {
      model: EMBED_MODEL,
      input,
      truncate: true,
      keep_alive: '5m',
    });
    batches.push(Math.round(performance.now() - t0));
    loadMs += (res.load_duration ?? 0) / 1e6;
    promptTokens += res.prompt_eval_count ?? 0;
    if (!res.embeddings || res.embeddings.length !== input.length)
      fatal('Ollama /api/embed 응답의 embeddings 개수가 입력과 다릅니다.');
    vectors.push(...res.embeddings);
  }
  return {
    vectors,
    totalMs: Math.round(performance.now() - started),
    loadMs: Math.round(loadMs),
    promptTokens,
    batches,
  };
}

function norm(v: number[]): number {
  return Math.sqrt(v.reduce((s, x) => s + x * x, 0));
}

/** 임베딩 단계에 들어갔고 아직 모델을 내리지 않았는지 (종료 시 정리용) */
let ollamaUsed = false;

/** 로드했을 수 있는 모델을 모두 내린다. 동기 호출이라 'exit' 핸들러에서도 동작한다. */
function unloadModels(): void {
  if (!ollamaUsed) return;
  ollamaUsed = false;
  ollamaStop(EMBED_MODEL);
  ollamaStop(GEN_MODEL);
}

// fatal() 은 process.exit(1) 을 바로 부르므로 main().catch 를 거치지 않는다.
// 'exit' 이벤트는 그 경로와 정상 종료 모두에서 실행되므로 여기서 모델을 내린다 (GPU 사용 최소화).
process.on('exit', unloadModels);
// Ctrl+C·종료 신호도 'exit' 경로로 보내 같은 정리를 거치게 한다.
process.once('SIGINT', () => process.exit(130));
process.once('SIGTERM', () => process.exit(143));

async function phaseEmbed(): Promise<void> {
  ollamaUsed = true;
  const data = readJsonIfExists<{ rceptNo: string; chunks: Chunk[] }>(cacheFile('chunks.json'));
  if (!data) fatal('chunks.json 이 없습니다. 먼저 --phase=dart 를 실행하세요.');
  if (GOLDEN.length === 0) fatal('골든 질문이 비어 있습니다.');
  const chunks = data.chunks;
  const before = await ollamaPs();
  if (before.length > 0) log('[S6] 경고: 이미 로드된 모델이 있습니다', before);

  // 배치 32: 제목 맥락 포함 텍스트 (모델 최초 로드 포함)
  const withCtx = await embedAll(
    chunks.map((c) => c.embedText),
    32,
  );
  const psAfterEmbed = await ollamaPs();
  const psCliAfterEmbed = ollamaPsCli();
  // 배치 16: 제목 맥락 없는 본문 (이미 로드된 상태, 맥락 효과 비교용)
  const bodyOnly = await embedAll(
    chunks.map((c) => c.body),
    16,
  );
  // 골든 질문 (배치 1개)
  const questions = await embedAll(
    GOLDEN.map((q) => q.question),
    32,
  );
  // 질문 1개 지연 (단건, 상주 상태)
  const single = await embedAll([GOLDEN[0]!.question], 1);

  // qwen3:8b 를 운영 num_ctx 로 짧게 1회 불러 동시 상주 여부 확인
  const genStarted = performance.now();
  const gen = await ollamaJson<{ load_duration?: number; eval_count?: number; response?: string }>(
    '/api/generate',
    {
      model: GEN_MODEL,
      prompt: '안녕',
      stream: false,
      think: false,
      keep_alive: '2m',
      options: { num_ctx: OLLAMA_NUM_CTX, num_predict: 1 },
    },
  );
  const genMs = Math.round(performance.now() - genStarted);
  const psBoth = await ollamaPs();
  const psCliBoth = ollamaPsCli();
  // qwen3 로드 후 질문 임베딩 1건 — bge-m3 가 내려갔다면 load_duration 이 커진다
  const afterGen = await embedAll([GOLDEN[1]!.question], 1);
  const psFinalLoaded = await ollamaPs();

  // 정리: 모든 모델 내리기
  unloadModels();
  const psAfterStop = await ollamaPs();

  const dim = withCtx.vectors[0]?.length ?? 0;
  writeJson(SPIKE, 'embeddings.json', {
    rceptNo: data.rceptNo,
    model: EMBED_MODEL,
    dim,
    withCtx: withCtx.vectors,
    bodyOnly: bodyOnly.vectors,
    questions: questions.vectors,
  });
  const summary = {
    generatedAt: new Date().toISOString(),
    rceptNo: data.rceptNo,
    chunks: chunks.length,
    dim,
    norms: { first: round(norm(withCtx.vectors[0] ?? []), 4) },
    batch32WithContext: {
      totalMs: withCtx.totalMs,
      loadMs: withCtx.loadMs,
      perChunkMs: round(withCtx.totalMs / chunks.length, 1),
      perChunkMsExclLoad: round((withCtx.totalMs - withCtx.loadMs) / chunks.length, 1),
      promptTokens: withCtx.promptTokens,
      tokensPerChunk: round(withCtx.promptTokens / chunks.length, 1),
      batchMsP50: percentile(withCtx.batches, 50),
      batchMsMax: Math.max(...withCtx.batches),
      inputChars: chunks.reduce((s, c) => s + c.embedText.length, 0),
    },
    batch16BodyOnly: {
      totalMs: bodyOnly.totalMs,
      loadMs: bodyOnly.loadMs,
      perChunkMs: round(bodyOnly.totalMs / chunks.length, 1),
      promptTokens: bodyOnly.promptTokens,
      batchMsP50: percentile(bodyOnly.batches, 50),
      batchMsMax: Math.max(...bodyOnly.batches),
      inputChars: chunks.reduce((s, c) => s + c.body.length, 0),
    },
    questions: { count: GOLDEN.length, totalMs: questions.totalMs },
    singleQuestionMs: single.totalMs,
    generate: {
      model: GEN_MODEL,
      numCtx: OLLAMA_NUM_CTX,
      totalMs: genMs,
      loadMs: Math.round((gen.load_duration ?? 0) / 1e6),
    },
    embedAfterGenerate: { totalMs: afterGen.totalMs, loadMs: afterGen.loadMs },
    ollama: {
      before,
      afterEmbed: psAfterEmbed,
      afterEmbedCli: psCliAfterEmbed,
      afterGenerate: psBoth,
      afterGenerateCli: psCliBoth,
      afterReEmbed: psFinalLoaded,
      afterStop: psAfterStop,
    },
  };
  writeJson(SPIKE, 'embed-summary.json', summary);
  log('[S6] 임베딩 요약', summary);
}

// ---------------------------------------------------------------------------
// 4) pgvector + 5) 검색 평가
// ---------------------------------------------------------------------------

function spikeDbUrls(): { admin: string; spike: string } {
  const raw = process.env.DATABASE_URL?.trim();
  if (!raw) fatal('DATABASE_URL 이 설정되지 않았습니다.');
  registerSecret(raw);
  const u = new URL(raw);
  if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.port !== '54339')
    fatal('S6 는 로컬 docker Postgres(localhost:54339)에서만 실행합니다.');
  if (u.password) registerSecret(decodeURIComponent(u.password));
  const admin = new URL(u);
  admin.pathname = '/postgres';
  const spike = new URL(u);
  spike.pathname = `/${SPIKE_DB}`;
  return { admin: admin.toString(), spike: spike.toString() };
}

const vecLiteral = (v: number[]) => `[${v.join(',')}]`;

/** 질문에서 키워드 추출: 문장부호·의문 어미 제거, 흔한 조사 떼기, 2자 이상만 */
export function keywords(question: string): string[] {
  const stop = new Set([
    '무엇',
    '무엇인가',
    '무엇인가요',
    '얼마',
    '얼마인가요',
    '어떻게',
    '어디',
    '어느',
    '있나요',
    '되나요',
    '인가요',
    '몇',
    '알려줘',
    '알려주세요',
    '각각',
    '현재',
  ]);
  return question
    .replace(/[?？.,·"'()]/g, ' ')
    .split(/\s+/)
    .map((w) =>
      w.replace(
        /(은|는|이|가|을|를|의|에|에서|과|와|로|으로|및|인가요|인가|이며|이고|입니까|였나요|했나요)$/u,
        '',
      ),
    )
    .filter((w) => w.length >= 2 && !stop.has(w));
}

interface EvalRow {
  id: string;
  question: string;
  keywords: string[];
  vectorRank: number | null;
  vectorBodyOnlyRank: number | null;
  keywordRank: number | null;
  hybridRank: number | null;
}

async function phasePg(): Promise<void> {
  const emb = readJsonIfExists<{
    rceptNo: string;
    dim: number;
    withCtx: number[][];
    bodyOnly: number[][];
    questions: number[][];
  }>(cacheFile('embeddings.json'));
  const data = readJsonIfExists<{ rceptNo: string; chunks: Chunk[] }>(cacheFile('chunks.json'));
  if (!emb || !data)
    fatal('embeddings.json / chunks.json 이 없습니다. dart, embed 단계를 먼저 실행하세요.');
  if (emb.questions.length !== GOLDEN.length) fatal('골든 질문 수와 질문 임베딩 수가 다릅니다.');
  const urls = spikeDbUrls();

  const admin = new Client({ connectionString: urls.admin });
  await admin.connect();
  const result: Record<string, unknown> = {};
  try {
    const role = await admin.query<{ rolname: string; rolsuper: boolean; rolcreatedb: boolean }>(
      'SELECT rolname, rolsuper, rolcreatedb FROM pg_roles WHERE rolname = current_user',
    );
    result.appRole = role.rows[0];
    result.serverVersion = (await admin.query<{ v: string }>('SELECT version() AS v')).rows[0]?.v;
    result.available = (
      await admin.query(
        "SELECT name, default_version, installed_version FROM pg_available_extensions WHERE name IN ('vector','pg_trgm') ORDER BY name",
      )
    ).rows;
    await admin.query(`DROP DATABASE IF EXISTS ${SPIKE_DB}`);
    await admin.query(
      `CREATE DATABASE ${SPIKE_DB} TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C.UTF-8' LC_CTYPE 'C.UTF-8'`,
    );

    const db = new Client({ connectionString: urls.spike });
    await db.connect();
    try {
      result.extensionCheck = await extensionChecks(db);
      result.load = await loadData(db, data.chunks, emb);
      result.queries = await queryTimings(db, emb.questions);
      result.trgm = (await db.query<{ t: string }>("SELECT show_trgm('매출액 반도체') AS t"))
        .rows[0]?.t;
      result.evaluation = await evaluate(db, data.chunks, emb.questions);
    } finally {
      await db.end();
    }
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS ${SPIKE_DB} WITH (FORCE)`);
    await admin.query('DROP ROLE IF EXISTS dart_spike_app');
    const left = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [SPIKE_DB]);
    result.spikeDbDropped = left.rowCount === 0;
    await admin.end();
  }
  writeJson(SPIKE, 'pg-summary.json', result);
  log('[S6] pg 요약', result);
}

/** 비 superuser 역할로 확장 생성 시도(롤백) → 앱 역할(superuser)로 트랜잭션 안 CREATE EXTENSION + 표 생성 */
async function extensionChecks(db: Client): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};

  // 1) 비 superuser 역할(운영에서 앱 역할이 superuser 가 아닐 때). 확장이 아직 없는 상태에서 시도하고 모두 롤백한다
  await db.query('DROP ROLE IF EXISTS dart_spike_app');
  await db.query('CREATE ROLE dart_spike_app NOLOGIN NOSUPERUSER');
  await db.query(`GRANT CREATE ON DATABASE ${SPIKE_DB} TO dart_spike_app`);
  await db.query('GRANT CREATE, USAGE ON SCHEMA public TO dart_spike_app');
  const tryAs = async (sqlText: string): Promise<string> => {
    await db.query('BEGIN');
    try {
      await db.query('SET LOCAL ROLE dart_spike_app');
      await db.query(sqlText);
      return 'ok';
    } catch (err) {
      return `failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      await db.query('ROLLBACK');
    }
  };
  out.nonSuperuser = {
    createVector: await tryAs('CREATE EXTENSION IF NOT EXISTS vector'),
    createPgTrgm: await tryAs('CREATE EXTENSION IF NOT EXISTS pg_trgm'),
  };
  await db.query('REVOKE ALL ON SCHEMA public FROM dart_spike_app');
  await db.query(`REVOKE ALL ON DATABASE ${SPIKE_DB} FROM dart_spike_app`);
  await db.query('DROP ROLE dart_spike_app');

  // 2) drizzle migrate 처럼 한 트랜잭션 안에서 확장 + 표 생성 (앱 역할)
  await db.query('BEGIN');
  try {
    await db.query('CREATE EXTENSION IF NOT EXISTS vector');
    await db.query(`CREATE TABLE chunk (
      id bigserial PRIMARY KEY,
      report_id integer NOT NULL,
      chunk_no integer NOT NULL,
      body text NOT NULL,
      embedding vector(1024) NOT NULL,
      embedding_body vector(1024)
    )`);
    await db.query('COMMIT');
    out.createExtensionInTx = 'ok';
  } catch (err) {
    await db.query('ROLLBACK');
    out.createExtensionInTx = `failed: ${err instanceof Error ? err.message : String(err)}`;
    throw err;
  }
  out.vectorVersion = (
    await db.query<{ v: string }>(
      "SELECT extversion AS v FROM pg_extension WHERE extname = 'vector'",
    )
  ).rows[0]?.v;
  await db.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
  return out;
}

async function loadData(
  db: Client,
  chunks: Chunk[],
  emb: { withCtx: number[][]; bodyOnly: number[][] },
): Promise<Record<string, unknown>> {
  const t0 = performance.now();
  await db.query('BEGIN');
  for (let i = 0; i < chunks.length; i++) {
    await db.query(
      'INSERT INTO chunk (report_id, chunk_no, body, embedding, embedding_body) VALUES (1, $1, $2, $3, $4)',
      [i, chunks[i]!.body, vecLiteral(emb.withCtx[i]!), vecLiteral(emb.bodyOnly[i]!)],
    );
  }
  await db.query('COMMIT');
  const insertRealMs = Math.round(performance.now() - t0);

  // 규모 확인용 합성 행: 보고서 166개 × 300청크 = 49,800행 (각 성분 균등 난수인 임의 벡터)
  const t1 = performance.now();
  await db.query(`INSERT INTO chunk (report_id, chunk_no, body, embedding)
    SELECT (g / 300) + 2, g % 300, '',
      (SELECT array_agg(random() - 0.5) FROM generate_series(1, 1024) WHERE g IS NOT NULL)::vector
    FROM generate_series(0, 49799) g`);
  const insertSyntheticMs = Math.round(performance.now() - t1);
  await db.query('CREATE INDEX chunk_report_idx ON chunk (report_id, chunk_no)');
  const t2 = performance.now();
  await db.query("SET maintenance_work_mem = '256MB'");
  await db.query(
    'CREATE INDEX chunk_embedding_hnsw ON chunk USING hnsw (embedding vector_cosine_ops)',
  );
  const hnswBuildMs = Math.round(performance.now() - t2);
  const t3 = performance.now();
  await db.query('CREATE INDEX chunk_body_trgm ON chunk USING gin (body gin_trgm_ops)');
  const trgmBuildMs = Math.round(performance.now() - t3);
  await db.query('ANALYZE chunk');
  const sizes = (
    await db.query<{ rows: string; table: string; heap: string; hnsw: string; trgm: string }>(
      `SELECT count(*)::text AS rows,
        pg_size_pretty(pg_total_relation_size('chunk')) AS table,
        pg_size_pretty(pg_relation_size('chunk') + coalesce(pg_total_relation_size(reltoastrelid), 0)) AS heap,
        pg_size_pretty(pg_relation_size('chunk_embedding_hnsw')) AS hnsw,
        pg_size_pretty(pg_relation_size('chunk_body_trgm')) AS trgm
       FROM chunk, pg_class WHERE pg_class.relname = 'chunk' GROUP BY reltoastrelid`,
    )
  ).rows[0];
  const realOnly = (
    await db.query<{ bytes: string }>(
      `SELECT sum(pg_column_size(embedding))::text AS bytes FROM chunk WHERE report_id = 1`,
    )
  ).rows[0]?.bytes;
  return {
    realChunks: chunks.length,
    insertRealMs,
    insertSyntheticMs,
    hnswBuildMs,
    trgmBuildMs,
    sizes,
    realReportVectorBytes: Number(realOnly),
  };
}

async function timed(db: Client, sqlText: string, params: unknown[]): Promise<number> {
  const t = performance.now();
  await db.query(sqlText, params);
  return performance.now() - t;
}

async function queryTimings(db: Client, questions: number[][]): Promise<Record<string, unknown>> {
  const scoped =
    'SELECT id FROM chunk WHERE report_id = 1 ORDER BY embedding <=> $1::vector LIMIT 10';
  const global = 'SELECT id, report_id FROM chunk ORDER BY embedding <=> $1::vector LIMIT 10';
  const runs: Record<string, number[]> = {
    scoped: [],
    global: [],
    scopedHnswPostFilter: [],
    scopedIterative: [],
  };
  const scopedHits: number[] = [];
  for (let rep = 0; rep < 5; rep++) {
    for (const q of questions) {
      const lit = vecLiteral(q);
      runs.scoped!.push(await timed(db, scoped, [lit]));
      runs.global!.push(await timed(db, global, [lit]));
    }
  }
  // 보고서 범위 B-tree 인덱스가 없을 때(트랜잭션 안에서 지우고 롤백) HNSW + 사후 필터가 몇 행을 돌려주는지
  // (기본 hnsw.ef_search=40 → 대상 보고서 비율이 작으면 LIMIT 보다 적게 나온다), 이어서 iterative scan 효과
  await db.query('BEGIN');
  await db.query('DROP INDEX chunk_report_idx');
  const forcedPlan = (
    await db.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${scoped}`, [vecLiteral(questions[0]!)])
  ).rows
    .map((r) => r['QUERY PLAN'])
    .join('\n');
  const forcedCounts: number[] = [];
  for (const q of questions) {
    const t = performance.now();
    forcedCounts.push((await db.query(scoped, [vecLiteral(q)])).rowCount ?? 0);
    runs.scopedHnswPostFilter!.push(performance.now() - t);
  }
  await db.query("SET LOCAL hnsw.iterative_scan = 'relaxed_order'");
  const iterCounts: number[] = [];
  for (const q of questions) {
    const t = performance.now();
    iterCounts.push((await db.query(scoped, [vecLiteral(q)])).rowCount ?? 0);
    runs.scopedIterative!.push(performance.now() - t);
  }
  await db.query('ROLLBACK');
  for (const q of questions)
    scopedHits.push((await db.query(scoped, [vecLiteral(q)])).rowCount ?? 0);

  const plan = async (sqlText: string) =>
    (
      await db.query<{ 'QUERY PLAN': string }>(`EXPLAIN (ANALYZE, BUFFERS) ${sqlText}`, [
        vecLiteral(questions[0]!),
      ])
    ).rows
      .map((r) => r['QUERY PLAN'])
      .join('\n');
  const stats = (xs: number[]) => ({
    n: xs.length,
    p50: percentile(xs, 50),
    p95: percentile(xs, 95),
    max: round(Math.max(...xs), 2),
  });
  return {
    scopedDefault: { ...stats(runs.scoped!), rowsReturned: scopedHits },
    globalHnsw: stats(runs.global!),
    scopedHnswPostFilter: { ...stats(runs.scopedHnswPostFilter!), rowsReturned: forcedCounts },
    scopedHnswPostFilterPlan: forcedPlan,
    scopedIterativeScan: { ...stats(runs.scopedIterative!), rowsReturned: iterCounts },
    scopedPlan: await plan(scoped),
    globalPlan: await plan(global),
  };
}

const RRF_K = 60;

async function evaluate(
  db: Client,
  chunks: Chunk[],
  questions: number[][],
): Promise<Record<string, unknown>> {
  // chunk_no → 그 청크가 덮는 문단 키(fileSeq:paraId)
  const covers = (chunkNo: number, gold: string[]) => {
    const c = chunks[chunkNo]!;
    return gold.some((g) => {
      const [fs, pid] = g.split(':');
      return Number(fs) === c.fileSeq && c.paraIds.includes(pid!);
    });
  };
  const firstHit = (ranked: number[], gold: string[]) => {
    const idx = ranked.findIndex((n) => covers(n, gold));
    return idx < 0 ? null : idx + 1;
  };
  const rows: EvalRow[] = [];
  /** 키워드(pg_trgm) 다리 질의 시간 (보고서 1건 범위, 전수 계산) */
  const kwMs: number[] = [];
  for (let i = 0; i < GOLDEN.length; i++) {
    const g = GOLDEN[i]!;
    const lit = vecLiteral(questions[i]!);
    const vec = (
      await db.query<{ chunk_no: number }>(
        'SELECT chunk_no FROM chunk WHERE report_id = 1 ORDER BY embedding <=> $1::vector LIMIT 50',
        [lit],
      )
    ).rows.map((r) => r.chunk_no);
    const vecBody = (
      await db.query<{ chunk_no: number }>(
        'SELECT chunk_no FROM chunk WHERE report_id = 1 ORDER BY embedding_body <=> $1::vector LIMIT 50',
        [lit],
      )
    ).rows.map((r) => r.chunk_no);
    const kws = keywords(g.question);
    const tKw = performance.now();
    const kw = (
      await db.query<{ chunk_no: number; s: number }>(
        `SELECT chunk_no, (SELECT sum(word_similarity(k, body)) FROM unnest($1::text[]) k) AS s
         FROM chunk WHERE report_id = 1 ORDER BY s DESC, chunk_no LIMIT 50`,
        [kws],
      )
    ).rows.map((r) => r.chunk_no);
    kwMs.push(performance.now() - tKw);
    const fused = new Map<number, number>();
    vec.forEach((n, r) => fused.set(n, (fused.get(n) ?? 0) + 1 / (RRF_K + r + 1)));
    kw.forEach((n, r) => fused.set(n, (fused.get(n) ?? 0) + 1 / (RRF_K + r + 1)));
    const hybrid = [...fused.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map((e) => e[0]);
    rows.push({
      id: g.id,
      question: g.question,
      keywords: kws,
      vectorRank: firstHit(vec, g.gold),
      vectorBodyOnlyRank: firstHit(vecBody, g.gold),
      keywordRank: firstHit(kw, g.gold),
      hybridRank: firstHit(hybrid, g.gold),
    });
  }
  const hitAt = (key: keyof EvalRow, k: number) =>
    rows.filter((r) => typeof r[key] === 'number' && (r[key] as number) <= k).length;
  const mrr = (key: keyof EvalRow) =>
    round(
      rows.reduce((s, r) => s + (typeof r[key] === 'number' ? 1 / (r[key] as number) : 0), 0) /
        rows.length,
      3,
    );
  const summary: Record<string, unknown> = {};
  for (const key of ['vectorRank', 'vectorBodyOnlyRank', 'keywordRank', 'hybridRank'] as const)
    summary[key] = { top5: hitAt(key, 5), top10: hitAt(key, 10), mrr: mrr(key) };
  return {
    n: rows.length,
    summary,
    keywordQueryMs: {
      p50: percentile(kwMs, 50),
      p95: percentile(kwMs, 95),
      max: round(Math.max(...kwMs), 2),
    },
    rows,
  };
}

// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs();
  const phase = args.get('phase')?.at(-1) ?? 'all';
  if (!['dart', 'embed', 'pg', 'all'].includes(phase)) fatal(`알 수 없는 --phase: ${phase}`);
  if (phase === 'dart' || phase === 'all') await phaseDart();
  if (phase === 'embed' || phase === 'all') await phaseEmbed();
  if (phase === 'pg' || phase === 'all') await phasePg();
  const file = writeJson(SPIKE, 'summary.json', {
    generatedAt: new Date().toISOString(),
    phase,
    dartCallsThisRun: dartCalls,
  });
  finish(SPIKE, file);
}

main().catch((err: unknown) => {
  // 예외가 나도 모델을 내린다 (GPU 사용 최소화). fatal() 경로는 'exit' 핸들러가 맡는다.
  unloadModels();
  fatal(maskString(err instanceof Error ? err.message : String(err)));
});
