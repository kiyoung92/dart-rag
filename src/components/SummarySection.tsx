// 공시 상세의 AI 요약 섹션 (M5, P3·P5·P6·P8·P9).
// - filing_summary 행이 없으면(summary === null) 이 컴포넌트를 그리지 않는다 (호출하는 쪽에서 처리, P3).
// - 상태는 항상 텍스트 배지로 보여 준다 (색만으로 의미 전달 금지).
// - ready 일 때만 글머리표·인용 링크·AI 라벨·제공자/모델·생성 시각(KST)·출처를 보여 준다.
//   인용 링크는 원문 뷰어 /filings/{rceptNo}/source?cite={id} 로 이동한다 (접근 가능한 이름 "인용 n 원문 보기").
// - 요약·인용 텍스트는 React 텍스트 노드로만 렌더링한다 (HTML 해석 없음). style 속성은 쓰지 않는다 (CSP).
import Link from 'next/link';
import type { SummaryDTO, SummaryStatus } from '@/server/contracts';
import {
  AI_SUMMARY_LABEL,
  SOURCE_ATTRIBUTION,
  SUMMARY_PARTIAL_NOTICE,
  SUMMARY_TRUNCATED_NOTICE,
} from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { LLM_PROVIDER_LABELS } from '@/lib/llm-settings';
import { Badge, type BadgeTone } from './ui/Badge';
import { Notice } from './ui/Notice';

const linkClass =
  'inline-flex min-h-9 items-center gap-1 rounded text-sm font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800';

/** 상태별 배지 색 (텍스트 라벨과 함께 쓴다) */
const STATUS_TONES: Record<SummaryStatus, BadgeTone> = {
  queued: 'neutral',
  waiting_source: 'neutral',
  generating: 'neutral',
  ready: 'success',
  no_source: 'neutral',
  validation_failed: 'warning',
  cap_exceeded: 'warning',
  failed: 'danger',
  disabled: 'neutral',
};

/** 저장된 제공자 값 → 화면 라벨 (알 수 없는 값은 그대로 보여 준다) */
export function providerLabel(provider: string): string {
  return Object.hasOwn(LLM_PROVIDER_LABELS, provider)
    ? LLM_PROVIDER_LABELS[provider as keyof typeof LLM_PROVIDER_LABELS]
    : provider;
}

/** 인용 원문 뷰어 경로 */
export function citationHref(rceptNo: string, citationId: number): string {
  return `/filings/${rceptNo}/source?cite=${encodeURIComponent(String(citationId))}`;
}

export function SummarySection({
  summary,
  rceptNo,
  dartViewerUrl,
}: {
  summary: SummaryDTO;
  rceptNo: string;
  dartViewerUrl: string;
}) {
  const isReady = summary.status === 'ready';
  // 인용 번호는 요약 전체에서 1부터 이어서 매긴다 (링크 이름이 겹치지 않도록)
  const citationOffsets = summary.bullets.reduce<number[]>((acc, bullet, i) => {
    const prev = i === 0 ? 0 : (acc[i - 1] ?? 0) + (summary.bullets[i - 1]?.citations.length ?? 0);
    acc.push(prev);
    return acc;
  }, []);

  return (
    <section
      aria-labelledby="summary-heading"
      className="mb-6"
      data-testid="summary-section"
      data-summary-status={summary.status}
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 id="summary-heading" className="text-lg font-semibold">
          AI 요약
        </h2>
        <span data-testid="summary-status">
          <Badge tone={STATUS_TONES[summary.status]}>{summary.label}</Badge>
        </span>
      </div>

      {isReady ? (
        <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-sm font-medium text-amber-900" data-testid="summary-ai-label">
            {AI_SUMMARY_LABEL}
          </p>

          {summary.partial ? (
            <Notice level="info">
              <span data-testid="summary-partial-notice">{SUMMARY_PARTIAL_NOTICE}</span>
            </Notice>
          ) : null}
          {summary.truncated ? (
            <Notice level="info">
              <span data-testid="summary-truncated-notice">{SUMMARY_TRUNCATED_NOTICE}</span>
            </Notice>
          ) : null}

          <ol className="list-decimal space-y-3 pl-5 text-sm text-slate-900">
            {summary.bullets.map((bullet, bulletIndex) => (
              <li key={bulletIndex} className="min-w-0 break-words" data-testid="summary-bullet">
                <p className="leading-relaxed">{bullet.text}</p>
                {bullet.citations.length > 0 ? (
                  <ul aria-label="인용" className="mt-1 space-y-1">
                    {bullet.citations.map((citation, citationIndex) => {
                      const citationNo = (citationOffsets[bulletIndex] ?? 0) + citationIndex + 1;
                      return (
                        <li
                          key={citation.id}
                          className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs text-slate-700"
                        >
                          <Link
                            href={citationHref(rceptNo, citation.id)}
                            className={linkClass}
                            data-testid="summary-citation-link"
                            data-citation-id={citation.id}
                          >
                            인용 {citationNo}
                            <span className="sr-only"> 원문 보기</span>
                          </Link>
                          <q className="min-w-0 break-words">{citation.quote}</q>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </li>
            ))}
          </ol>

          <p className="text-xs text-slate-600" data-testid="summary-meta">
            {summary.provider ? <span>{providerLabel(summary.provider)}</span> : null}
            {summary.modelUsed ? (
              <span className="break-words">
                {summary.provider ? ' · ' : null}모델 {summary.modelUsed}
              </span>
            ) : null}
            {summary.generatedAt ? (
              <span>
                {summary.provider || summary.modelUsed ? ' · ' : null}생성{' '}
                <time dateTime={toIsoAttribute(summary.generatedAt)} className="tabular-nums">
                  {formatKstDateTime(summary.generatedAt)}
                </time>{' '}
                (KST)
              </span>
            ) : null}
          </p>
          <p className="text-xs text-slate-600">{SOURCE_ATTRIBUTION}</p>
        </div>
      ) : summary.status === 'validation_failed' ? (
        <p className="text-sm text-slate-700">
          요약을 검증하지 못했습니다.{' '}
          <a href={dartViewerUrl} target="_blank" rel="noopener noreferrer" className={linkClass}>
            DART 원문 보기
            <span className="sr-only"> (새 탭에서 열림)</span>
            <span aria-hidden="true">↗</span>
          </a>
        </p>
      ) : null}
    </section>
  );
}
