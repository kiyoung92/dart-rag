// KST(Asia/Seoul) 표시 포맷 (브라우저·서버 공용, isomorphic).
// 서버 모듈(src/core, src/db 등)을 import 하지 않는다.
// - 시각(ISO 8601 UTC 문자열 또는 Date) → KST 표시
// - 영업일 날짜('YYYY-MM-DD', 이미 KST) → 시간대 변환 없이 표시

const TIME_ZONE = 'Asia/Seoul';

const dateTimeFormatter = new Intl.DateTimeFormat('ko-KR', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

const dateFormatter = new Intl.DateTimeFormat('ko-KR', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function toDate(value: string | Date): Date | null {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function partsOf(formatter: Intl.DateTimeFormat, d: Date): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of formatter.formatToParts(d)) out[p.type] = p.value;
  return out;
}

/** 시각 → 'YYYY-MM-DD HH:mm' (KST, 24시간제). 잘못된 값이면 '' */
export function formatKstDateTime(value: string | Date | null | undefined): string {
  if (value === null || value === undefined) return '';
  const d = toDate(value);
  if (!d) return '';
  const p = partsOf(dateTimeFormatter, d);
  // 일부 런타임은 자정을 '24' 로 표기한다
  const hour = p.hour === '24' ? '00' : p.hour;
  return `${p.year}-${p.month}-${p.day} ${hour}:${p.minute}`;
}

/** 시각 → 'YYYY-MM-DD' (KST). 잘못된 값이면 '' */
export function formatKstDateOfInstant(value: string | Date | null | undefined): string {
  if (value === null || value === undefined) return '';
  const d = toDate(value);
  if (!d) return '';
  const p = partsOf(dateFormatter, d);
  return `${p.year}-${p.month}-${p.day}`;
}

const BUSINESS_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 영업일 날짜 'YYYY-MM-DD'(KST) → 'YYYY.MM.DD' 표시. 형식이 다르면 입력 그대로 */
export function formatBusinessDate(value: string | null | undefined): string {
  if (!value) return '';
  const m = BUSINESS_DATE_RE.exec(value);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : value;
}

/** <time dateTime> 속성용 ISO 문자열 (잘못된 값이면 undefined) */
export function toIsoAttribute(value: string | Date | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const d = toDate(value);
  return d ? d.toISOString() : undefined;
}
