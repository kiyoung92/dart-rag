// 회사 마스터의 시장 구분(corp.corp_cls) 갱신 (ADR-013).
// corpCode.xml 에는 시장 정보가 없으므로 list.json 항목과 company.json 에서 채운다.
// - 값이 실제로 바뀐 행만 갱신한다 (IS DISTINCT FROM) → 같은 데이터로 다시 실행하면 0행 (MK1)
// - corp 에 없는 회사는 무시한다 (마스터 동기화 전 회사는 추가하지 않음)
// - last_seen_at 은 마스터 파일 변경 시각이므로 건드리지 않는다

import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { CORP_CLS_VALUES, type CorpCls } from '../../db/schema/master';

export const CORP_CLS_UPDATE_BATCH_SIZE = 1000;

/** 저장 가능한 시장 구분 값으로 정규화 (공백 제거·대문자). 허용 값이 아니면 null */
export function normalizeCorpCls(value: unknown): CorpCls | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toUpperCase();
  return (CORP_CLS_VALUES as readonly string[]).includes(v) ? (v as CorpCls) : null;
}

/** list.json 항목 형태 (corp_code, corp_cls, rcept_dt, rcept_no) */
interface ItemLike {
  corp_code?: unknown;
  corp_cls?: unknown;
  rcept_dt?: unknown;
  rcept_no?: unknown;
}

/**
 * 항목 목록에서 회사별 최신(rcept_dt, rcept_no 가장 큰) 공시의 corp_cls 를 고른다.
 * corp_cls 가 허용 값이 아닌 항목은 건너뛴다.
 */
export function latestCorpClsByCorp(items: Iterable<ItemLike>): Map<string, CorpCls> {
  const best = new Map<string, { key: string; cls: CorpCls }>();
  for (const item of items) {
    const corpCode = typeof item.corp_code === 'string' ? item.corp_code.trim() : '';
    if (!/^[0-9]{8}$/.test(corpCode)) continue;
    const cls = normalizeCorpCls(item.corp_cls);
    if (!cls) continue;
    const key = `${String(item.rcept_dt ?? '')}|${String(item.rcept_no ?? '')}`;
    const prev = best.get(corpCode);
    if (!prev || key > prev.key) best.set(corpCode, { key, cls });
  }
  return new Map([...best].map(([code, v]) => [code, v.cls]));
}

/**
 * corp_cls 일괄 갱신. 반환: 실제로 값이 바뀐 행 수.
 * 1,000건 배치로 jsonb_to_recordset 을 사용한다 (배열 파라미터 직렬화에 의존하지 않음).
 */
export async function updateCorpCls(db: DbOrTx, values: Map<string, CorpCls>): Promise<number> {
  const rows = [...values].map(([code, cls]) => ({ code, cls }));
  let updated = 0;
  for (let i = 0; i < rows.length; i += CORP_CLS_UPDATE_BATCH_SIZE) {
    const batch = rows.slice(i, i + CORP_CLS_UPDATE_BATCH_SIZE);
    const res = await db.execute(sql`
      UPDATE corp AS c
      SET corp_cls = v.cls::char(1)
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS v(code text, cls text)
      WHERE c.corp_code = v.code::char(8)
        AND c.corp_cls IS DISTINCT FROM v.cls::char(1)
    `);
    updated += res.rowCount ?? 0;
  }
  return updated;
}

/** 상장사(stock_code 있음) 중 시장 구분을 모르는 회사 수 */
export async function countUnknownListedCorps(db: DbOrTx): Promise<number> {
  const res = await db.execute(
    sql`SELECT count(*)::int AS n FROM corp WHERE stock_code IS NOT NULL AND corp_cls IS NULL`,
  );
  return Number((res.rows[0] as { n?: unknown } | undefined)?.n ?? 0);
}
