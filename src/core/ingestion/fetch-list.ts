// list.json 전체 페이지 수집 (AC6, G14).
// - 1페이지에서 total_page 를 읽고 2..total_page 를 순서대로 가져온다 (page_count 기본 100).
// - 페이징 도중 total_count 가 바뀌면(새 공시 접수 등으로 목록이 밀림) 1페이지를 한 번만 다시 읽는다.
//   놓친 항목은 겹치는 조회 기간 + 멱등 저장이 다음 폴링에서 보완한다.
// - rcept_no 가 문자열이 아닌 항목은 버리고 droppedNoRceptNo 로 센다 (목록 완전성 판단용, 지분 D001).
// - 같은 rcept_no 는 한 번만 남긴다. 순서는 API 에 의존하지 않는다 (저장 단계에서 자체 정렬, ADR-016).
// - 도중에 실패하면 그때까지 모은 항목을 PartialListError 에 담아 던진다 (호출자가 저장 후 오류 처리).

import type { OpenDartClient } from '../opendart/client';
import type { DartCallPurpose, DartListItem } from '../opendart/types';

/** 비정상 응답으로 무한 페이징하지 않도록 두는 상한 */
export const MAX_LIST_PAGES = 500;

export interface FetchListParams {
  client: Pick<OpenDartClient, 'listFilings'>;
  /** 생략하면 시장 전체 조회 */
  corpCode?: string;
  /** 'YYYYMMDD' */
  bgnDe: string;
  /** 'YYYYMMDD' */
  endDe: string;
  pageCount: number;
  pblntfTy?: string;
  /** 공시상세유형 (예: 'A001'). pblntfTy 와 함께 쓸 수 없다 */
  pblntfDetailTy?: string;
  /** 최종보고서만 검색 */
  lastReprtAt?: 'Y' | 'N';
  purpose: DartCallPurpose;
  signal?: AbortSignal;
  maxPages?: number;
}

export interface FetchListResult {
  items: DartListItem[];
  /** 실제로 요청한 페이지 수 (다시 읽은 1페이지 포함) */
  pages: number;
  totalCount: number;
  totalPage: number;
  /** total_count 변동으로 1페이지를 다시 읽었는지 */
  reread: boolean;
  /** 마지막 응답 status ('000' 또는 '013') */
  status: string;
  /** rcept_no 가 문자열이 아니어서 버린 항목 수 (다시 읽은 1페이지 포함, 응답마다 센다) */
  droppedNoRceptNo: number;
}

/** 페이징 도중 실패. 그때까지 모은 항목을 함께 전달한다 */
export class PartialListError extends Error {
  constructor(
    readonly partial: FetchListResult,
    options: { cause: unknown },
  ) {
    super('list.json 페이징 도중 실패했습니다.', options);
    this.name = 'PartialListError';
  }
}

export async function fetchAllListPages(params: FetchListParams): Promise<FetchListResult> {
  const maxPages = params.maxPages ?? MAX_LIST_PAGES;
  const byRceptNo = new Map<string, DartListItem>();
  const result: FetchListResult = {
    items: [],
    pages: 0,
    totalCount: 0,
    totalPage: 0,
    reread: false,
    status: '000',
    droppedNoRceptNo: 0,
  };
  const ctx = { purpose: params.purpose, corpCode: params.corpCode ?? null, signal: params.signal };

  const fetchPage = async (pageNo: number) => {
    const res = await params.client.listFilings(
      {
        corpCode: params.corpCode,
        bgnDe: params.bgnDe,
        endDe: params.endDe,
        pageNo,
        pageCount: params.pageCount,
        pblntfTy: params.pblntfTy,
        pblntfDetailTy: params.pblntfDetailTy,
        lastReprtAt: params.lastReprtAt,
      },
      ctx,
    );
    result.pages++;
    result.status = res.status;
    for (const item of res.list) {
      if (typeof item.rcept_no === 'string') byRceptNo.set(item.rcept_no, item);
      else result.droppedNoRceptNo++;
    }
    return res;
  };

  try {
    const first = await fetchPage(1);
    result.totalCount = first.totalCount;
    result.totalPage = first.totalPage;
    for (let p = 2; p <= Math.min(result.totalPage, maxPages); p++) {
      const res = await fetchPage(p);
      if (res.totalCount !== result.totalCount && !result.reread) {
        // 목록이 바뀌었다 → 1페이지를 한 번 다시 읽어 앞쪽으로 밀려 들어온 항목을 잡는다
        result.reread = true;
        const again = await fetchPage(1);
        result.totalCount = again.totalCount;
        result.totalPage = Math.max(result.totalPage, again.totalPage, res.totalPage);
      }
    }
  } catch (err) {
    result.items = [...byRceptNo.values()];
    throw new PartialListError(result, { cause: err });
  }
  result.items = [...byRceptNo.values()];
  return result;
}
