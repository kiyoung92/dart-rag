// 원문 파일 바이트 디코딩 (ADR-017, 워커 전용).
// - BOM 이 있으면 그 인코딩 (UTF-8 / UTF-16 LE / UTF-16 BE)
// - 없으면 선언(charset/encoding)과 관계없이 먼저 엄격한 UTF-8 로 시도한다
//   (스파이크 S3: euc-kr 을 선언하지만 실제로는 UTF-8 인 HTML 이 있다)
// - UTF-8 이 아니면 EUC-KR 로 폴백한다

export type DocumentEncoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'euc-kr';

export interface DecodedDocument {
  encoding: DocumentEncoding;
  text: string;
}

export function decodeDocumentBytes(bytes: Uint8Array): DecodedDocument {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: 'utf-8-bom', text: new TextDecoder('utf-8').decode(bytes.subarray(3)) };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { encoding: 'utf-16le', text: new TextDecoder('utf-16le').decode(bytes.subarray(2)) };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { encoding: 'utf-16be', text: new TextDecoder('utf-16be').decode(bytes.subarray(2)) };
  }
  try {
    return { encoding: 'utf-8', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { encoding: 'euc-kr', text: new TextDecoder('euc-kr').decode(bytes) };
  }
}
