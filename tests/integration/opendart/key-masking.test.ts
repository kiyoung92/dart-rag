// AC30 (클라이언트): crtfc_key 는 로그·오류·원장·system_state 어디에도 원문으로 남지 않는다.
// registerSecret 에 의존하지 않는 경로(패턴 마스킹, 클라이언트 자체 설계)도 따로 검증한다.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeDartRequest } from '@/core/opendart/client';
import { clearRegisteredSecrets, maskValue } from '@/core/shared/logger';
import { systemState } from '@/db/schema/ops';
import {
  FAKE_DART_KEY,
  createDartHarness,
  ledgerRows,
  listJson,
  statusJson,
} from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const params = {
  corpCode: '00126380',
  bgnDe: '20260223',
  endDe: '20260302',
  pageNo: 1,
  pageCount: 100,
};

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
});
afterEach(() => clearRegisteredSecrets());
afterAll(async () => close());

async function dumpAllPersisted() {
  const ledger = JSON.stringify(await ledgerRows(db));
  const state = JSON.stringify(await db.select().from(systemState));
  return `${ledger}\n${state}`;
}

describe('요청에는 키가 쓰이되 어디에도 남지 않는다', () => {
  it('fetch 에는 crtfc_key 가 실리지만 원장·상태·로그에는 없다 (성공 경로)', async () => {
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: listJson([]) }] });
    await h.client.listFilings(params, { purpose: 'poll', corpCode: '00126380' });
    expect(h.fetch.calls[0]!.url).toContain(`crtfc_key=${FAKE_DART_KEY}`);
    expect(await dumpAllPersisted()).not.toContain(FAKE_DART_KEY);
    expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
  });

  it('등록된 비밀값 없이도(클라이언트가 키를 로그에 넣지 않으므로) 재시도/halt/오류 경로의 로그에 키가 없다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: [new Response('', { status: 500 }), statusJson('010', 'bad'), listJson([])],
        },
      ],
    });
    clearRegisteredSecrets(); // 마스킹 안전망 제거: 로그에 원문이 있다면 그대로 드러난다
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    expect(h.captured.records.length).toBeGreaterThan(0);
    expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
    expect(await dumpAllPersisted()).not.toContain(FAKE_DART_KEY);
  });

  it('인증키가 담긴 오류(undici 식 cause 에 URL 포함)를 로깅해도 가려진다', async () => {
    const url = `https://opendart.test/api/list.json?crtfc_key=${FAKE_DART_KEY}&corp_code=00126380`;
    const cause = new Error(`connect ECONNREFUSED while fetching ${url}`);
    const h = createDartHarness({
      db,
      routes: [
        { match: '/list.json', respond: [Object.assign(new TypeError('fetch failed'), { cause })] },
      ],
      overrides: { maxRetries: 0 },
    });
    const err = await h.client.listFilings(params, { purpose: 'poll' }).catch((e: unknown) => e);
    expect((err as Error).message).not.toContain(FAKE_DART_KEY);
    // 원인 체인에는 원문이 남아 있을 수 있으나, 로거를 거치면 반드시 가려진다
    h.captured.logger.error('호출 실패', { err });
    clearRegisteredSecrets(); // 패턴 마스킹(crtfc_key=)만으로도 가려져야 한다
    h.captured.logger.error('호출 실패(패턴만)', { err });
    expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
    expect(h.captured.text()).toContain('crtfc_key=***');
    expect(JSON.stringify(maskValue(err))).not.toContain(FAKE_DART_KEY);
  });

  it('OpenDART 응답 메시지 속 키는 오류 객체·로그에 남지 않는다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        { match: '/list.json', respond: statusJson('100', `필드 오류 crtfc_key=${FAKE_DART_KEY}`) },
      ],
    });
    const err = (await h.client
      .listFilings(params, { purpose: 'poll' })
      .catch((e: unknown) => e)) as { dartMessage: string; message: string };
    expect(err.dartMessage).not.toContain(FAKE_DART_KEY);
    expect(err.message).not.toContain(FAKE_DART_KEY);
    expect(await dumpAllPersisted()).not.toContain(FAKE_DART_KEY);
  });

  it('describeDartRequest 는 URL 의 키를 가린다', () => {
    const out = describeDartRequest(
      `https://opendart.test/api/list.json?crtfc_key=${FAKE_DART_KEY}&x=1`,
    );
    expect(out).not.toContain(FAKE_DART_KEY);
    expect(out).toContain('crtfc_key=***');
  });

  it('클라이언트 인스턴스는 키 원문 대신 지문만 노출한다', () => {
    const h = createDartHarness({ db });
    expect(h.client.keyFingerprint).toMatch(/^[0-9a-f]{8}$/);
    expect(JSON.stringify(h.client)).not.toContain(FAKE_DART_KEY);
  });

  it('원장의 error_class/dart_status 열에 URL·키가 섞이지 않는다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: [new TypeError(`fetch failed ${FAKE_DART_KEY}`)] }],
      overrides: { maxRetries: 1 },
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    for (const r of await ledgerRows(db)) {
      expect(r.errorClass).toBe('network');
      expect(JSON.stringify(r)).not.toContain(FAKE_DART_KEY);
    }
  });
});
