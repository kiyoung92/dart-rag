// 데모 워크스페이스 시드: 2차전지 소재 관심 회사 6곳 (모두 대량보유 알림 기본값, 특별한 회사 없음).
// 이름은 상장사(stock_code 있음) 중 정확히 같은 회사명으로 해석한다 (스파이크 S1 에서 모두 1건씩 확인).
//   엘앤에프 00398701, 에코프로비엠 01160363, 포스코퓨처엠 00155276,
//   코스모신소재 00129989, 에코프로 00536541, LG화학 00356361
// 빈 워크스페이스(활성 구성원 0)에서만 실행된다. 해석되지 않은 이름은 건너뛰고 후보와 함께 보고한다.

import { and, count, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { corp } from '../../db/schema/master';
import { workspaceMember } from '../../db/schema/workspace';
import { ConflictError } from '../shared/errors';
import {
  MAX_WATCHED_COMPANIES,
  PreconditionFailedError,
  WORKSPACE_ERROR_MESSAGES,
  workspaceTxHelpers,
  type WorkspaceActionContext,
} from './service';

export const DEMO_SEED: readonly string[] = [
  '엘앤에프',
  '에코프로비엠',
  '포스코퓨처엠',
  '코스모신소재',
  '에코프로',
  'LG화학',
];

export interface SeedCandidateRow {
  corpCode: string;
  corpName: string;
  stockCode: string | null;
}

export interface DemoSeedResult {
  resolved: Array<{ name: string; corpCode: string }>;
  unresolved: Array<{
    name: string;
    reason: 'not_found' | 'ambiguous';
    candidates: SeedCandidateRow[];
  }>;
}

const MAX_CANDIDATES = 5;

type Resolution =
  | { ok: true; corpCode: string }
  | { ok: false; reason: 'not_found' | 'ambiguous'; candidates: SeedCandidateRow[] };

/** 상장사 중 회사명 정확 일치로 해석 */
async function resolveListedByExactName(tx: Tx, name: string): Promise<Resolution> {
  const exact = await tx
    .select({ corpCode: corp.corpCode, corpName: corp.corpName, stockCode: corp.stockCode })
    .from(corp)
    .where(and(eq(corp.corpName, name), isNotNull(corp.stockCode)))
    .orderBy(corp.corpCode)
    .limit(MAX_CANDIDATES + 1);
  if (exact.length === 1) return { ok: true, corpCode: exact[0]!.corpCode };
  if (exact.length > 1) {
    return { ok: false, reason: 'ambiguous', candidates: exact.slice(0, MAX_CANDIDATES) };
  }
  const pattern = `%${name.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const similar = await tx
    .select({ corpCode: corp.corpCode, corpName: corp.corpName, stockCode: corp.stockCode })
    .from(corp)
    .where(and(sql`${corp.corpName} ILIKE ${pattern} ESCAPE '\\'`, isNotNull(corp.stockCode)))
    .orderBy(sql`length(${corp.corpName})`, corp.corpName)
    .limit(MAX_CANDIDATES);
  return { ok: false, reason: 'not_found', candidates: similar };
}

/**
 * 데모 시드 실행.
 * 오류: 409 workspace_not_empty (활성 구성원이 있음), 412 master_empty (회사 마스터 비어 있음)
 */
export async function seedDemoWorkspace(
  db: Db,
  ctx: WorkspaceActionContext,
  seed: readonly string[] = DEMO_SEED,
): Promise<DemoSeedResult> {
  return workspaceTxHelpers.inWorkspaceTx(db, async (tx) => {
    const [members] = await tx
      .select({ n: count() })
      .from(workspaceMember)
      .where(isNull(workspaceMember.effectiveTo));
    if (Number(members?.n ?? 0) > 0) {
      throw new ConflictError('workspace_not_empty', WORKSPACE_ERROR_MESSAGES.workspace_not_empty);
    }
    const [master] = await tx.select({ n: count() }).from(corp);
    if (Number(master?.n ?? 0) === 0) {
      throw new PreconditionFailedError('master_empty', WORKSPACE_ERROR_MESSAGES.master_empty);
    }

    const result: DemoSeedResult = { resolved: [], unresolved: [] };
    const used = new Set<string>();
    for (const name of seed.slice(0, MAX_WATCHED_COMPANIES)) {
      const r = await resolveListedByExactName(tx, name);
      if (!r.ok) {
        result.unresolved.push({ name, reason: r.reason, candidates: r.candidates });
        continue;
      }
      if (used.has(r.corpCode)) continue; // 같은 회사가 두 번 해석되면 한 번만 등록
      used.add(r.corpCode);
      await workspaceTxHelpers.insertMember(tx, r.corpCode, ctx);
      result.resolved.push({ name, corpCode: r.corpCode });
    }
    return result;
  });
}
