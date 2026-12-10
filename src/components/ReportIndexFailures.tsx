'use client';

// 상태 화면의 "사업보고서 색인 실패" 목록 (관리자 전용, P2-M2 PD-18 · P2-19).
// - 현재 버전 중 색인에 실패한 사업보고서를 회사·사업연도·오류 라벨·시각(KST)으로 보여 준다.
// - 원문이 수집된(retryable) 항목에만 "재색인" 버튼을 둔다.
//   POST /api/admin/reports/{id}/reindex → 202 작업 등록. 409(이미 색인 중·재색인 불가)·429 는 서버 문구를 그대로 보여 준다.
// - 요청 중에는 모든 재색인 버튼을 비활성화해 중복 요청을 막는다. 결과는 결과 대화상자로 알린다 (ADR-029).
// - 대화상자를 닫으면 누른 버튼으로 포커스를 되돌린다. 새로고침 뒤 항목이 사라졌으면 목록 제목으로 옮긴다.
// - 서버 데이터는 화면에 필요한 스칼라 필드만 받는다. 외부 텍스트(회사명)는 React 텍스트 노드로만 렌더링한다.
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { REINDEX_SUCCESS_MESSAGE, type JobAcceptedResponse } from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { apiRequest } from './api-client';
import { Button } from './ui/Button';
import { ResultDialog, useResultDialog } from './ui/ResultDialog';

/** 화면 표시용 색인 실패 항목 (ReportIndexFailureDTO 에서 필요한 필드만) */
export interface ReportIndexFailureItem {
  reportId: number;
  corpName: string;
  /** 사업연도 말 (예: '2025.12') */
  fiscalPeriod: string;
  /** 오류 표시 문구 (고정 코드에서 만든 라벨) */
  errorLabel: string;
  /** 실패 기록 시각 (ISO) */
  failedAt: string;
  /** 재색인 가능 여부 (원문 수집 완료) */
  retryable: boolean;
}

const DIALOG_TITLE = '재색인';

export function ReportIndexFailures({
  failures,
  headingId,
}: {
  failures: ReportIndexFailureItem[];
  /** 목록 제목 id. 닫은 뒤 버튼을 쓸 수 없을 때 포커스를 옮긴다 (tabIndex=-1) */
  headingId: string;
}) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [isPending, startTransition] = useTransition();
  const busy = busyId !== null || isPending;
  const result = useResultDialog({ blocked: busy });

  async function reindex(reportId: number) {
    if (busy) return;
    result.begin();
    setBusyId(reportId);
    const res = await apiRequest<JobAcceptedResponse | null>(
      `/api/admin/reports/${reportId}/reindex`,
      { method: 'POST' },
    );
    setBusyId(null);
    const fallback = () => document.getElementById(headingId);
    if (!res.ok) {
      result.show({ tone: 'error', title: DIALOG_TITLE, message: res.message }, { fallback });
      // 409 등은 목록 상태가 바뀌었을 수 있으므로 함께 새로고침한다
      startTransition(() => router.refresh());
      return;
    }
    result.show(
      { tone: 'success', title: DIALOG_TITLE, message: REINDEX_SUCCESS_MESSAGE },
      { fallback },
    );
    startTransition(() => router.refresh());
  }

  return (
    <div className="space-y-2" data-testid="report-index-failures">
      <h3 id={headingId} tabIndex={-1} className="text-sm font-semibold text-slate-800">
        사업보고서 색인 실패
      </h3>
      <p className="text-xs text-slate-600">
        원문이 수집된 보고서만 다시 색인할 수 있습니다. 이미 만든 청크는 유지하고 남은 부분부터
        이어서 색인합니다. 최근 50건까지 보여 줍니다.
      </p>
      {failures.length > 0 ? (
        <ul aria-label="색인 실패 사업보고서" className="divide-y divide-slate-100">
          {failures.map((item) => (
            <li
              key={item.reportId}
              className="flex flex-col gap-1 py-2 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3"
              data-testid="report-index-failure"
            >
              <span className="min-w-0 font-medium break-words text-slate-900">
                {item.corpName}
              </span>
              <span className="text-xs text-slate-700">사업연도 {item.fiscalPeriod}</span>
              <span className="min-w-0 text-xs break-words text-red-800">
                오류: {item.errorLabel}
              </span>
              <time
                dateTime={toIsoAttribute(item.failedAt)}
                className="text-xs text-slate-600 tabular-nums"
              >
                {formatKstDateTime(item.failedAt)} (KST)
              </time>
              {item.retryable ? (
                <Button
                  variant="secondary"
                  size="sm"
                  className="self-start sm:ml-auto sm:self-auto"
                  busy={busyId === item.reportId}
                  disabled={busy}
                  onClick={() => void reindex(item.reportId)}
                  data-testid="report-reindex"
                >
                  재색인
                  <span className="sr-only">
                    {' '}
                    {item.corpName} {item.fiscalPeriod}
                  </span>
                </Button>
              ) : (
                <span
                  className="text-xs text-slate-600 sm:ml-auto"
                  data-testid="report-reindex-unavailable"
                >
                  원문 수집 후 재색인 가능
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-slate-600" data-testid="report-index-failures-empty">
          실패한 사업보고서가 없습니다
        </p>
      )}
      <ResultDialog {...result.dialogProps} />
    </div>
  );
}
