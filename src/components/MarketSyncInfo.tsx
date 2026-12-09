// 시장 구분(corp_cls) 일괄 갱신 현황: 시장 미확인 상장사 수, 마지막 성공 시각, 최근 실행 결과
import {
  isMarketSyncErrorCode,
  MARKET_SYNC_ERROR_LABELS,
  MARKET_SYNC_STATUS_LABELS,
  type MarketSyncDTO,
} from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { Badge, type BadgeTone } from './ui/Badge';

/** 오류 코드 → 한국어 라벨. 알 수 없는 코드(이후 버전 값 등)는 코드를 함께 보여 준다 */
export function marketSyncErrorLabel(code: string): string {
  return isMarketSyncErrorCode(code) ? MARKET_SYNC_ERROR_LABELS[code] : `기타 오류 (${code})`;
}

const numberFormat = new Intl.NumberFormat('ko-KR');

const STATUS_TONES: Record<MarketSyncDTO['status'], BadgeTone> = {
  running: 'info',
  success: 'success',
  partial: 'warning',
  halted: 'warning',
  failed: 'danger',
};

export interface MarketSyncInfoProps {
  lastSyncAt: string | null;
  unknownListedCount: number;
  lastRun: MarketSyncDTO | null;
}

export function MarketSyncInfo({ lastSyncAt, unknownListedCount, lastRun }: MarketSyncInfoProps) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
      <dt className="text-slate-600">시장 미확인 상장사</dt>
      <dd className="tabular-nums">{numberFormat.format(unknownListedCount)}개</dd>
      <dt className="text-slate-600">마지막 갱신</dt>
      <dd className="tabular-nums">
        {lastSyncAt ? (
          <>
            <time dateTime={toIsoAttribute(lastSyncAt)}>{formatKstDateTime(lastSyncAt)}</time> (KST)
          </>
        ) : (
          '없음'
        )}
      </dd>
      <dt className="text-slate-600">최근 실행</dt>
      <dd>
        {lastRun ? (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone={STATUS_TONES[lastRun.status]}>
              {MARKET_SYNC_STATUS_LABELS[lastRun.status]}
            </Badge>
            <span className="text-xs text-slate-600 tabular-nums">
              <time dateTime={toIsoAttribute(lastRun.startedAt)}>
                {formatKstDateTime(lastRun.startedAt)}
              </time>{' '}
              시작 · 갱신 {numberFormat.format(lastRun.updatedCount)}개
              {lastRun.error ? ` · 사유: ${marketSyncErrorLabel(lastRun.error)}` : ''}
            </span>
          </span>
        ) : (
          '없음'
        )}
      </dd>
    </dl>
  );
}
