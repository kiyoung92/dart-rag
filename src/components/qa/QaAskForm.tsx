'use client';

// 사업보고서 질문 등록 폼 (관리자 전용, P2-M4 PD-39, P2-10·P2-11·P2-22).
// - 페이지가 관리자일 때만 getQaAskState() 를 읽어 화면에 필요한 스칼라 값만 넘긴다 (접수번호·회사 코드 제외).
// - 보고서는 기본 <select> 로 고른다. 질의할 수 없는(색인 미완료) 보고서는 비활성 선택지로 상태와 함께 보여 준다.
// - 글자 수는 서버와 같은 normalizeText 기준으로 센다 (공백 정리 후 1~QUESTION_MAX_CHARS 자).
//   textarea 의 maxLength 는 서버 원문 상한(5000)이다. 정리하면 짧아질 수 있으므로 500 으로 막지 않는다.
// - 질문하기 버튼은 대기 중 질문·제공자 꺼짐·질문 가능한 보고서 없음·글자 수 오류·요청 중일 때 비활성화하고,
//   해당하는 비활성 사유를 모두 글로 보여 준다. 일일 한도 도달은 경고만 하고 막지 않는다 (워커가 최종 판단, S7).
// - POST /api/admin/qa/questions → 202 이면 성공 대화상자 + 입력 비우기 + 새로고침.
//   오류는 서버 문구를 그대로 보여 주고, 상태가 바뀌었을 수 있는 오류는 함께 새로고침한다.
// - 대화상자를 닫으면 등록 뒤 나타나는 "생성 중인 질문 보기" 링크, 없으면 폼 제목으로 포커스를 옮긴다.
// - 외부 텍스트(회사명)는 React 텍스트 노드로만 렌더링한다.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useRef, useState, useTransition, type FormEvent } from 'react';
import {
  FORMER_WATCH_LABEL,
  QA_ASK_SUCCESS_MESSAGE,
  QUESTION_MAX_CHARS,
  type QaQuestionAcceptedResponse,
} from '@/server/contracts';
import { normalizeText } from '@/lib/normalize-text';
import { apiRequest } from '@/components/api-client';
import { Button } from '@/components/ui/Button';
import { Notice } from '@/components/ui/Notice';
import { ResultDialog, useResultDialog } from '@/components/ui/ResultDialog';
import {
  QA_FORM_CAP_WARNING,
  QA_FORM_NO_ASKABLE_NOTICE,
  QA_FORM_NO_REPORTS_NOTICE,
  QA_FORM_PENDING_NOTICE,
  QA_FORM_PROVIDER_DISABLED_NOTICE,
  QA_QUESTION_LENGTH_ERROR,
} from './qa-text';

/** 질문 대상 보고서 선택지 (QaReportOptionDTO 에서 화면에 필요한 스칼라만) */
export interface QaAskReportItem {
  reportId: number;
  corpName: string;
  /** 사업연도 말 (예: '2025.12') */
  fiscalPeriod: string;
  /** 질문 가능 (현재 버전 + 색인 완료) */
  askable: boolean;
  /** 색인 상태 문구 (REPORT_INDEX_STATUS_LABELS) */
  statusLabel: string;
  /** 현재는 관심 회사가 아닌 회사의 보고서 */
  isFormer: boolean;
}

/** 서버 원문 질문 상한 (API 요청 검증과 같은 값) */
const QUESTION_RAW_MAX_CHARS = 5000;
const DIALOG_TITLE = '질문 등록';
export const QA_ASK_HEADING_ID = 'qa-ask-heading';
export const QA_PENDING_LINK_ID = 'qa-pending-link';

/** 오류 뒤 폼 상태(대기 질문·제공자·보고서)가 바뀌었을 수 있는 오류 코드 */
const REFRESH_ON_ERROR = new Set([
  'already_pending',
  'report_not_ready',
  'llm_disabled',
  'not_found',
]);

const numberFormat = new Intl.NumberFormat('ko-KR');
const linkClass = 'font-medium underline underline-offset-2';

function optionText(r: QaAskReportItem): string {
  const base = `${r.corpName} ${r.fiscalPeriod}${r.isFormer ? ` (${FORMER_WATCH_LABEL})` : ''}`;
  return r.askable ? base : `${base} — ${r.statusLabel} (질문 불가)`;
}

export function QaAskForm({
  reports,
  providerEnabled,
  pendingQuestionId,
  callsToday,
  dailyCap,
}: {
  reports: QaAskReportItem[];
  providerEnabled: boolean;
  pendingQuestionId: number | null;
  callsToday: number;
  dailyCap: number;
}) {
  const router = useRouter();
  const baseId = useId();
  const reasonId = `${baseId}-reason`;
  const errorId = `${baseId}-error`;
  const firstAskable = reports.find((r) => r.askable) ?? null;
  const [reportId, setReportId] = useState<number | null>(firstAskable?.reportId ?? null);
  const [question, setQuestion] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // 상태 반영 전 두 번째 제출을 막는 동기 가드 (서버의 대기 질문 유일 인덱스가 최종 방어선)
  const inFlightRef = useRef(false);
  const [isRefreshing, startTransition] = useTransition();
  const busy = submitting || isRefreshing;
  const result = useResultDialog({ blocked: busy });

  // 선택한 보고서가 새로고침 뒤 질문 불가가 되었거나 사라졌으면 첫 질문 가능 보고서로 맞춘다
  const selected = reports.find((r) => r.reportId === reportId && r.askable) ?? null;
  const effectiveReportId = selected?.reportId ?? firstAskable?.reportId ?? null;

  const length = normalizeText(question).length;
  const tooLong = length > QUESTION_MAX_CHARS;
  const hasAskable = firstAskable !== null;
  const capReached = callsToday >= dailyCap;

  // 질문할 수 없는 사유 (해당하는 것을 모두 보여 준다)
  const pendingBlocked = pendingQuestionId !== null;
  const providerBlocked = !providerEnabled;
  const reportsBlocked: 'no_reports' | 'no_askable' | null =
    reports.length === 0 ? 'no_reports' : !hasAskable ? 'no_askable' : null;
  const blocked = pendingBlocked || providerBlocked || reportsBlocked !== null;
  const canSubmit = !blocked && effectiveReportId !== null && length > 0 && !tooLong && !busy;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || effectiveReportId === null || inFlightRef.current) return;
    inFlightRef.current = true;
    result.begin();
    setSubmitting(true);
    const res = await apiRequest<QaQuestionAcceptedResponse>('/api/admin/qa/questions', {
      method: 'POST',
      body: { reportId: effectiveReportId, question },
    });
    inFlightRef.current = false;
    setSubmitting(false);
    if (!res.ok) {
      result.show(
        { tone: 'error', title: DIALOG_TITLE, message: res.message },
        { fallback: () => document.getElementById(QA_ASK_HEADING_ID) },
      );
      if (res.code !== null && REFRESH_ON_ERROR.has(res.code)) {
        startTransition(() => router.refresh());
      }
      return;
    }
    setQuestion('');
    result.show(
      { tone: 'success', title: DIALOG_TITLE, message: QA_ASK_SUCCESS_MESSAGE },
      {
        // 등록 뒤에는 질문하기 버튼이 비활성화되므로 "생성 중인 질문 보기" 링크로 포커스를 옮긴다
        fallback: () =>
          document.getElementById(QA_PENDING_LINK_ID) ?? document.getElementById(QA_ASK_HEADING_ID),
      },
    );
    startTransition(() => router.refresh());
  }

  return (
    <section
      aria-labelledby={QA_ASK_HEADING_ID}
      className="mb-8 rounded-lg border border-slate-200 bg-white p-4 sm:p-5"
    >
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={QA_ASK_HEADING_ID} tabIndex={-1} className="text-lg font-semibold outline-none">
          질문하기
        </h2>
        <p className="text-sm text-slate-600 tabular-nums" data-testid="qa-calls-today">
          오늘 Q&A 호출 {numberFormat.format(callsToday)} / {numberFormat.format(dailyCap)}
        </p>
      </div>

      <form
        onSubmit={(e) => void onSubmit(e)}
        className="space-y-4"
        aria-describedby={blocked ? reasonId : undefined}
        data-testid="qa-ask-form"
        noValidate
      >
        <div className="space-y-1">
          <label htmlFor="qa-report" className="block text-sm font-medium text-slate-800">
            보고서
          </label>
          <select
            id="qa-report"
            value={effectiveReportId ?? ''}
            onChange={(e) => setReportId(Number(e.target.value))}
            disabled={reports.length === 0}
            className="block min-h-11 w-full max-w-full min-w-0 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900"
            data-testid="qa-report-select"
          >
            {reports.length === 0 ? <option value="">질문할 보고서 없음</option> : null}
            {reports.length > 0 && !hasAskable ? (
              <option value="">질문 가능한 보고서 없음</option>
            ) : null}
            {reports.map((r) => (
              <option key={r.reportId} value={r.reportId} disabled={!r.askable}>
                {optionText(r)}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="qa-question" className="block text-sm font-medium text-slate-800">
            질문
          </label>
          <textarea
            id="qa-question"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={QUESTION_RAW_MAX_CHARS}
            rows={4}
            aria-invalid={tooLong || undefined}
            aria-describedby={tooLong ? `qa-question-count ${errorId}` : 'qa-question-count'}
            className="block w-full min-w-0 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 aria-invalid:border-red-600"
            data-testid="qa-question-input"
          />
          <p
            id="qa-question-count"
            className="text-xs text-slate-600 tabular-nums"
            data-testid="qa-question-count"
          >
            {`${length} / ${QUESTION_MAX_CHARS}자`}
          </p>
          {tooLong ? (
            <p id={errorId} className="text-sm text-red-800" data-testid="qa-question-error">
              {QA_QUESTION_LENGTH_ERROR}
            </p>
          ) : null}
        </div>

        <div id={reasonId} className="space-y-2">
          {pendingQuestionId !== null ? (
            <Notice level="info">
              <div data-testid="qa-pending-notice" className="space-y-1">
                <p>{QA_FORM_PENDING_NOTICE}</p>
                <p>
                  <Link
                    id={QA_PENDING_LINK_ID}
                    href={`/qa/${pendingQuestionId}`}
                    className={linkClass}
                  >
                    생성 중인 질문 보기
                  </Link>
                </p>
              </div>
            </Notice>
          ) : null}
          {providerBlocked ? (
            <Notice level="info">
              <div data-testid="qa-provider-disabled" className="space-y-1">
                <p>{QA_FORM_PROVIDER_DISABLED_NOTICE}</p>
                <p>
                  <Link href="/settings" className={linkClass}>
                    설정에서 제공자 선택
                  </Link>
                </p>
              </div>
            </Notice>
          ) : null}
          {reportsBlocked !== null ? (
            <Notice level="info">
              <p data-testid="qa-no-askable">
                {reportsBlocked === 'no_reports'
                  ? QA_FORM_NO_REPORTS_NOTICE
                  : QA_FORM_NO_ASKABLE_NOTICE}
              </p>
            </Notice>
          ) : null}
        </div>

        {capReached ? (
          <Notice level="warning">
            <p data-testid="qa-cap-warning">{QA_FORM_CAP_WARNING}</p>
          </Notice>
        ) : null}

        <div>
          <Button type="submit" busy={submitting} disabled={!canSubmit} data-testid="qa-ask-submit">
            질문하기
          </Button>
        </div>
      </form>
      <ResultDialog {...result.dialogProps} />
    </section>
  );
}
