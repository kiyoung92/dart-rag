// 마이그레이션 실행기 (scripts/migrate.ts 및 테스트 하네스에서 사용).
// drizzle/ 폴더의 SQL 마이그레이션을 순서대로 적용한다. 이미 적용된 것은 건너뛴다.
//
// 보호 모드(guard, 컨테이너 기동 시 docker compose 의 migrate 서비스가 사용):
// - 빈 DB(drizzle.__drizzle_migrations 가 없거나 행이 0개): 전부 적용한다.
// - 적용할 것이 없으면 아무것도 하지 않는다.
// - 데이터가 있는 DB 에 미적용 마이그레이션이 있으면 적용하지 않고 'refused' 를 돌려준다
//   (사용자가 pg_dump 로 백업한 뒤 보호 모드 없이 명시적으로 적용해야 한다 — CLAUDE.md 백업·승인 규칙).
//   적용 기록이 없어도 public 스키마에 테이블이 있으면 빈 DB 로 보지 않는다 (기록만 빠진 복원·TRUNCATE 대비).
// - DB 가 이미지의 저널보다 앞서 있으면(저널의 마지막 when 보다 나중의 적용 기록) 'db-ahead' 로 거부한다
//   (더 새 커밋에서 마이그레이션한 공유 DB 에 옛 이미지가 뜨지 않도록 — 같은 커밋 이상에서 이미지를 다시 빌드).
// 동시 실행: 확인과 적용을 한 세션에서 advisory lock(hashtext('dart-api-migrate')) 안에서 수행한다
// (compose 의 migrate 와 pnpm db:migrate 가 겹쳐도 하나씩 실행). 락·DDL 대기는 lock_timeout 으로 제한하고,
// 접속은 connectionTimeoutMillis 로 제한해 멈춘 접속에서 끝없이 기다리지 않는다.
// drizzle 마이그레이션은 되돌리기(down) 스크립트가 없는 전진 전용이다 — 되돌리려면 적용 전 백업으로 복원한다.
// 미적용 판정은 drizzle pg 마이그레이터와 같다: 저널 항목의 when(folderMillis)이 마지막 적용 기록의
// created_at 보다 크면 미적용이다 (drizzle-orm/pg-core/dialect.js migrate).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type pg from 'pg';
import { createPool } from './client';

/** 저장소 루트의 drizzle/ 폴더 (현재 작업 디렉터리 기준) */
export const MIGRATIONS_FOLDER = path.resolve(process.cwd(), 'drizzle');

/** 저널(meta/_journal.json)의 마이그레이션 항목 */
export interface JournalEntry {
  tag: string;
  /** drizzle 의 folderMillis (적용 기록의 created_at 과 비교) */
  when: number;
}

/** DB 의 마이그레이션 적용 상태 */
export interface PendingMigrations {
  /** 빈 DB 인지 (적용 기록이 없고(기록 테이블이 없거나 행이 0개) public 스키마에 테이블도 없음) */
  fresh: boolean;
  /** 아직 적용되지 않은 마이그레이션 태그 (저널 순서) */
  pending: string[];
}

/**
 * - fresh-applied: 빈 DB 에 전부 적용 / applied: 미적용분 적용 / up-to-date: 적용할 것 없음
 * - refused: 보호 모드에서 데이터가 있는 DB 의 미적용분을 거부
 * - db-ahead: 보호 모드에서 DB 가 저널보다 앞서 있어 거부 (이미지가 DB 보다 오래된 커밋에서 빌드됨)
 */
export type MigrationStatus = 'fresh-applied' | 'up-to-date' | 'applied' | 'refused' | 'db-ahead';

export interface MigrationResult {
  status: MigrationStatus;
  /** 실행 전 미적용 마이그레이션 태그 (refused 이면 적용되지 않은 채 남은 목록) */
  pending: string[];
}

export interface RunMigrationsOptions {
  /** 데이터가 있는 DB 에 미적용 마이그레이션이 있거나 DB 가 저널보다 앞서 있으면 적용하지 않는다 */
  guard?: boolean;
}

/** 마이그레이션 폴더의 저널 항목을 읽는다 (drizzle readMigrationFiles 와 같은 파일) */
export function readMigrationJournal(migrationsFolder = MIGRATIONS_FOLDER): JournalEntry[] {
  const raw = readFileSync(path.join(migrationsFolder, 'meta', '_journal.json'), 'utf8');
  const parsed = JSON.parse(raw) as { entries?: unknown };
  if (!Array.isArray(parsed.entries)) {
    throw new Error('마이그레이션 저널 형식이 올바르지 않습니다 (entries 없음).');
  }
  return parsed.entries.map((e: unknown) => {
    const entry = e as { tag?: unknown; when?: unknown };
    if (typeof entry.tag !== 'string' || typeof entry.when !== 'number') {
      throw new Error('마이그레이션 저널 항목 형식이 올바르지 않습니다 (tag/when).');
    }
    return { tag: entry.tag, when: entry.when };
  });
}

/**
 * 순수 계산: 마지막 적용 기록의 created_at(없으면 null) 기준 미적용 태그 목록.
 * drizzle 마이그레이터와 같은 규칙(when > lastCreatedAt)을 쓴다.
 */
export function pendingFromJournal(
  entries: readonly JournalEntry[],
  lastCreatedAt: number | null,
): string[] {
  if (lastCreatedAt === null) return entries.map((e) => e.tag);
  return entries.filter((e) => e.when > lastCreatedAt).map((e) => e.tag);
}

/** 마이그레이션 도구 커넥션의 애플리케이션 이름 */
const MIGRATE_APP_NAME = 'dart-api-migrate';
/** 새 커넥션 연결 대기 상한 (멈춘 접속에서 끝없이 기다리지 않도록) */
const CONNECT_TIMEOUT_MS = 5000;
/** 마이그레이션 직렬화용 advisory lock 키 (hashtext, 세션 단위) */
const MIGRATE_LOCK_KEY = 'dart-api-migrate';
/** advisory lock·DDL 락 대기 상한 (다른 실행기·장기 트랜잭션에 막히면 실패로 끝낸다) */
const LOCK_TIMEOUT = '30s';

type Queryable = { query: (text: string) => Promise<{ rows: unknown[] }> };

/** DB 상태 (내부용): 미적용 목록 + DB 가 저널보다 앞서 있는지 */
interface MigrationState extends PendingMigrations {
  ahead: boolean;
}

function createMigratePool(connectionString: string): pg.Pool {
  return createPool(connectionString, {
    max: 1,
    applicationName: MIGRATE_APP_NAME,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
}

/** 마지막 적용 기록의 created_at. 기록 테이블이 없거나 비어 있으면 null (읽기 전용 조회) */
async function readLastCreatedAt(client: Queryable): Promise<number | null> {
  const reg = await client.query(
    `SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present`,
  );
  const present = (reg.rows[0] as { present?: boolean } | undefined)?.present === true;
  if (!present) return null;
  const res = await client.query(
    `SELECT max(created_at)::text AS last FROM drizzle.__drizzle_migrations`,
  );
  const last = (res.rows[0] as { last?: string | null } | undefined)?.last;
  return last == null ? null : Number(last);
}

/** public 스키마에 테이블이 하나라도 있는지 (앱 데이터가 있는 DB 판정, 읽기 전용) */
async function hasPublicTables(client: Queryable): Promise<boolean> {
  const res = await client.query(
    `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public') AS present`,
  );
  return (res.rows[0] as { present?: boolean } | undefined)?.present === true;
}

/** DB 를 바꾸지 않고 적용 상태를 읽는다 */
async function readMigrationState(
  client: Queryable,
  entries: readonly JournalEntry[],
): Promise<MigrationState> {
  const last = await readLastCreatedAt(client);
  const fresh = last === null && !(await hasPublicTables(client));
  const journalLast = entries.reduce<number | null>(
    (max, e) => (max === null || e.when > max ? e.when : max),
    null,
  );
  // 저널에 없는(더 나중의) 적용 기록이 있으면 DB 가 이미지보다 앞서 있다
  const ahead = last !== null && (journalLast === null || last > journalLast);
  return { fresh, pending: pendingFromJournal(entries, last), ahead };
}

/** DB 의 미적용 마이그레이션 목록 (DB 를 바꾸지 않는다) */
export async function listPendingMigrations(
  connectionString: string,
  migrationsFolder = MIGRATIONS_FOLDER,
): Promise<PendingMigrations> {
  const entries = readMigrationJournal(migrationsFolder);
  const pool = createMigratePool(connectionString);
  try {
    const { fresh, pending } = await readMigrationState(pool, entries);
    return { fresh, pending };
  } finally {
    await pool.end();
  }
}

export async function runMigrations(
  connectionString: string,
  migrationsFolder = MIGRATIONS_FOLDER,
  options: RunMigrationsOptions = {},
): Promise<MigrationResult> {
  const entries = readMigrationJournal(migrationsFolder);
  const pool = createMigratePool(connectionString);
  const client = await pool.connect().catch(async (err: unknown) => {
    await pool.end();
    throw err;
  });
  let locked = false;
  try {
    // 확인과 적용을 같은 세션에서 직렬화한다 (락 대기·DDL 락 대기는 lock_timeout 으로 제한)
    await client.query(`SET lock_timeout = '${LOCK_TIMEOUT}'`);
    await client.query(`SELECT pg_advisory_lock(hashtext('${MIGRATE_LOCK_KEY}'))`);
    locked = true;

    const state = await readMigrationState(client, entries);
    if (state.pending.length === 0) {
      return { status: options.guard && state.ahead ? 'db-ahead' : 'up-to-date', pending: [] };
    }
    if (options.guard && !state.fresh) return { status: 'refused', pending: state.pending };

    // drizzle 은 같은 커넥션에서 BEGIN … COMMIT 한 트랜잭션으로 적용한다 (실패하면 전부 롤백)
    await migrate(drizzle({ client }), { migrationsFolder });
    return { status: state.fresh ? 'fresh-applied' : 'applied', pending: state.pending };
  } finally {
    if (locked) {
      // 세션 락은 커넥션이 닫혀도 풀리지만, 명시적으로 해제한다 (실패는 무시)
      await client
        .query(`SELECT pg_advisory_unlock(hashtext('${MIGRATE_LOCK_KEY}'))`)
        .catch(() => undefined);
    }
    client.release();
    await pool.end();
  }
}

/** 접속 가능 여부만 확인한다 (SELECT 1). 실패하면 예외 */
export async function pingDatabase(connectionString: string): Promise<void> {
  const pool = createMigratePool(connectionString);
  try {
    await pool.query('SELECT 1');
  } finally {
    await pool.end();
  }
}
