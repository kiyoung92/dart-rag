// 회사 마스터 동기화 (AC2: 멱등).
// 1) ZIP 바이트 sha256 이 직전 성공 동기화와 같으면 아무것도 바꾸지 않고 'skipped' 로 기록한다.
// 2) 다르면 한 트랜잭션 안에서 1,000건 배치 upsert:
//    ON CONFLICT (corp_code) DO UPDATE ... WHERE (컬럼들) IS DISTINCT FROM (excluded 컬럼들)
//    → 내용이 같은 행은 갱신되지 않고, 바뀐 행만 갱신되며, 중복 행은 생기지 않는다.
// 3) 파일에서 사라진 회사는 삭제하지 않는다 (과거 공시·구성원 이력 보존).
// corp_cls 는 corpCode.xml 에 없으므로 건드리지 않는다 (list.json 에서 채움, ADR-013).

import { createHash } from 'node:crypto';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { corp, corpMasterSync } from '../../db/schema/master';
import type { Clock } from '../shared/clock';
import type { Logger } from '../shared/logger';
import type { OpenDartClient } from '../opendart/client';
import { DartError } from '../opendart/types';
import { CorpCodeParseError, parseCorpCodeZip, type CorpRecord } from './parse-corp-code';

export const MASTER_UPSERT_BATCH_SIZE = 1000;

/** 이 시간보다 오래 'running' 인 동기화 행은 중단된 것으로 본다 (워커 강제 종료 등) */
export const MASTER_SYNC_ABANDONED_MS = 60 * 60 * 1000;

/** 동기화 직렬화용 advisory lock 키 */
const MASTER_SYNC_LOCK = 'master-sync';

export interface SyncCorpMasterResult {
  status: 'success' | 'skipped';
  syncId: number;
  sha256: string;
  rowsTotal: number;
  inserted: number;
  updated: number;
  /** 형식 오류로 버린 행 수 */
  skippedRows: number;
}

export interface SyncDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** 마지막 성공 동기화 (없으면 null) */
export async function getLastSuccessfulMasterSync(db: Db) {
  const [row] = await db
    .select()
    .from(corpMasterSync)
    .where(eq(corpMasterSync.status, 'success'))
    .orderBy(desc(corpMasterSync.startedAt), desc(corpMasterSync.id))
    .limit(1);
  return row ?? null;
}

/**
 * 오래된 'running' 동기화 행을 failed(error_code='abandoned')로 정리한다.
 * 프로세스가 트랜잭션 도중 죽으면 회사 테이블은 롤백되지만 이력 행은 running 으로 남기 때문이다.
 * 반환: 정리한 행 수
 */
export async function failAbandonedMasterSyncs(db: Db, now: Date): Promise<number> {
  const res = await db
    .update(corpMasterSync)
    .set({ status: 'failed', finishedAt: now, errorCode: 'abandoned' })
    .where(
      and(
        eq(corpMasterSync.status, 'running'),
        lt(corpMasterSync.startedAt, new Date(now.getTime() - MASTER_SYNC_ABANDONED_MS)),
      ),
    );
  return res.rowCount ?? 0;
}

/** 레코드 배치 upsert. 반환: [삽입 수, 갱신 수] */
async function upsertBatch(
  tx: Parameters<Parameters<Db['transaction']>[0]>[0],
  batch: CorpRecord[],
  now: Date,
): Promise<[number, number]> {
  const rows = await tx
    .insert(corp)
    .values(
      batch.map((r) => ({
        corpCode: r.corpCode,
        corpName: r.corpName,
        corpNameEng: r.corpNameEng,
        stockCode: r.stockCode,
        modifyDate: r.modifyDate,
        firstSeenAt: now,
        lastSeenAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: corp.corpCode,
      set: {
        corpName: sql`excluded.corp_name`,
        corpNameEng: sql`excluded.corp_name_eng`,
        stockCode: sql`excluded.stock_code`,
        modifyDate: sql`excluded.modify_date`,
        lastSeenAt: sql`excluded.last_seen_at`,
      },
      setWhere: sql`(${corp.corpName}, ${corp.corpNameEng}, ${corp.stockCode}, ${corp.modifyDate})
        IS DISTINCT FROM (excluded.corp_name, excluded.corp_name_eng, excluded.stock_code, excluded.modify_date)`,
    })
    // xmax = 0 이면 새로 삽입된 행, 아니면 갱신된 행 (내용이 같아 건너뛴 행은 반환되지 않음)
    .returning({ inserted: sql<boolean>`(xmax = 0)` });
  let inserted = 0;
  for (const r of rows) if (r.inserted) inserted++;
  return [inserted, rows.length - inserted];
}

/**
 * 이미 내려받은 corpCode ZIP 으로 마스터를 동기화한다.
 * 실패하면 동기화 이력에 failed 로 남기고 오류를 다시 던진다 (회사 테이블은 롤백되어 그대로).
 */
export async function syncCorpMasterFromZip(
  deps: SyncDeps,
  zipBytes: Uint8Array,
): Promise<SyncCorpMasterResult> {
  const { db, clock, logger } = deps;
  const sha = sha256Hex(zipBytes);
  const startedAt = clock.now();

  const abandoned = await failAbandonedMasterSyncs(db, startedAt);
  if (abandoned > 0) logger.warn('master.sync_abandoned_cleared', { count: abandoned });

  const last = await getLastSuccessfulMasterSync(db);
  if (last?.sourceSha256 === sha) {
    const [row] = await db
      .insert(corpMasterSync)
      .values({
        startedAt,
        finishedAt: clock.now(),
        status: 'skipped',
        sourceSha256: sha,
        rowsTotal: last.rowsTotal,
        inserted: 0,
        updated: 0,
      })
      .returning({ id: corpMasterSync.id });
    logger.info('master.sync_skipped', { reason: 'same_sha256' });
    return {
      status: 'skipped',
      syncId: row!.id,
      sha256: sha,
      rowsTotal: last.rowsTotal ?? 0,
      inserted: 0,
      updated: 0,
      skippedRows: 0,
    };
  }

  const [started] = await db
    .insert(corpMasterSync)
    .values({ startedAt, status: 'running', sourceSha256: sha })
    .returning({ id: corpMasterSync.id });
  const syncId = started!.id;

  try {
    const parsed = parseCorpCodeZip(zipBytes);
    let inserted = 0;
    let updated = 0;
    await db.transaction(async (tx) => {
      // 동시에 두 동기화가 돌더라도 순서대로 적용되도록 직렬화
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${MASTER_SYNC_LOCK}))`);
      const now = clock.now();
      for (let i = 0; i < parsed.records.length; i += MASTER_UPSERT_BATCH_SIZE) {
        const [ins, upd] = await upsertBatch(
          tx,
          parsed.records.slice(i, i + MASTER_UPSERT_BATCH_SIZE),
          now,
        );
        inserted += ins;
        updated += upd;
      }
      await tx
        .update(corpMasterSync)
        .set({
          status: 'success',
          finishedAt: clock.now(),
          rowsTotal: parsed.records.length,
          inserted,
          updated,
        })
        .where(and(eq(corpMasterSync.id, syncId), eq(corpMasterSync.status, 'running')));
    });
    logger.info('master.sync_succeeded', {
      rowsTotal: parsed.records.length,
      inserted,
      updated,
      skippedRows: parsed.skipped,
    });
    return {
      status: 'success',
      syncId,
      sha256: sha,
      rowsTotal: parsed.records.length,
      inserted,
      updated,
      skippedRows: parsed.skipped,
    };
  } catch (err) {
    await markSyncFailed(db, syncId, clock.now(), errorCodeOf(err));
    throw err;
  }
}

function errorCodeOf(err: unknown): string {
  if (err instanceof DartError) return err.errorClass;
  if (err instanceof CorpCodeParseError) return 'parse_error';
  return 'internal_error';
}

async function markSyncFailed(db: Db, syncId: number, now: Date, errorCode: string) {
  await db
    .update(corpMasterSync)
    .set({ status: 'failed', finishedAt: now, errorCode })
    .where(eq(corpMasterSync.id, syncId));
}

export interface RunMasterSyncDeps extends SyncDeps {
  client: Pick<OpenDartClient, 'downloadCorpCode'>;
  signal?: AbortSignal;
}

/** corpCode.xml 을 내려받아 동기화한다 (master.sync 작업 핸들러 본체) */
export async function runMasterSync(deps: RunMasterSyncDeps): Promise<SyncCorpMasterResult> {
  let bytes: Uint8Array;
  try {
    bytes = await deps.client.downloadCorpCode({ purpose: 'master', signal: deps.signal });
  } catch (err) {
    // 다운로드 실패도 이력에 남긴다 (상태 화면에서 확인)
    const now = deps.clock.now();
    await deps.db.insert(corpMasterSync).values({
      startedAt: now,
      finishedAt: now,
      status: 'failed',
      errorCode: errorCodeOf(err),
    });
    throw err;
  }
  return syncCorpMasterFromZip(deps, bytes);
}
