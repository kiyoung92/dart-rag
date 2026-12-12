// 사업보고서 Q&A 질문 이력 목록 (P2-M4 PD-40, P2-21).
// - 서버 컴포넌트다. 각 행에 상태 배지(텍스트), 회사·사업연도, 질문(상세 링크), 등록 시각(KST)을 보여 준다.
// - 관리자에게만 삭제 버튼을 둔다. 생성 중(generating) 질문은 삭제할 수 없으므로 버튼을 그리지 않는다.
//   삭제 버튼(클라이언트)에는 질문 id 와 포커스 대상 id 만 넘긴다. 결과 대화상자는 /qa 페이지가 이력 섹션 전체에
//   씌우는 QaDeleteProvider 가 가진다 (마지막 행을 지워 이 목록이 사라져도 대화상자가 남도록).
// - 질문 텍스트는 React 텍스트 노드로만 렌더링한다 (HTML 해석 없음). 긴 단어도 줄바꿈해 가로 스크롤을 막는다.
import Link from 'next/link';
import type { QaQuestionSummaryDTO } from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { Badge } from '@/components/ui/Badge';
import { QaDeleteButton } from './QaDeleteButton';
import { QA_STATUS_TONES } from './qa-text';

export function QaHistoryList({
  items,
  isAdmin,
  fallbackFocusId,
}: {
  items: QaQuestionSummaryDTO[];
  isAdmin: boolean;
  /** 삭제 뒤 포커스를 옮길 목록 제목 id */
  fallbackFocusId: string;
}) {
  return (
    <ul
      aria-label="질문 이력"
      className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white"
    >
      {items.map((item) => (
        <li
          key={item.id}
          className="flex min-w-0 flex-col gap-2 p-4"
          data-testid="qa-history-item"
          data-question-id={item.id}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700">
            <span data-testid="qa-history-status">
              <Badge tone={QA_STATUS_TONES[item.status]}>{item.label}</Badge>
            </span>
            <span className="min-w-0 font-medium wrap-anywhere text-slate-900">
              {item.corpName} {item.fiscalPeriod}
            </span>
            <time dateTime={toIsoAttribute(item.createdAt)} className="text-slate-600 tabular-nums">
              {formatKstDateTime(item.createdAt)} (KST)
            </time>
          </div>
          <Link
            href={`/qa/${item.id}`}
            className="line-clamp-3 min-w-0 text-sm font-medium wrap-anywhere text-brand-700 underline underline-offset-2 hover:text-brand-800"
            data-testid="qa-history-link"
          >
            {item.question}
          </Link>
          {isAdmin && item.status !== 'generating' ? (
            <QaDeleteButton questionId={item.id} fallbackFocusId={fallbackFocusId} />
          ) : null}
        </li>
      ))}
    </ul>
  );
}
