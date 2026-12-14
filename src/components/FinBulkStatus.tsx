// 재무 주요계정 일괄 적재(fin.bulk_load) 현황 (상태 화면, P3-M1). 서버 컴포넌트다.
// - 사업연도별 데이터 있는 회사 수·마지막 완료 시각·상태·실패 배치 수와 활성 작업 상태는 모두에게 보인다.
// - 배치별 실패 진단(corp_code 범위·크기·오류)은 관리자 화면(showFailures)에서만 그린다 (ADR-047).
//   방문자에게는 서버가 failures 를 null 로 주고, page.tsx 도 관리자일 때만 넘긴다.
// - 좁은 화면(375px)에서는 표를 키보드로 스크롤할 수 있는 영역에 넣는다.
import {
  FIN_LOAD_STATUS_LABELS,
  FIN_STOP_REASON_LABELS,
  type FinBulkStatusDTO,
  type FinLoadStatus,
  type FinStopReason,
} from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { Badge, type BadgeTone } from './ui/Badge';

const numberFormat = new Intl.NumberFormat('ko-KR');

const STATUS_TONES: Record<FinLoadStatus, BadgeTone> = {
  running: 'info',
  paused: 'warning',
  completed: 'success',
  failed: 'danger',
};

const JOB_LABELS: Record<'queued' | 'running', string> = {
  queued: '대기 중',
  running: '실행 중',
};

/** 관리자 화면에서만 받는 배치 실패 1건 (화면에 필요한 필드만) */
export interface FinBulkFailureView {
  firstCorpCode: string;
  lastCorpCode: string;
  size: number;
  errorClass: string;
  dartStatus: string | null;
  errorLabel: string;
  failedAt: string;
}

/** 기간별 표시 값. failures 는 관리자가 아니면 null 이다 */
export interface FinBulkPeriodView {
  bsnsYear: number;
  reprtCode: string;
  status: FinLoadStatus;
  stopReason: FinStopReason | null;
  corpCount: number;
  lastCompletedAt: string | null;
  batchesFailed: number;
  failures: FinBulkFailureView[] | null;
}

export interface FinBulkStatusProps {
  job: FinBulkStatusDTO['job'];
  periods: FinBulkPeriodView[];
  /** 관리자 화면이면 true (배치 실패 목록·시작 안내 표시) */
  showFailures: boolean;
}

function JobLine({ job }: { job: FinBulkStatusDTO['job'] }) {
  return (
    <p className="text-sm" data-testid="fin-job">
      <span className="text-slate-600">적재 작업:</span>{' '}
      {job ? (
        <Badge tone={job === 'running' ? 'info' : 'neutral'}>{JOB_LABELS[job]}</Badge>
      ) : (
        '없음'
      )}
    </p>
  );
}

function FailureList({ periods }: { periods: FinBulkPeriodView[] }) {
  const withFailures = periods.filter((p) => p.failures && p.failures.length > 0);
  return (
    <div className="space-y-3" data-testid="fin-failures">
      <h3 id="fin-failures-heading" className="text-sm font-semibold text-slate-800">
        실패 배치 (관리자 전용)
      </h3>
      {withFailures.length === 0 ? (
        <p className="text-sm text-slate-600">기록된 실패 배치가 없습니다.</p>
      ) : (
        withFailures.map((p) => (
          <div key={`${p.bsnsYear}-${p.reprtCode}`}>
            <h4 className="text-xs font-semibold text-slate-700">{p.bsnsYear} 사업연도</h4>
            <ul className="mt-1 space-y-1 text-xs text-slate-700">
              {(p.failures ?? []).map((f, i) => (
                <li
                  key={`${f.firstCorpCode}-${f.failedAt}-${i}`}
                  className="break-words"
                  data-testid="fin-failure"
                >
                  <span className="font-mono">
                    {f.firstCorpCode}–{f.lastCorpCode}
                  </span>{' '}
                  · {numberFormat.format(f.size)}개 회사 · {f.errorLabel} (코드 {f.errorClass}
                  {/* 라벨에 상태 코드가 이미 있으면 중복해서 붙이지 않는다 */}
                  {f.dartStatus && !f.errorLabel.includes(f.dartStatus)
                    ? `, 상태 코드 ${f.dartStatus}`
                    : ''}
                  ) ·{' '}
                  <time dateTime={toIsoAttribute(f.failedAt)}>{formatKstDateTime(f.failedAt)}</time>{' '}
                  (KST)
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </div>
  );
}

export function FinBulkStatus({ job, periods, showFailures }: FinBulkStatusProps) {
  if (periods.length === 0) {
    return (
      <div className="space-y-2">
        <JobLine job={job} />
        <p className="text-sm text-slate-600" data-testid="fin-empty">
          재무 데이터를 아직 불러오지 않았습니다.
        </p>
        {showFailures ? (
          <p className="text-xs text-slate-600" data-testid="fin-empty-admin-hint">
            {"관리 작업의 '재무 데이터 지금 갱신'으로 시작할 수 있습니다."}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <JobLine job={job} />
      <div
        className="overflow-x-auto rounded"
        tabIndex={0}
        role="region"
        aria-label="사업연도별 재무 데이터 적재 현황 표 (가로 스크롤)"
        data-testid="fin-table-region"
      >
        <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
          <caption className="sr-only">사업연도별 재무 데이터 적재 현황</caption>
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-600">
              <th scope="col" className="py-2 pr-3 font-semibold">
                사업연도
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                데이터 있는 회사
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                마지막 완료 (KST)
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                상태
              </th>
              <th scope="col" className="py-2 font-semibold">
                실패 배치
              </th>
            </tr>
          </thead>
          <tbody>
            {periods.map((p) => (
              <tr
                key={`${p.bsnsYear}-${p.reprtCode}`}
                className="border-b border-slate-100 align-top"
                data-testid="fin-period-row"
              >
                <td className="py-2 pr-3 font-medium tabular-nums">{p.bsnsYear}</td>
                <td className="py-2 pr-3 tabular-nums">{numberFormat.format(p.corpCount)}개</td>
                <td className="py-2 pr-3 tabular-nums">
                  {p.lastCompletedAt ? (
                    <time dateTime={toIsoAttribute(p.lastCompletedAt)}>
                      {formatKstDateTime(p.lastCompletedAt)}
                    </time>
                  ) : (
                    <span className="text-slate-600">없음</span>
                  )}
                </td>
                <td className="py-2 pr-3">
                  <Badge tone={STATUS_TONES[p.status]}>{FIN_LOAD_STATUS_LABELS[p.status]}</Badge>
                  {p.stopReason ? (
                    <span
                      className="mt-1 block text-xs text-slate-600"
                      data-testid="fin-stop-reason"
                    >
                      사유: {FIN_STOP_REASON_LABELS[p.stopReason]}
                    </span>
                  ) : null}
                </td>
                <td className="py-2 tabular-nums">{numberFormat.format(p.batchesFailed)}개</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {showFailures ? <FailureList periods={periods} /> : null}
    </div>
  );
}
