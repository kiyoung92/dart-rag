// 지분·주주 데이터 적재(ownership.refresh) 현황 (상태 화면, P4-M1 P4-19). 서버 컴포넌트다.
// - 출처별 데이터 있는 회사 수·마지막 성공 시각·실패 항목 수, 활성 작업 수, 마지막 실행 결과(보류 사유 포함)는 모두에게 보인다.
// - 항목별 실패 진단(회사·출처·연도·오류 코드·OpenDART 상태 코드)은 관리자 화면(showFailures)에서만 그린다 (ADR-047).
//   방문자에게는 서버가 failures 를 null 로 주고(쿼리도 실행하지 않는다), page.tsx 도 관리자일 때만 넘긴다.
// - 이 섹션에는 관리자 버튼이 없다 ("지금 갱신" 버튼은 P4-M2).
// - 좁은 화면(375px)에서는 표를 키보드로 스크롤할 수 있는 영역에 넣는다.
import {
  OWNERSHIP_RUN_OUTCOME_LABELS,
  OWNERSHIP_STOP_REASON_LABELS,
  type OwnershipRunOutcome,
  type OwnershipStatusDTO,
  type OwnershipStopReason,
} from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { Badge, type BadgeTone } from './ui/Badge';
import { Notice } from './ui/Notice';

const numberFormat = new Intl.NumberFormat('ko-KR');

const OUTCOME_TONES: Record<OwnershipRunOutcome, BadgeTone> = {
  completed: 'success',
  noop: 'neutral',
  deferred: 'warning',
  yielded: 'info',
};

/** 출처별 공개 집계 (화면에 필요한 필드만) */
export interface OwnershipSourceView {
  source: string;
  label: string;
  corpsWithData: number;
  lastSuccessAt: string | null;
  failedItems: number;
}

/** 관리자 화면에서만 받는 항목 실패 1건 */
export interface OwnershipFailureView {
  corpCode: string;
  corpName: string;
  /** 출처의 한국어 이름 */
  sourceLabel: string;
  bsnsYear: number | null;
  errorClass: string;
  dartStatus: string | null;
  errorLabel: string;
  consecutiveFailures: number;
  attemptedAt: string;
}

export interface OwnershipStatusProps {
  job: OwnershipStatusDTO['job'];
  run: OwnershipStatusDTO['run'];
  sources: OwnershipSourceView[];
  /** 관리자 화면이 아니면 null */
  failures: OwnershipFailureView[] | null;
  /** 관리자 화면이면 true (항목 실패 목록 표시) */
  showFailures: boolean;
}

function KstTime({ iso }: { iso: string }) {
  return (
    <>
      <time dateTime={toIsoAttribute(iso)}>{formatKstDateTime(iso)}</time> (KST)
    </>
  );
}

/**
 * 보류 안내의 재개 조건 문구 (사유별).
 * - halt (호출 한도 초과·인증키 오류·점검): 운영자가 호출 중단을 해제하면 자동 재개
 * - soft_cap: 일일 상한이 초기화되는 다음 날(KST) 자동 재개
 * - 그 외(취소·사유 없음): 중립 문구
 */
function deferredResumeText(reason: OwnershipStopReason | null): string {
  switch (reason) {
    case 'rate_limited':
    case 'config_error':
    case 'maintenance':
      return 'OpenDART 호출 중단이 해제되면 자동으로 재개합니다.';
    case 'soft_cap':
      return '일일 상한이 초기화되는 다음 날(KST)에 자동으로 재개합니다.';
    default:
      return '다음 실행 때 다시 시도합니다.';
  }
}

/**
 * 실패 항목의 오류 칸 문구.
 * 라벨 표에 없는 코드는 라벨이 '기타 오류 (<코드>)' 또는 코드 그대로 오므로, 코드를 두 번 보이지 않게 한 번만 붙인다.
 * 라벨에 상태 코드가 이미 있으면 상태 코드도 중복해서 붙이지 않는다.
 */
function failureErrorText(f: OwnershipFailureView): string {
  const unknownCode =
    f.errorLabel === `기타 오류 (${f.errorClass})` || f.errorLabel === f.errorClass;
  const label = unknownCode ? '기타 오류' : f.errorLabel;
  const status = f.dartStatus && !label.includes(f.dartStatus) ? `, 상태 코드 ${f.dartStatus}` : '';
  return `${label} (코드 ${f.errorClass}${status})`;
}

function JobLine({ job }: { job: OwnershipStatusDTO['job'] }) {
  const idle = job.queued === 0 && job.running === 0;
  return (
    <p className="text-sm" data-testid="ownership-job">
      <span className="text-slate-600">갱신 작업:</span>{' '}
      {idle ? (
        '없음'
      ) : (
        <>
          {job.running > 0 ? (
            <Badge tone="info">실행 중 {numberFormat.format(job.running)}건</Badge>
          ) : null}
          {job.running > 0 && job.queued > 0 ? ' ' : null}
          {job.queued > 0 ? (
            <Badge tone="neutral">대기 중 {numberFormat.format(job.queued)}건</Badge>
          ) : null}
        </>
      )}
    </p>
  );
}

function RunLine({ run }: { run: OwnershipStatusDTO['run'] }) {
  return (
    <div className="space-y-2">
      <p className="text-sm" data-testid="ownership-run">
        <span className="text-slate-600">마지막 실행:</span>{' '}
        {run ? (
          <>
            <Badge tone={OUTCOME_TONES[run.outcome]}>
              {OWNERSHIP_RUN_OUTCOME_LABELS[run.outcome]}
            </Badge>{' '}
            <span className="text-xs text-slate-600 tabular-nums">
              <KstTime iso={run.at} />
            </span>
          </>
        ) : (
          '없음'
        )}
      </p>
      {run && run.outcome === 'deferred' ? (
        <div data-testid="ownership-deferred">
          <Notice level="info">
            <p>
              지분 데이터 갱신이 보류 중입니다.
              {run.stopReason ? ` 사유: ${OWNERSHIP_STOP_REASON_LABELS[run.stopReason]}.` : ''}{' '}
              {deferredResumeText(run.stopReason)}
            </p>
            {run.deferredSince ? (
              <p className="text-xs">
                보류 시작: <KstTime iso={run.deferredSince} />
              </p>
            ) : null}
          </Notice>
        </div>
      ) : null}
    </div>
  );
}

function FailureTable({ failures }: { failures: OwnershipFailureView[] }) {
  return (
    <div className="space-y-3" data-testid="ownership-failures">
      <h3 id="ownership-failures-heading" className="text-sm font-semibold text-slate-800">
        실패 항목 (관리자 전용)
      </h3>
      {failures.length === 0 ? (
        <p className="text-sm text-slate-600">기록된 실패 항목이 없습니다.</p>
      ) : (
        <div
          className="overflow-x-auto rounded"
          tabIndex={0}
          role="region"
          aria-label="지분 데이터 실패 항목 표 (가로 스크롤)"
          data-testid="ownership-failures-region"
        >
          <table className="w-full min-w-[44rem] border-collapse text-left text-xs">
            <caption className="sr-only">지분 데이터 실패 항목 (최근 시도 순, 최대 50건)</caption>
            <thead>
              <tr className="border-b border-slate-200 text-slate-600">
                <th scope="col" className="py-2 pr-3 font-semibold">
                  회사
                </th>
                <th scope="col" className="py-2 pr-3 font-semibold">
                  출처
                </th>
                <th scope="col" className="py-2 pr-3 font-semibold">
                  사업연도
                </th>
                <th scope="col" className="py-2 pr-3 font-semibold">
                  오류
                </th>
                <th scope="col" className="py-2 pr-3 font-semibold">
                  연속 실패
                </th>
                <th scope="col" className="py-2 font-semibold">
                  마지막 시도 (KST)
                </th>
              </tr>
            </thead>
            <tbody>
              {failures.map((f, i) => (
                <tr
                  key={`${f.corpCode}-${f.sourceLabel}-${f.bsnsYear ?? 'corp'}-${i}`}
                  className="border-b border-slate-100 align-top text-slate-700"
                  data-testid="ownership-failure"
                >
                  <td className="py-2 pr-3 break-words">
                    {f.corpName} <span className="font-mono text-slate-600">({f.corpCode})</span>
                  </td>
                  <td className="py-2 pr-3">{f.sourceLabel}</td>
                  <td className="py-2 pr-3 tabular-nums">
                    {f.bsnsYear !== null ? f.bsnsYear : <span className="text-slate-600">—</span>}
                  </td>
                  <td className="py-2 pr-3 break-words">{failureErrorText(f)}</td>
                  <td className="py-2 pr-3 tabular-nums">
                    {numberFormat.format(f.consecutiveFailures)}회
                  </td>
                  <td className="py-2 tabular-nums">
                    <time dateTime={toIsoAttribute(f.attemptedAt)}>
                      {formatKstDateTime(f.attemptedAt)}
                    </time>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function OwnershipStatus({
  job,
  run,
  sources,
  failures,
  showFailures,
}: OwnershipStatusProps) {
  // 아직 한 번도 적재하지 않은 상태 (데이터·성공 기록·실행 기록이 모두 없음)
  const empty =
    run === null && sources.every((s) => s.corpsWithData === 0 && s.lastSuccessAt === null);
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <JobLine job={job} />
        <RunLine run={run} />
      </div>
      {empty ? (
        <p className="text-sm text-slate-600" data-testid="ownership-empty">
          지분 데이터를 아직 불러오지 않았습니다. 관심 회사의 지분 데이터는 워커가 자동으로
          불러옵니다.
        </p>
      ) : null}
      <div
        className="overflow-x-auto rounded"
        tabIndex={0}
        role="region"
        aria-label="출처별 지분 데이터 적재 현황 표 (가로 스크롤)"
        data-testid="ownership-table-region"
      >
        <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
          <caption className="sr-only">출처별 지분 데이터 적재 현황</caption>
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-600">
              <th scope="col" className="py-2 pr-3 font-semibold">
                출처
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                데이터 있는 회사
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                마지막 성공 (KST)
              </th>
              <th scope="col" className="py-2 font-semibold">
                실패 항목
              </th>
            </tr>
          </thead>
          <tbody>
            {sources.map((s) => (
              <tr
                key={s.source}
                className="border-b border-slate-100 align-top"
                data-testid="ownership-source-row"
                data-source={s.source}
              >
                <td className="py-2 pr-3 font-medium">{s.label}</td>
                <td className="py-2 pr-3 tabular-nums">{numberFormat.format(s.corpsWithData)}개</td>
                <td className="py-2 pr-3 tabular-nums">
                  {s.lastSuccessAt ? (
                    <time dateTime={toIsoAttribute(s.lastSuccessAt)}>
                      {formatKstDateTime(s.lastSuccessAt)}
                    </time>
                  ) : (
                    <span className="text-slate-600">없음</span>
                  )}
                </td>
                <td className="py-2 tabular-nums">{numberFormat.format(s.failedItems)}개</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {showFailures && failures ? <FailureTable failures={failures} /> : null}
    </div>
  );
}
