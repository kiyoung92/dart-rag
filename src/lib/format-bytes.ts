// 바이트 수를 사람이 읽기 쉬운 단위(B/KB/MB/GB)로 바꾼다 (상태 화면의 원문 ZIP 보관 용량, M6 Q6).
// - 1024 단위를 쓴다. B 는 정수, 그 밖에는 소수 첫째 자리까지 (ko-KR 숫자 형식).
// - 음수·NaN 등 잘못된 값은 0 B 로 표시한다.

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

const integerFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
const decimalFormat = new Intl.NumberFormat('ko-KR', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 1,
});

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  // 반올림 결과가 1024 가 되면 다음 단위로 올린다 (예: 1023.96 KB → 1 MB)
  if (unit > 0 && unit < UNITS.length - 1 && Math.round(value * 10) / 10 >= 1024) {
    value /= 1024;
    unit += 1;
  }
  const formatted = unit === 0 ? integerFormat.format(value) : decimalFormat.format(value);
  return `${formatted} ${UNITS[unit]}`;
}
