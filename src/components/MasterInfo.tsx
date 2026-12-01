// 회사 마스터 현황 (행 수, 마지막 동기화 시각)
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';

const numberFormat = new Intl.NumberFormat('ko-KR');

export function MasterInfo({
  rowCount,
  lastSyncAt,
}: {
  rowCount: number;
  lastSyncAt: string | null;
}) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
      <dt className="text-slate-600">등록 회사 수</dt>
      <dd className="tabular-nums">{numberFormat.format(rowCount)}개</dd>
      <dt className="text-slate-600">마지막 동기화</dt>
      <dd className="tabular-nums">
        {lastSyncAt ? (
          <>
            <time dateTime={toIsoAttribute(lastSyncAt)}>{formatKstDateTime(lastSyncAt)}</time> (KST)
          </>
        ) : (
          '없음'
        )}
      </dd>
    </dl>
  );
}
