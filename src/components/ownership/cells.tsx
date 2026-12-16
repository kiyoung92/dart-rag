// 지분 화면 공용 칸 컴포넌트 (서버 컴포넌트, P4-M2 P4-13/14).
// - ValueCell: 뷰 모델 칸(OwnershipCell)을 그린다. '—' 는 aria-hidden 으로 숨기고 sr-only 로 사유(예: '데이터 없음')를 읽게 한다.
//   값이 0 이면 '0' 그대로 보인다 (빈 값과 구분). 음수는 '-' 부호 텍스트로 보이며 색은 보조 수단이다.
// - SourceLink: 출처 공시 링크. 접근 가능한 이름이 보이는 텍스트('공시 보기')로 시작하도록 aria-label 을 쓰지 않고
//   sr-only 설명을 링크 안에 둔다 (axe label-content-name-mismatch 방지). DART 원문은 새 창 + rel="noopener noreferrer".
// - 모든 외부 문자열은 React 텍스트 노드로만 그린다 (HTML 해석 없음).
import Link from 'next/link';
import type { ReactNode } from 'react';
import {
  GROUP_TOTAL_REASON_LABELS,
  OWNERSHIP_EMPTY_SR,
  type OwnershipCell,
  type OwnershipSourceLink,
} from '@/lib/ownership-view';

export const ownershipLinkClass = 'font-medium text-brand-800 underline underline-offset-2';

/** 표 칸 내용 */
export function ValueCell({ cell }: { cell: OwnershipCell }) {
  if (cell.kind === 'empty') {
    return (
      <>
        <span aria-hidden="true" className="text-slate-500">
          {cell.text}
        </span>
        <span className="sr-only">{cell.srLabel}</span>
      </>
    );
  }
  return <span className={cell.negative ? 'text-red-800' : undefined}>{cell.text}</span>;
}

const GROUP_TOTAL_REASONS: readonly string[] = Object.values(GROUP_TOTAL_REASON_LABELS);

/**
 * 합계 지분율 칸. '—' 이고 사유가 합계 행 선택 실패('합계 행 없음' / '합계 행이 여러 개')이면
 * 사유를 화면에도 작게 보인다. 보이는 사유는 aria-hidden 이다 (sr-only 사유와 중복 낭독 방지).
 * 합계를 계산하지 않는다 (ADR-121).
 */
export function GroupRateCell({ cell }: { cell: OwnershipCell }) {
  if (cell.kind === 'empty' && GROUP_TOTAL_REASONS.includes(cell.srLabel)) {
    return (
      <>
        <ValueCell cell={cell} />
        <span aria-hidden="true" className="block text-xs whitespace-nowrap text-slate-600">
          {cell.srLabel}
        </span>
      </>
    );
  }
  return <ValueCell cell={cell} />;
}

/** 값이 없음을 나타내는 '—' (sr 문구 지정 가능) */
export function EmptyDash({ srLabel = OWNERSHIP_EMPTY_SR }: { srLabel?: string }) {
  return (
    <>
      <span aria-hidden="true" className="text-slate-500">
        —
      </span>
      <span className="sr-only">{srLabel}</span>
    </>
  );
}

/** 출처 공시 링크. 링크가 없으면 '—' (데이터 없음) */
export function SourceLink({ link }: { link: OwnershipSourceLink | null }) {
  if (link === null) return <EmptyDash />;
  if (link.external) {
    return (
      <a
        href={link.href}
        target="_blank"
        rel="noopener noreferrer"
        className={`${ownershipLinkClass} whitespace-nowrap`}
      >
        {link.text}
        <span className="sr-only">: {link.ariaLabel} (새 창)</span>
        <span aria-hidden="true">↗</span>
      </a>
    );
  }
  return (
    <Link href={link.href} className={`${ownershipLinkClass} whitespace-nowrap`}>
      {link.text}
      <span className="sr-only">: {link.ariaLabel}</span>
    </Link>
  );
}

/** 가로 스크롤 표 영역 (키보드로 스크롤할 수 있는 이름 있는 region). relative 는 sr-only 요소의 기준이다 */
export function TableRegion({
  label,
  testId,
  children,
}: {
  label: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    <div
      className="relative overflow-x-auto rounded-lg border border-slate-200 bg-white"
      tabIndex={0}
      role="region"
      aria-label={label}
      data-testid={testId}
    >
      {children}
    </div>
  );
}

export const thCol =
  'px-3 py-2 text-left align-bottom text-xs font-semibold whitespace-nowrap text-slate-700';
export const thColNum =
  'px-3 py-2 text-right align-bottom text-xs font-semibold whitespace-nowrap text-slate-700';
export const tdText = 'px-3 py-2 text-left align-top break-words text-slate-800';
// 이름·라벨 칸: 375px 에서 한 글자씩 줄바꿈되지 않도록 최소 폭을 둔다 (긴 값은 단어 단위로 줄바꿈, 표 영역만 가로 스크롤)
export const tdLabel =
  'px-3 py-2 text-left align-top min-w-[5rem] break-words break-keep text-slate-800';
export const tdNum = 'px-3 py-2 text-right align-top whitespace-nowrap tabular-nums';
export const thRow =
  'px-3 py-2 text-left align-top min-w-[7rem] font-medium break-words break-keep text-slate-900';
export const captionClass = 'px-3 py-2 text-left text-sm text-slate-700';
