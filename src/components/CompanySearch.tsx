'use client';

// 회사 검색 콤보박스 (WAI-ARIA 1.2 combobox + listbox 패턴, AC1).
// - 입력 후 250ms 디바운스로 GET {endpoint} 호출, 이전 요청은 중단한다.
//   endpoint 기본값은 관리자 검색(/api/admin/companies/search). 재무 비교는 공개 검색 경로를 넘긴다 (P3-M2).
// - excludeCorpCode 가 있으면 그 회사를 결과에서 뺀다 (재무 비교의 같은 회사 선택 방지).
//   검색 결과가 제외된 회사뿐이면 emptyHint 대신 excludedHint 를 보여 준다 (화면·스크린 리더 모두).
// - 키보드: ↓/↑ 이동, Enter 선택, Escape 닫기(닫힌 상태면 입력 지우기), Tab 은 목록을 닫고 이동.
// - 결과 순서는 서버 순위(상장사 우선)를 그대로 따른다.
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  COMPANY_SEARCH_MAX_LIMIT,
  COMPANY_SEARCH_QUERY_MAX,
  type CompanySearchItem,
  type CompanySearchResponse,
} from '@/server/contracts';
import { apiRequest } from './api-client';
import { CompanyCodes, MarketBadge } from './CompanyMeta';
import { Badge } from './ui/Badge';

const DEBOUNCE_MS = 250;
const DEFAULT_ENDPOINT = '/api/admin/companies/search';
const DEFAULT_EMPTY_HINT =
  '검색 결과가 없습니다. 회사 마스터가 비어 있다면 먼저 마스터 동기화를 실행하세요.';
const DEFAULT_PLACEHOLDER = '회사명 또는 종목코드 6자리';

type SearchState = 'idle' | 'loading' | 'done' | 'error';

/**
 * 결과 목록이 비었을 때 보여 줄 안내 문구를 고른다 (순수 함수).
 * - visibleCount > 0: 보이는 결과가 있으므로 안내 없음(null)
 * - resultCount > 0: 검색은 일치했지만 모두 제외된 회사 → excludedHint
 * - 그 외(검색 결과 자체가 없음): emptyHint
 */
export function companySearchEmptyText(
  resultCount: number,
  visibleCount: number,
  emptyHint: string,
  excludedHint: string,
): string | null {
  if (visibleCount > 0) return null;
  if (resultCount > 0) return excludedHint;
  return emptyHint;
}

export interface CompanySearchProps {
  label: string;
  description?: string;
  onSelect: (item: CompanySearchItem) => void;
  disabled?: boolean;
  /** 검색 API 경로 (동일 출처, '/' 로 시작). 기본값은 관리자 검색 */
  endpoint?: string;
  /** 결과에서 제외할 고유번호 (예: 다른 슬롯에서 이미 고른 회사) */
  excludeCorpCode?: string | null;
  /** 결과가 없을 때 보여 줄 안내 문구 */
  emptyHint?: string;
  /** 검색은 일치했지만 모두 excludeCorpCode 로 제외됐을 때 보여 줄 안내 문구 (기본값: emptyHint) */
  excludedHint?: string;
  placeholder?: string;
  /** 입력창의 초기값 (예: 현재 선택된 회사 이름) */
  initialQuery?: string;
}

export function CompanySearch({
  label,
  description,
  onSelect,
  disabled = false,
  endpoint = DEFAULT_ENDPOINT,
  excludeCorpCode = null,
  emptyHint = DEFAULT_EMPTY_HINT,
  excludedHint,
  placeholder = DEFAULT_PLACEHOLDER,
  initialQuery = '',
}: CompanySearchProps) {
  const baseId = useId();
  const inputId = `${baseId}-input`;
  const listboxId = `${baseId}-listbox`;
  const descId = `${baseId}-desc`;
  const optionId = (i: number) => `${baseId}-option-${i}`;

  const [query, setQuery] = useState(initialQuery);
  const [results, setItems] = useState<CompanySearchItem[]>([]);
  // 제외 대상 회사는 보이는 목록·키보드 이동 대상에서 모두 뺀다
  const items = excludeCorpCode
    ? results.filter((item) => item.corpCode !== excludeCorpCode)
    : results;
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [state, setState] = useState<SearchState>('idle');
  const [error, setError] = useState<string | null>(null);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  // 언마운트 시 대기 중인 타이머·요청 정리
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      abortRef.current?.abort();
    },
    [],
  );

  // 활성 옵션을 목록 스크롤 영역 안에 보이게 한다
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    document
      .getElementById(`${baseId}-option-${activeIndex}`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex, baseId]);

  const runSearch = useCallback(
    async (q: string) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++seqRef.current;
      setState('loading');
      setError(null);
      const params = new URLSearchParams({ q, limit: String(COMPANY_SEARCH_MAX_LIMIT) });
      const res = await apiRequest<CompanySearchResponse>(`${endpoint}?${params.toString()}`, {
        signal: controller.signal,
      });
      // 더 최근 요청이 있으면 결과를 버린다
      if (seq !== seqRef.current) return;
      if (!res.ok) {
        if (res.aborted) return;
        setItems([]);
        setOpen(false);
        setActiveIndex(-1);
        setState('error');
        setError(res.message);
        return;
      }
      const next = res.data?.items ?? [];
      setItems(next);
      setActiveIndex(-1);
      setOpen(true);
      setState('done');
    },
    [endpoint],
  );

  function handleChange(value: string) {
    setQuery(value);
    if (timerRef.current) clearTimeout(timerRef.current);
    const q = value.trim();
    if (!q) {
      abortRef.current?.abort();
      seqRef.current++;
      setItems([]);
      setOpen(false);
      setActiveIndex(-1);
      setState('idle');
      setError(null);
      return;
    }
    timerRef.current = setTimeout(() => {
      void runSearch(q);
    }, DEBOUNCE_MS);
  }

  function select(item: CompanySearchItem) {
    setQuery(item.corpName);
    setOpen(false);
    setActiveIndex(-1);
    onSelect(item);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const n = items.length;
    switch (e.key) {
      case 'ArrowDown': {
        if (n === 0) return;
        e.preventDefault();
        if (!open) {
          setOpen(true);
          setActiveIndex(0);
        } else {
          setActiveIndex((i) => (i + 1) % n);
        }
        break;
      }
      case 'ArrowUp': {
        if (n === 0) return;
        e.preventDefault();
        if (!open) {
          setOpen(true);
          setActiveIndex(n - 1);
        } else {
          setActiveIndex((i) => (i <= 0 ? n - 1 : i - 1));
        }
        break;
      }
      case 'Enter': {
        if (open && activeIndex >= 0 && activeIndex < n) {
          e.preventDefault();
          const item = items[activeIndex];
          if (item) select(item);
        }
        break;
      }
      case 'Escape': {
        if (open) {
          e.preventDefault();
          setOpen(false);
          setActiveIndex(-1);
        } else if (query) {
          e.preventDefault();
          handleChange('');
        }
        break;
      }
      case 'Tab': {
        setOpen(false);
        setActiveIndex(-1);
        break;
      }
      default:
        break;
    }
  }

  const expanded = open && items.length > 0;
  // 결과가 제외된 회사뿐인지 구분한다 (excludedHint 를 주지 않으면 emptyHint 와 같다)
  const emptyText = companySearchEmptyText(
    results.length,
    items.length,
    emptyHint,
    excludedHint ?? emptyHint,
  );
  const excludedOnly = items.length === 0 && results.length > 0 && excludedHint !== undefined;
  const statusText =
    state === 'loading'
      ? '검색 중…'
      : state === 'done'
        ? items.length > 0
          ? `검색 결과 ${items.length}건. 위아래 화살표로 이동하고 Enter 로 선택하세요.`
          : excludedOnly && emptyText !== null
            ? emptyText
            : '검색 결과가 없습니다.'
        : '';

  return (
    <div className="relative">
      <label htmlFor={inputId} className="mb-1 block text-sm font-medium text-slate-800">
        {label}
      </label>
      {description ? (
        <p id={descId} className="mb-2 text-xs text-slate-600">
          {description}
        </p>
      ) : null}
      <input
        id={inputId}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listboxId}
        aria-activedescendant={expanded && activeIndex >= 0 ? optionId(activeIndex) : undefined}
        aria-describedby={description ? descId : undefined}
        autoComplete="off"
        spellCheck={false}
        maxLength={COMPANY_SEARCH_QUERY_MAX}
        placeholder={placeholder}
        value={query}
        disabled={disabled}
        onChange={(e) => handleChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onFocus={() => {
          if (items.length > 0 && query.trim()) setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
          setActiveIndex(-1);
        }}
        className="block min-h-11 w-full rounded-md border border-slate-400 bg-white px-3 text-base text-slate-900 placeholder:text-slate-500 focus-visible:border-brand-700 disabled:bg-slate-100"
      />
      <ul
        id={listboxId}
        role="listbox"
        aria-label={`${label} 결과`}
        hidden={!expanded}
        className="absolute right-0 left-0 z-20 mt-1 max-h-80 overflow-y-auto rounded-md border border-slate-300 bg-white py-1 shadow-lg"
      >
        {items.map((item, i) => {
          const active = i === activeIndex;
          return (
            <li
              key={item.corpCode}
              id={optionId(i)}
              role="option"
              aria-selected={active}
              // 마우스 클릭 시 입력창 blur 로 목록이 먼저 닫히지 않도록
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => select(item)}
              onMouseMove={() => {
                if (activeIndex !== i) setActiveIndex(i);
              }}
              className={`cursor-pointer border-l-4 px-3 py-2 ${
                active ? 'border-brand-700 bg-brand-50' : 'border-transparent hover:bg-slate-50'
              }`}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium text-slate-900">{item.corpName}</span>
                <MarketBadge corpCls={item.corpCls} />
                {item.isWatched ? <Badge tone="brand">관심 회사</Badge> : null}
              </div>
              <CompanyCodes stockCode={item.stockCode} corpCode={item.corpCode} />
            </li>
          );
        })}
      </ul>
      <p role="status" className="sr-only">
        {statusText}
      </p>
      {state === 'done' && emptyText !== null && query.trim() ? (
        <p className="mt-2 text-sm text-slate-600">{emptyText}</p>
      ) : null}
      {state === 'loading' ? (
        <p className="mt-2 text-xs text-slate-600" aria-hidden="true">
          검색 중…
        </p>
      ) : null}
      {state === 'error' && error ? (
        <p role="alert" className="mt-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}
    </div>
  );
}
