// 테스트용 RFC 4180 CSV 파서 (P3-M4): 작성기(src/lib/compare-csv.ts)와 독립적으로 왕복을 검증한다.
// 큰따옴표 필드 안의 쉼표·줄바꿈·"" 이스케이프를 처리하고, 줄바꿈은 CRLF 만 레코드 구분으로 본다.

export function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && input[i + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** 내려받은 바이트 → (BOM 확인 후) 표 */
export function parseCsvBytes(bytes: Uint8Array): { hasBom: boolean; rows: string[][] } {
  const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const text = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(bytes);
  return { hasBom, rows: parseCsv(hasBom ? text.slice(1) : text) };
}
