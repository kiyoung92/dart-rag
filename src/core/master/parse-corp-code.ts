// corpCode.xml ZIP 파서 (스파이크 S1 / ADR-013).
// - ZIP 안의 단일 엔트리 CORPCODE.xml (약 30MB, UTF-8) 을 메모리에서 해제한다 (디스크 기록 없음).
// - htmlparser2 SAX(xmlMode) 로 <list> 행을 읽는다. 외부 엔티티는 확장하지 않는다.
// - 정규화: corp_code 8자리 숫자만 허용, stock_code 는 trim·대문자화 후 /^[0-9A-Z]{6}$/ 이면 유지
//   (공백 1칸 등 그 외는 null), modify_date YYYYMMDD → YYYY-MM-DD, 회사명은 NFC + trim.
// - 같은 corp_code 가 여러 번 나오면 마지막 행을 사용한다.
// - 엔트리 수(64개)와 .xml 엔트리 선언 크기 합계(200 MiB)에 상한을 둔다.

import { unzipSync } from 'fflate';
import { Parser } from 'htmlparser2';

export interface CorpRecord {
  corpCode: string;
  corpName: string;
  corpNameEng: string | null;
  stockCode: string | null;
  /** 'YYYY-MM-DD' */
  modifyDate: string | null;
}

export interface ParseCorpCodeResult {
  records: CorpRecord[];
  /** 형식이 잘못되어 버린 행 수 */
  skipped: number;
  /** 사용한 ZIP 엔트리 이름 */
  entryName: string;
}

/** ZIP 엔트리 해제 후 최대 크기 (실제 약 30MB, 여유 포함) */
export const MAX_CORP_CODE_XML_BYTES = 200 * 1024 * 1024;

/** ZIP 엔트리 수 상한 (실제는 1개). 넘으면 압축 폭탄 등 비정상 파일로 보고 거부한다 */
export const MAX_CORP_CODE_ZIP_ENTRIES = 64;

export class CorpCodeParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CorpCodeParseError';
  }
}

const STOCK_CODE_RE = /^[0-9A-Z]{6}$/;
const CORP_CODE_RE = /^[0-9]{8}$/;

/** stock_code 정규화: 영숫자 6자(대문자)만 유지, 그 외(공백 등)는 null */
export function normalizeStockCode(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim().toUpperCase();
  return STOCK_CODE_RE.test(v) ? v : null;
}

function normalizeName(value: string | undefined): string {
  return (value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}

function normalizeModifyDate(value: string | undefined): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec((value ?? '').trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d)
    return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** 바이트 디코딩: 유효한 UTF-8 이면 UTF-8, 아니면 EUC-KR 폴백 (ADR-017) */
export function decodeXmlBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('euc-kr').decode(bytes);
  }
}

/** XML 텍스트에서 회사 행을 읽는다 */
export function parseCorpCodeXml(xml: string): { records: CorpRecord[]; skipped: number } {
  const byCode = new Map<string, CorpRecord>();
  let skipped = 0;
  let row: Record<string, string> | null = null;
  let field: string | null = null;
  let buf = '';

  const parser = new Parser(
    {
      onopentag(name) {
        const tag = name.toLowerCase();
        if (tag === 'list') {
          row = {};
          field = null;
        } else if (row) {
          field = tag;
          buf = '';
        }
      },
      ontext(text) {
        if (row && field) buf += text;
      },
      onclosetag(name) {
        const tag = name.toLowerCase();
        if (row && field === tag) {
          row[tag] = buf;
          field = null;
          return;
        }
        if (tag === 'list' && row) {
          const r: Record<string, string> = row;
          row = null;
          const corpCode = (r.corp_code ?? '').trim();
          const corpName = normalizeName(r.corp_name);
          if (!CORP_CODE_RE.test(corpCode) || corpName === '') {
            skipped++;
            return;
          }
          const eng = normalizeName(r.corp_eng_name);
          byCode.set(corpCode, {
            corpCode,
            corpName,
            corpNameEng: eng === '' ? null : eng,
            stockCode: normalizeStockCode(r.stock_code),
            modifyDate: normalizeModifyDate(r.modify_date),
          });
        }
      },
    },
    { xmlMode: true, decodeEntities: true },
  );
  parser.write(xml);
  parser.end();
  return { records: [...byCode.values()], skipped };
}

/** corpCode ZIP 바이트에서 회사 행을 읽는다 */
export function parseCorpCodeZip(zipBytes: Uint8Array): ParseCorpCodeResult {
  let entries: Record<string, Uint8Array>;
  let oversized = false;
  let tooManyEntries = false;
  let entryCount = 0;
  // 받아들인 .xml 엔트리들의 선언 크기 합계 (여러 엔트리로 나눠 상한을 우회하는 것을 막는다)
  let acceptedXmlBytes = 0;
  try {
    entries = unzipSync(zipBytes, {
      filter: (file) => {
        // 모든 엔트리를 센다. 한 번 거부 사유가 생기면 이후 엔트리는 해제하지 않는다
        entryCount++;
        if (entryCount > MAX_CORP_CODE_ZIP_ENTRIES) tooManyEntries = true;
        if (tooManyEntries || oversized) return false;
        if (!file.name.toLowerCase().endsWith('.xml')) return false;
        if (
          file.originalSize > MAX_CORP_CODE_XML_BYTES ||
          acceptedXmlBytes + file.originalSize > MAX_CORP_CODE_XML_BYTES
        ) {
          oversized = true;
          return false;
        }
        acceptedXmlBytes += file.originalSize;
        return true;
      },
    });
  } catch {
    throw new CorpCodeParseError('corpCode ZIP 을 해제할 수 없습니다.');
  }
  if (tooManyEntries) {
    throw new CorpCodeParseError('corpCode ZIP 의 엔트리 수가 허용 범위를 초과합니다.');
  }
  if (oversized) throw new CorpCodeParseError('corpCode XML 엔트리가 허용 크기를 초과합니다.');
  const names = Object.keys(entries);
  const entryName =
    names.find((n) => n.toLowerCase() === 'corpcode.xml') ?? names.sort()[0] ?? undefined;
  if (!entryName) throw new CorpCodeParseError('corpCode ZIP 에 XML 엔트리가 없습니다.');
  const data = entries[entryName]!;
  if (data.byteLength > MAX_CORP_CODE_XML_BYTES) {
    throw new CorpCodeParseError('corpCode XML 엔트리가 허용 크기를 초과합니다.');
  }
  const { records, skipped } = parseCorpCodeXml(decodeXmlBytes(data));
  if (records.length === 0) throw new CorpCodeParseError('corpCode XML 에 회사 행이 없습니다.');
  return { records, skipped, entryName };
}
