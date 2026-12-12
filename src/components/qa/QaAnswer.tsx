// 질문 상세의 답변 본문 (P2-M4 PD-41, P2-14·P2-15·P2-20, D6·D7).
// - 서버 컴포넌트다. 상태별로 본문을 바꾼다:
//   대기(queued·generating) → 생성 중 안내 / ready → AI 라벨·문장·인용 링크·제공자/모델·생성 시각(KST)·출처 /
//   no_evidence → 고정 안내 / validation_failed·cap_exceeded·failed → 고정 설명 (오류 코드는 보이지 않는다).
// - 인용 링크는 원문 뷰어 /filings/{rceptNo}/source?cite={id} 로 이동한다 (접근 가능한 이름 "인용 n 원문 보기").
//   인용 번호는 답변 전체에서 1부터 이어서 매긴다.
// - 숫자 불일치 경고는 "경고" 글자 배지와 문구로 보여 준다 (색만으로 의미 전달 금지).
// - 질문·답변·인용 텍스트는 React 텍스트 노드로만 렌더링한다 (HTML 해석 없음). style 속성은 쓰지 않는다 (CSP).
// - 관리자 진단 정보(dto.admin)는 여기서 쓰지 않는다 (QaAdminDetails 가 따로 그린다).
import Link from 'next/link';
import {
  AI_ANSWER_LABEL,
  QA_NO_EVIDENCE_MESSAGE,
  QA_NUMBER_WARNING_LABEL,
  QA_PARTIAL_NOTICE,
  SOURCE_ATTRIBUTION,
  type QaQuestionDTO,
} from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { citationHref, providerLabel } from '@/components/SummarySection';
import { Notice } from '@/components/ui/Notice';
import { QA_FAILURE_DETAIL, QA_PENDING_DETAIL, isQaPending } from './qa-text';

const linkClass =
  'inline-flex min-h-9 items-center gap-1 rounded text-sm font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800';

/** 답변 본문에 필요한 필드 (관리자 진단 정보 제외) */
export type QaAnswerData = Pick<
  QaQuestionDTO,
  'status' | 'rceptNo' | 'statements' | 'partial' | 'provider' | 'modelUsed' | 'generatedAt'
>;

export function QaAnswer({ answer }: { answer: QaAnswerData }) {
  const { status } = answer;

  if (isQaPending(status)) {
    return (
      <p className="text-sm text-slate-700" data-testid="qa-pending-detail">
        {QA_PENDING_DETAIL}
      </p>
    );
  }

  if (status === 'no_evidence') {
    return (
      <p className="text-sm text-slate-800" data-testid="qa-no-evidence">
        {QA_NO_EVIDENCE_MESSAGE}
      </p>
    );
  }

  if (status === 'validation_failed' || status === 'cap_exceeded' || status === 'failed') {
    return (
      <p className="text-sm text-slate-800" data-testid="qa-failure-detail">
        {QA_FAILURE_DETAIL[status]}
      </p>
    );
  }

  // ready: 인용 번호는 답변 전체에서 1부터 이어서 매긴다 (링크 이름이 겹치지 않도록)
  const citationOffsets = answer.statements.reduce<number[]>((acc, statement, i) => {
    const prev =
      i === 0 ? 0 : (acc[i - 1] ?? 0) + (answer.statements[i - 1]?.citations.length ?? 0);
    acc.push(prev);
    return acc;
  }, []);

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <p className="text-sm font-medium text-amber-900" data-testid="qa-ai-label">
        {AI_ANSWER_LABEL}
      </p>

      {answer.partial ? (
        <Notice level="info">
          <span data-testid="qa-partial-notice">{QA_PARTIAL_NOTICE}</span>
        </Notice>
      ) : null}

      <ol className="list-decimal space-y-3 pl-5 text-sm text-slate-900">
        {answer.statements.map((statement, statementIndex) => (
          <li key={statementIndex} className="min-w-0 wrap-anywhere" data-testid="qa-statement">
            <p className="leading-relaxed">{statement.text}</p>
            {statement.numberWarning ? (
              <p
                className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-amber-950"
                data-testid="qa-number-warning"
              >
                <span className="inline-flex shrink-0 items-center rounded bg-amber-800 px-1.5 py-0.5 font-semibold text-white">
                  경고
                </span>
                <span className="min-w-0">{QA_NUMBER_WARNING_LABEL}</span>
              </p>
            ) : null}
            {statement.citations.length > 0 ? (
              <ul aria-label="인용" className="mt-1 space-y-1">
                {statement.citations.map((citation, citationIndex) => {
                  const citationNo = (citationOffsets[statementIndex] ?? 0) + citationIndex + 1;
                  return (
                    <li
                      key={citation.id}
                      className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs text-slate-700"
                    >
                      <Link
                        href={citationHref(answer.rceptNo, citation.id)}
                        className={linkClass}
                        data-testid="qa-citation-link"
                        data-citation-id={citation.id}
                      >
                        인용 {citationNo}
                        <span className="sr-only"> 원문 보기</span>
                      </Link>
                      <q className="min-w-0 wrap-anywhere">{citation.quote}</q>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>

      <p className="text-xs text-slate-600" data-testid="qa-meta">
        {answer.provider ? <span>{providerLabel(answer.provider)}</span> : null}
        {answer.modelUsed ? (
          <span className="wrap-anywhere">
            {answer.provider ? ' · ' : null}모델 {answer.modelUsed}
          </span>
        ) : null}
        {answer.generatedAt ? (
          <span>
            {answer.provider || answer.modelUsed ? ' · ' : null}생성{' '}
            <time dateTime={toIsoAttribute(answer.generatedAt)} className="tabular-nums">
              {formatKstDateTime(answer.generatedAt)}
            </time>{' '}
            (KST)
          </span>
        ) : null}
      </p>
      <p className="text-xs text-slate-600">{SOURCE_ATTRIBUTION}</p>
    </div>
  );
}
