'use client';

// 재무 비교 회사 선택기 (P3-13). /compare 와 /compare/statements 가 함께 쓴다 (#108).
// - 회사 A·B 두 개의 콤보박스로 공개 검색(/api/compare/companies/search, 재무 데이터가 있는 회사만)을 쓴다.
// - 선택하면 서버가 넘긴 target(이동할 화면 + 보존할 정규 쿼리)으로 만든 정규 URL 로 이동한다
//   (/compare: 단위·기준·차트 지표, /compare/statements: 연도·탭·단위·기준 유지). 새로고침하면 URL 에서 상태가 복원된다.
// - 화면별 직렬화 모듈(full-statement-query → fin-full → zod)을 import 하지 않는다 (클라이언트 번들에 zod 를 넣지 않음).
// - 같은 회사 방지: 다른 슬롯의 회사는 결과에서 빼고, 그래도 고르면 이동하지 않고 오류를 알린다.
//   검색 결과가 다른 슬롯의 회사뿐이면 '회사 X에서 이미 고른 회사입니다…' 안내를 보여 준다.
// - RSC 에서 문자열·null 만 받는다 (bigint·뷰 모델 객체 없음).
// - 슬롯별 입력 문제(형식 오류·없는 회사·데이터 없음)는 해당 선택기 아래에 인라인으로 보여 준다.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import type { CompanySearchItem } from '@/server/contracts';
import { compareSelectionHref, type CompareSelectionTarget } from '@/lib/compare-query';
import { CompanySearch } from '../CompanySearch';
import { Notice } from '../ui/Notice';

const SEARCH_ENDPOINT = '/api/compare/companies/search';
const EMPTY_HINT = '검색 결과가 없습니다. 사업보고서 재무 데이터가 있는 회사만 검색됩니다.';
/** 검색 결과가 다른 슬롯에서 이미 고른 회사뿐일 때의 안내 (otherLabel: '회사 A' 또는 '회사 B') */
function excludedHintFor(otherLabel: string): string {
  return `${otherLabel}에서 이미 고른 회사입니다. 다른 회사를 검색하세요.`;
}
const SAME_COMPANY_MESSAGE = '같은 회사를 두 번 선택할 수 없습니다.';

type Slot = 'a' | 'b';

export interface CompareSelectorProps {
  aCode: string | null;
  aName: string | null;
  bCode: string | null;
  bName: string | null;
  /** 선택 시 이동할 화면과 유지할 쿼리 (서버가 compareSelectionTarget·fullStatementsSelectionTarget 으로 만든다) */
  target: CompareSelectionTarget;
  /** 'A·B 바꾸기' 링크 (두 회사가 모두 있을 때만) */
  swapHref: string | null;
  clearAHref: string | null;
  clearBHref: string | null;
  /** 슬롯별 인라인 문제 메시지 (없으면 null) */
  aProblem: string | null;
  aProblemLevel: 'info' | 'warning' | 'error' | null;
  bProblem: string | null;
  bProblemLevel: 'info' | 'warning' | 'error' | null;
}

const linkClass =
  'inline-flex min-h-9 items-center rounded-md px-2 text-sm font-medium text-brand-800 underline underline-offset-2 hover:bg-slate-100';

export function CompareSelector(props: CompareSelectorProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [guardError, setGuardError] = useState<{ slot: Slot; message: string } | null>(null);

  function handleSelect(slot: Slot, item: CompanySearchItem) {
    const other = slot === 'a' ? props.bCode : props.aCode;
    // 같은 회사는 이동하지 않는다 (서버의 same_company 문제는 직접 입력한 URL 용)
    if (other !== null && item.corpCode === other) {
      setGuardError({ slot, message: SAME_COMPANY_MESSAGE });
      return;
    }
    setGuardError(null);
    const href = compareSelectionHref(props.target, {
      a: props.aCode,
      b: props.bCode,
      [slot]: item.corpCode,
    });
    startTransition(() => {
      router.push(href);
    });
  }

  function renderSlot(slot: Slot) {
    const isA = slot === 'a';
    const code = isA ? props.aCode : props.bCode;
    const name = isA ? props.aName : props.bName;
    const otherCode = isA ? props.bCode : props.aCode;
    const clearHref = isA ? props.clearAHref : props.clearBHref;
    const problem = isA ? props.aProblem : props.bProblem;
    const problemLevel = (isA ? props.aProblemLevel : props.bProblemLevel) ?? 'error';
    const label = isA ? '회사 A' : '회사 B';
    return (
      <div className="min-w-0 space-y-2" data-testid={`compare-slot-${slot}`}>
        <CompanySearch
          // 선택이 바뀌면 입력창을 새 선택 이름으로 다시 초기화한다
          key={code ?? 'none'}
          label={label}
          description={
            name
              ? `현재 선택: ${name}. 다른 회사를 검색해 바꿀 수 있습니다.`
              : '회사명 또는 종목코드로 검색하세요.'
          }
          endpoint={SEARCH_ENDPOINT}
          excludeCorpCode={otherCode}
          emptyHint={EMPTY_HINT}
          excludedHint={excludedHintFor(isA ? '회사 B' : '회사 A')}
          placeholder="회사명 또는 종목코드 6자리"
          initialQuery={name ?? ''}
          onSelect={(item) => handleSelect(slot, item)}
          disabled={pending}
        />
        {code && clearHref ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
            <span>
              선택됨: <span className="font-medium text-slate-900">{name ?? code}</span>
            </span>
            <Link href={clearHref} className={linkClass}>
              지우기<span className="sr-only">: {label}</span>
            </Link>
          </p>
        ) : null}
        {guardError?.slot === slot ? (
          <p
            role="alert"
            className="text-sm font-medium text-red-800"
            data-testid="compare-same-guard"
          >
            {guardError.message}
          </p>
        ) : null}
        {problem ? (
          <div data-testid={`compare-slot-problem-${slot}`}>
            <Notice level={problemLevel}>{problem}</Notice>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <section
      aria-labelledby="compare-selector-heading"
      className="mb-4 rounded-lg border border-slate-200 bg-white p-4 sm:p-5"
    >
      <h2 id="compare-selector-heading" className="mb-3 text-lg font-semibold">
        비교할 회사
      </h2>
      <div className="grid gap-4 md:grid-cols-2">
        {renderSlot('a')}
        {renderSlot('b')}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {props.swapHref ? (
          <Link href={props.swapHref} className={linkClass} data-testid="compare-swap">
            A·B 바꾸기
          </Link>
        ) : null}
        <p role="status" className="text-sm text-slate-600">
          {/* 이동할 화면에 맞춘 대기 문구 (/compare 는 기존 문구 그대로) */}
          {pending
            ? props.target.path === '/compare/statements'
              ? '전체 재무제표 화면을 불러오는 중…'
              : '비교 화면을 불러오는 중…'
            : ''}
        </p>
      </div>
    </section>
  );
}
