// KST(Asia/Seoul, UTC+9, 서머타임 없음) 날짜 계산 유틸.
// 한국은 1988년 이후 서머타임이 없으므로 고정 오프셋 산술로 결정적으로 계산한다.

export const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const COMPACT_DATE_RE = /^(\d{4})(\d{2})(\d{2})$/;

export interface KstParts {
  year: number;
  /** 1–12 */
  month: number;
  /** 1–31 */
  day: number;
  /** 0–23 */
  hour: number;
  /** 0–59 */
  minute: number;
  /** ISO 요일: 1=월 … 7=일 */
  isoWeekday: number;
}

/** UTC 시각을 KST 벽시계 구성요소로 변환 */
export function kstParts(at: Date): KstParts {
  const shifted = new Date(at.getTime() + KST_OFFSET_MS);
  const jsDay = shifted.getUTCDay(); // 0=일
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    isoWeekday: jsDay === 0 ? 7 : jsDay,
  };
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** KST 기준 날짜 문자열 'YYYY-MM-DD' */
export function toKstDate(at: Date): string {
  const p = kstParts(at);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** 'YYYY-MM-DD' → OpenDART 형식 'YYYYMMDD' */
export function toCompactDate(kstDate: string): string {
  assertKstDate(kstDate);
  return kstDate.replaceAll('-', '');
}

/** OpenDART 형식 'YYYYMMDD' → 'YYYY-MM-DD' */
export function fromCompactDate(compact: string): string {
  const m = COMPACT_DATE_RE.exec(compact);
  if (!m) throw new RangeError(`잘못된 날짜 형식(YYYYMMDD): ${compact}`);
  const result = `${m[1]}-${m[2]}-${m[3]}`;
  assertKstDate(result);
  return result;
}

/** 'YYYY-MM-DD' 형식 및 실재 날짜 여부 검사 */
export function isKstDate(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function assertKstDate(value: string): void {
  if (!isKstDate(value)) throw new RangeError(`잘못된 날짜 형식(YYYY-MM-DD): ${value}`);
}

/** KST 날짜에 n일을 더한다 (음수 가능) */
export function addKstDays(kstDate: string, days: number): string {
  assertKstDate(kstDate);
  const [y, m, d] = kstDate.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/** 두 KST 날짜 사이의 일수 (to − from, 음수 가능) */
export function kstDaysBetween(fromKstDate: string, toKstDate: string): number {
  assertKstDate(fromKstDate);
  assertKstDate(toKstDate);
  const [fy, fm, fd] = fromKstDate.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = toKstDate.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / DAY_MS);
}

/** KST 날짜의 특정 시:분(KST)에 해당하는 UTC 시각 */
export function kstDateTimeToUtc(kstDate: string, hour = 0, minute = 0): Date {
  assertKstDate(kstDate);
  const [y, m, d] = kstDate.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, hour, minute) - KST_OFFSET_MS);
}

/** KST 기준 당일 00:00 에 해당하는 UTC 시각 */
export function kstStartOfDay(at: Date): Date {
  return kstDateTimeToUtc(toKstDate(at));
}
