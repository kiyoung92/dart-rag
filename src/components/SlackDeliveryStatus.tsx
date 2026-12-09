// 상태 화면의 Slack 전송 섹션 (M4 D8, AC33).
// - 워커가 보고한 Slack 사용 여부(사용 중 / 사용 안 함 / 워커 보고 없음)와 보고 시각
// - 전송 상태별 건수 (한국어 라벨)
// - 결과 불명·실패 최근 항목 (공시 상세 링크, 오류 문구). 오류는 고정 코드에서 만든 문구만 보여 준다
//   항목 목록은 관리자 전용이다 (M6, ADR-047). 방문자에게는 서버가 빈 배열을 주며, 목록 대신 안내 문구를 보여 준다
// - 외부 텍스트(회사명·보고서명)는 React 텍스트 노드로만 렌더링한다
import Link from 'next/link';
import {
  ADMIN_DETAILS_HIDDEN_NOTICE,
  DELIVERY_STATUS_KEYS,
  DELIVERY_STATUS_LABELS,
  type DeliveryStatus,
  type SlackStatusDTO,
} from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { Badge, type BadgeTone } from './ui/Badge';

const numberFormat = new Intl.NumberFormat('ko-KR');

const COUNT_TONES: Record<DeliveryStatus, BadgeTone> = {
  pending: 'neutral',
  sending: 'info',
  sent: 'success',
  failed: 'danger',
  unknown: 'warning',
  skipped: 'neutral',
};

function EnabledState({ enabled }: { enabled: boolean | null }) {
  if (enabled === true) return <Badge tone="success">사용 중</Badge>;
  if (enabled === false) return <Badge tone="neutral">사용 안 함 (Slack 미설정)</Badge>;
  return <Badge tone="warning">워커 보고 없음</Badge>;
}

export function SlackDeliveryStatus({
  slack,
  adminDetails,
}: {
  slack: SlackStatusDTO;
  /** 관리자 화면이면 true (최근 항목 목록 표시) */
  adminDetails: boolean;
}) {
  return (
    <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="font-medium text-slate-700">Slack 알림</span>
        <EnabledState enabled={slack.enabled} />
        <span className="text-xs text-slate-600">
          워커 보고:{' '}
          {slack.reportedAt ? (
            <time dateTime={toIsoAttribute(slack.reportedAt)}>
              {formatKstDateTime(slack.reportedAt)} (KST)
            </time>
          ) : (
            '없음'
          )}
        </span>
      </p>

      <div>
        <h3 className="mb-2 text-sm font-semibold text-slate-800">전송 상태별 건수</h3>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {DELIVERY_STATUS_KEYS.map((key) => (
            <div
              key={key}
              className="rounded-md border border-slate-200 px-3 py-2"
              data-testid={`slack-count-${key}`}
            >
              <dt>
                <Badge tone={COUNT_TONES[key]}>{DELIVERY_STATUS_LABELS[key]}</Badge>
              </dt>
              <dd className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
                {numberFormat.format(slack.counts[key] ?? 0)}건
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <div>
        <h3 className="mb-2 text-sm font-semibold text-slate-800">결과 불명·실패 최근 항목</h3>
        {!adminDetails ? (
          <p className="text-sm text-slate-600" data-testid="slack-issues-hidden">
            {ADMIN_DETAILS_HIDDEN_NOTICE}
          </p>
        ) : slack.recentIssues.length > 0 ? (
          <ul aria-label="결과 불명·실패 전송" className="divide-y divide-slate-100">
            {slack.recentIssues.map((issue) => (
              <li
                key={issue.alertId}
                className="flex flex-col gap-1 py-2 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3"
                data-testid="slack-issue"
              >
                <Badge tone={issue.status === 'unknown' ? 'warning' : 'danger'}>
                  {DELIVERY_STATUS_LABELS[issue.status]}
                </Badge>
                <span className="min-w-0 break-words">
                  <span className="font-medium text-slate-900">{issue.corpName}</span>{' '}
                  <Link
                    href={`/filings/${issue.rceptNo}`}
                    className="rounded font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800"
                  >
                    {issue.reportNm}
                    <span className="sr-only"> 상세 보기</span>
                  </Link>
                </span>
                {issue.lastErrorLabel ? (
                  <span className="text-xs text-slate-700">{issue.lastErrorLabel}</span>
                ) : null}
                <time
                  dateTime={toIsoAttribute(issue.updatedAt)}
                  className="text-xs text-slate-600 tabular-nums"
                >
                  {formatKstDateTime(issue.updatedAt)} (KST)
                </time>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-600">결과 불명이나 실패한 전송이 없습니다.</p>
        )}
      </div>

      <p className="text-xs text-slate-600">
        결과 불명은 중복 전송을 막기 위해 다시 보내지 않습니다. 앱 안의 알림은 Slack 전송 결과와
        관계없이 알림함에 표시됩니다.
      </p>
    </div>
  );
}
