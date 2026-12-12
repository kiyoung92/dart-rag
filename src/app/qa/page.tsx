// 사업보고서 Q&A 질문 이력 /qa (P2-M4 PD-36·PD-39·PD-40, D1, P2-21).
// - 질문·답변은 누구나 읽을 수 있다. 이력은 최신 질문부터 20건씩 보여 준다 (?page=N).
// - 관리자에게만 목록 위에 질문 폼과 각 행의 삭제 버튼을 보여 준다.
//   getQaAskState() 는 관리자일 때만 호출하고, 폼(클라이언트)에는 화면에 필요한 스칼라 값만 넘긴다
//   (방문자 HTML·RSC 페이로드에 보고서 목록·대기 질문 id·호출 수가 실리지 않는다).
// - 대기 중 질문이 있으면 QaStatusPoller 가 5초마다 화면을 다시 읽어 상태 변화를 반영한다.
// - 빈 값·잘못된 값·알 수 없는 쿼리는 정규 URL(qaHref)로 한 번 이동시킨다.
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getSession } from '@/server/auth/session';
import { REPORT_INDEX_STATUS_LABELS, SOURCE_ATTRIBUTION } from '@/server/contracts';
import { getQaAskState, getQaQuestions } from '@/server/queries/qa';
import { parseQaQuery, qaHref, serializeQaQuery } from '@/lib/qa-query';
import { PageHeader } from '@/components/PageHeader';
import { Pagination } from '@/components/Pagination';
import { QaAskForm, type QaAskReportItem } from '@/components/qa/QaAskForm';
import { QaDeleteProvider } from '@/components/qa/QaDeleteButton';
import { QaHistoryList } from '@/components/qa/QaHistoryList';
import { QaStatusPoller } from '@/components/qa/QaStatusPoller';
import { QA_LIST_DONE_TEXT, QA_LIST_PENDING_TEXT, isQaPending } from '@/components/qa/qa-text';
import { Notice } from '@/components/ui/Notice';

export const metadata: Metadata = { title: '사업보고서 Q&A' };

type SearchParams = Record<string, string | string[] | undefined>;

const numberFormat = new Intl.NumberFormat('ko-KR');

const HISTORY_HEADING_ID = 'qa-history-heading';

/** Next.js searchParams 객체 → 원래 순서의 쿼리 문자열 */
function rawQueryString(sp: SearchParams): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(sp)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) params.append(key, v);
  }
  return params.toString();
}

export default async function QaHistoryPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const query = parseQaQuery(sp);
  if (rawQueryString(sp) !== serializeQaQuery(query)) {
    redirect(qaHref(query));
  }

  const session = await getSession().catch(() => ({ isAdmin: false }));
  const isAdmin = session.isAdmin;
  const history = await getQaQuestions({ page: query.page });

  // 관리자 전용: 질문 폼 상태 (방문자에게는 호출하지 않는다)
  let askForm: {
    reports: QaAskReportItem[];
    providerEnabled: boolean;
    pendingQuestionId: number | null;
    callsToday: number;
    dailyCap: number;
  } | null = null;
  if (isAdmin) {
    const state = await getQaAskState();
    askForm = {
      reports: state.reports.map((r) => ({
        reportId: r.reportId,
        corpName: r.corpName,
        fiscalPeriod: r.fiscalPeriod,
        askable: r.askable,
        statusLabel: REPORT_INDEX_STATUS_LABELS[r.indexStatus],
        isFormer: r.isFormer,
      })),
      providerEnabled: state.providerEnabled,
      pendingQuestionId: state.pendingQuestionId,
      callsToday: state.callsToday,
      dailyCap: state.dailyCap,
    };
  }

  const pending =
    history.items.some((item) => isQaPending(item.status)) ||
    (askForm !== null && askForm.pendingQuestionId !== null);
  const lastPage = Math.max(1, Math.ceil(history.total / history.pageSize));
  const start = (history.page - 1) * history.pageSize + 1;
  const end = start + history.items.length - 1;

  const historySection = (
    <section aria-labelledby={HISTORY_HEADING_ID}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={HISTORY_HEADING_ID} tabIndex={-1} className="text-lg font-semibold outline-none">
          질문 이력
        </h2>
        <p className="text-sm text-slate-600 tabular-nums" data-testid="qa-history-summary">
          {history.items.length > 0
            ? `총 ${numberFormat.format(history.total)}건 중 ${numberFormat.format(start)}–${numberFormat.format(end)}번째`
            : `총 ${numberFormat.format(history.total)}건`}
        </p>
      </div>

      {history.items.length > 0 ? (
        <QaHistoryList
          items={history.items}
          isAdmin={isAdmin}
          fallbackFocusId={HISTORY_HEADING_ID}
        />
      ) : history.total > 0 ? (
        <Notice level="info" title="이 페이지에 질문이 없습니다">
          <p>
            <Link href={qaHref({ page: 1 })} className="font-medium underline underline-offset-2">
              첫 페이지로 이동
            </Link>
          </p>
        </Notice>
      ) : (
        <Notice level="info" title="아직 질문이 없습니다">
          <p>
            {isAdmin
              ? '위 폼에서 사업보고서를 골라 질문하면 이곳에 기록됩니다.'
              : '관리자가 질문을 등록하면 질문과 답변이 이곳에 표시됩니다.'}
          </p>
        </Notice>
      )}

      <Pagination
        page={history.page}
        lastPage={lastPage}
        hrefFor={(p) => qaHref({ page: p })}
        label="질문 이력 페이지 이동"
      />
    </section>
  );

  return (
    <>
      <PageHeader
        title="사업보고서 Q&A"
        description={
          isAdmin
            ? '관심 회사의 최신 사업보고서에 질문하면 AI가 보고서 발췌를 근거로 답변합니다. 답변은 AI가 만든 것이니 인용된 원문을 확인하세요.'
            : '질문은 관리자만 등록할 수 있습니다. 답변은 AI가 만든 것이니 인용된 원문을 확인하세요.'
        }
      />

      <QaStatusPoller
        pending={pending}
        pendingText={QA_LIST_PENDING_TEXT}
        doneText={QA_LIST_DONE_TEXT}
      />

      {askForm ? <QaAskForm {...askForm} /> : null}

      {/* 관리자: 삭제 결과 대화상자 Provider 를 이력 섹션 전체에 둔다.
          마지막 행을 지워 목록이 빈 상태 안내로 바뀌어도 대화상자와 포커스 복원이 유지된다 */}
      {isAdmin ? <QaDeleteProvider>{historySection}</QaDeleteProvider> : historySection}

      <p className="mt-8 border-t border-slate-200 pt-3 text-xs text-slate-600">
        {SOURCE_ATTRIBUTION}
      </p>
    </>
  );
}
