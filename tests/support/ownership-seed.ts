// P4-M2 읽기 모델·화면 테스트용 지분 시드 (SQL 직접 삽입, 테스트 DB 에만 쓴다. 모든 값은 합성 값이다).
// 지분 표(own_*)는 FK 가 없어 회사(corp) 행 없이도 넣을 수 있지만, 읽기 모델은 corp 를 조인하므로 seedCompany 로 회사를 먼저 만든다.
import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { ownershipRefreshDedupeKey } from '@/lib/ownership';

type Status = 'ok' | 'no_data' | 'failed';
const SHA = 'a'.repeat(64);
const AT = '2026-12-16T03:30:00.000Z';

/** 회사 단위 출처 상태 (관리자 진단 열은 선택 인자) */
export async function seedSourceState(
  db: Db,
  corp: string,
  source: 'majorstock' | 'd001_list',
  status: Status,
  o: {
    fetchedAt?: string | null;
    errorClass?: string | null;
    dartStatus?: string | null;
    failures?: number;
  } = {},
): Promise<void> {
  const fetchedAt = o.fetchedAt === undefined ? (status === 'failed' ? null : AT) : o.fetchedAt;
  await db.execute(sql`
    INSERT INTO own_source_state (corp_code, source, status, row_count, fetched_at, attempted_at,
                                  consecutive_failures, last_error_class, last_dart_status, updated_at)
    VALUES (${corp}, ${source}, ${status}, 0, ${fetchedAt}, ${AT}, ${o.failures ?? 0},
            ${o.errorClass ?? null}, ${o.dartStatus ?? null}, ${AT})`);
}

/** 기간 단위 출처 머리. ok 이면 접수번호가 필요하다 */
export async function seedPeriod(
  db: Db,
  o: {
    corp: string;
    source: 'hyslr' | 'hyslr_chg' | 'stock_tot';
    year: number;
    status?: Status;
    rceptNo?: string | null;
    stlmDt?: string | null;
    reprt?: string;
    fetchedAt?: string | null;
    errorClass?: string | null;
    dartStatus?: string | null;
    failures?: number;
  },
): Promise<string | null> {
  const status = o.status ?? 'ok';
  const rceptNo =
    o.rceptNo === undefined
      ? status === 'ok'
        ? `${o.year + 1}0315${String(Number(o.corp) % 1000000).padStart(6, '0')}`
        : null
      : o.rceptNo;
  const stlm = o.stlmDt === undefined ? (status === 'ok' ? `${o.year}-12-31` : null) : o.stlmDt;
  const fetchedAt = o.fetchedAt === undefined ? (status === 'failed' ? null : AT) : o.fetchedAt;
  await db.execute(sql`
    INSERT INTO own_period_report (corp_code, source, bsns_year, reprt_code, status, rcept_no, stlm_dt,
                                   row_count, content_sha256, fetched_at, attempted_at,
                                   consecutive_failures, last_error_class, last_dart_status, updated_at)
    VALUES (${o.corp}, ${o.source}, ${o.year}, ${o.reprt ?? '11011'}, ${status}, ${rceptNo}, ${stlm},
            0, ${status === 'ok' ? SHA : null}, ${fetchedAt}, ${AT},
            ${o.failures ?? 0}, ${o.errorClass ?? null}, ${o.dartStatus ?? null}, ${AT})`);
  return rceptNo;
}

/** 최대주주 현황 행 (주식 수·지분율은 정확 문자열) */
export async function seedHolder(
  db: Db,
  o: {
    corp: string;
    year: number;
    seq: number;
    nm?: string;
    relate?: string | null;
    stockKnd?: string | null;
    isTotal?: boolean;
    bsisCo?: string | null;
    bsisRt?: string | null;
    trmendCo?: string | null;
    trmendRt?: string | null;
    rm?: string | null;
    reprt?: string;
    rceptNo?: string;
  },
): Promise<void> {
  const nm = o.nm ?? (o.isTotal ? '계' : `합성주주${o.seq}`);
  await db.execute(sql`
    INSERT INTO own_holder (corp_code, bsns_year, reprt_code, seq, rcept_no, nm, nm_key, relate, stock_knd,
                            is_total, bsis_posesn_stock_co, bsis_posesn_stock_qota_rt,
                            trmend_posesn_stock_co, trmend_posesn_stock_qota_rt, rm, raw)
    VALUES (${o.corp}, ${o.year}, ${o.reprt ?? '11011'}, ${o.seq}, ${o.rceptNo ?? `${o.year + 1}0315000001`},
            ${nm}, ${nm}, ${o.relate === undefined ? '본인' : o.relate},
            ${o.stockKnd === undefined ? '보통주' : o.stockKnd}, ${o.isTotal ?? false},
            ${o.bsisCo === undefined ? '1000000' : o.bsisCo}::bigint,
            ${o.bsisRt === undefined ? '10.50' : o.bsisRt}::numeric,
            ${o.trmendCo === undefined ? '1100000' : o.trmendCo}::bigint,
            ${o.trmendRt === undefined ? '11.25' : o.trmendRt}::numeric,
            ${o.rm === undefined ? '-' : o.rm}, '{}'::jsonb)`);
}

/** 최대주주 변동현황 행 */
export async function seedChange(
  db: Db,
  o: {
    corp: string;
    year: number;
    seq: number;
    changeOn?: string | null;
    name?: string | null;
    co?: string | null;
    rt?: string | null;
    cause?: string | null;
    rm?: string | null;
  },
): Promise<void> {
  await db.execute(sql`
    INSERT INTO own_holder_change (corp_code, bsns_year, reprt_code, seq, rcept_no, change_on,
                                   mxmm_shrholdr_nm, posesn_stock_co, qota_rt, change_cause, rm, raw)
    VALUES (${o.corp}, ${o.year}, '11011', ${o.seq}, ${`${o.year + 1}0315000001`},
            ${o.changeOn === undefined ? `${o.year}-06-01` : o.changeOn},
            ${o.name === undefined ? '합성대주주' : o.name},
            ${o.co === undefined ? '2000000' : o.co}::bigint,
            ${o.rt === undefined ? '12.5' : o.rt}::numeric,
            ${o.cause === undefined ? '장내매수' : o.cause},
            ${o.rm === undefined ? null : o.rm}, '{}'::jsonb)`);
}

/** 주식의 총수 행 */
export async function seedShare(
  db: Db,
  o: {
    corp: string;
    year: number;
    seq: number;
    se?: string;
    istc?: string | null;
    tesstk?: string | null;
    distb?: string | null;
  },
): Promise<void> {
  await db.execute(sql`
    INSERT INTO own_share_total (corp_code, bsns_year, reprt_code, seq, rcept_no, se, isu_stock_totqy,
                                 now_to_isu_stock_totqy, istc_totqy, tesstk_co, distb_stock_co, raw)
    VALUES (${o.corp}, ${o.year}, '11011', ${o.seq}, ${`${o.year + 1}0315000002`}, ${o.se ?? '보통주'},
            100000000::bigint, 10000000::bigint,
            ${o.istc === undefined ? '9500000' : o.istc}::bigint,
            ${o.tesstk === undefined ? '500000' : o.tesstk}::bigint,
            ${o.distb === undefined ? '9000000' : o.distb}::bigint, '{}'::jsonb)`);
}

/** 대량보유 상황보고 행 (supersededAt 이 있으면 정정으로 대체된 행) */
export async function seedMajor(
  db: Db,
  o: {
    corp: string;
    rceptNo: string;
    rceptDt: string;
    repror?: string;
    reprorKey?: string;
    reportTp?: string | null;
    stkqy?: string | null;
    stkqyIrds?: string | null;
    stkrt?: string | null;
    stkrtIrds?: string | null;
    reportResn?: string | null;
    supersededAt?: string | null;
  },
): Promise<void> {
  const repror = o.repror ?? '합성보고자';
  await db.execute(sql`
    INSERT INTO own_major_holding (corp_code, rcept_no, rcept_dt, report_tp, repror, repror_key, stkqy,
                                   stkqy_irds, stkrt, stkrt_irds, report_resn, raw, superseded_at,
                                   first_seen_at, updated_at)
    VALUES (${o.corp}, ${o.rceptNo}, ${o.rceptDt}, ${o.reportTp === undefined ? '일반' : o.reportTp},
            ${repror}, ${o.reprorKey ?? repror},
            ${o.stkqy === undefined ? '1234567' : o.stkqy}::bigint,
            ${o.stkqyIrds === undefined ? '10000' : o.stkqyIrds}::bigint,
            ${o.stkrt === undefined ? '5.25' : o.stkrt}::numeric,
            ${o.stkrtIrds === undefined ? '0.10' : o.stkrtIrds}::numeric,
            ${o.reportResn === undefined ? '단순 투자 목적' : o.reportResn},
            '{}'::jsonb, ${o.supersededAt ?? null}, ${AT}, ${AT})`);
}

/** 이전 5% 보고 목록(D001) 메타데이터 행 */
export async function seedMeta(
  db: Db,
  o: {
    corp: string;
    rceptNo: string;
    rceptDt: string;
    reportNm?: string;
    flrNm?: string | null;
    isAmendment?: boolean;
    supersededAt?: string | null;
  },
): Promise<void> {
  const nm = o.reportNm ?? '주식등의대량보유상황보고서(일반)';
  await db.execute(sql`
    INSERT INTO own_filing_meta (corp_code, rcept_no, rcept_dt, report_nm, base_report_nm, is_amendment,
                                 flr_nm, superseded_at, first_seen_at, updated_at)
    VALUES (${o.corp}, ${o.rceptNo}, ${o.rceptDt}, ${nm}, ${nm}, ${o.isAmendment ?? false},
            ${o.flrNm === undefined ? '합성제출인' : o.flrNm}, ${o.supersededAt ?? null}, ${AT}, ${AT})`);
}

/** ownership.refresh 작업 1건 (회사당 활성 작업은 dedupe 키로 최대 1건) */
export async function seedRefreshJob(
  db: Db,
  corp: string,
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'dead' = 'queued',
): Promise<void> {
  // 끝난 작업도 같은 dedupe 키를 가진다 (유일성은 활성 상태에서만 적용된다) — 읽기 모델이 상태로 걸러야 한다
  const running = status === 'running';
  await db.execute(sql`
    INSERT INTO jobs (queue, payload, status, dedupe_key, locked_by, locked_until, started_at)
    VALUES ('ownership.refresh', ${JSON.stringify({ corpCode: corp, reason: 'manual' })}::jsonb, ${status},
            ${ownershipRefreshDedupeKey(corp)},
            ${running ? 'test-worker' : null},
            ${running ? sql`now() + interval '5 minutes'` : null},
            ${running ? sql`now()` : null})`);
}

/** 관심 회사 이력 한 건 (effectiveTo 가 있으면 이전 관심 회사) */
export async function seedMember(
  db: Db,
  corp: string,
  o: { from?: string; to?: string | null } = {},
): Promise<void> {
  await db.execute(sql`
    INSERT INTO workspace_member (corp_code, effective_from, effective_to, backfill_status, created_by)
    VALUES (${corp}, ${o.from ?? '2026-01-01T00:00:00.000Z'}, ${o.to ?? null}, 'done', 'test')`);
}
