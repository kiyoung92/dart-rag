// AC1 (기능): 회사 검색 — 이름 부분 일치, 6자 영숫자 종목코드 정확 일치(대소문자 무시),
// 정렬(종목코드 일치 > 상장사 우선 > 이름 정확 > 접두 > 포함), limit ≤ 20, LIKE 특수문자 이스케이프, 구성원 표시
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { SEARCH_MAX_LIMIT, searchCompanies } from '@/core/master/search';
import { corp } from '@/db/schema/master';
import { workspaceMember } from '@/db/schema/workspace';
import { corpCodeOf } from '../../support/corp-zip';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const NOW = new Date('2026-03-02T00:00:00.000Z');

beforeEach(async () => truncateAll(db));
afterAll(async () => close());

interface Seed {
  n: number;
  name: string;
  stock?: string | null;
  cls?: 'Y' | 'K' | 'N' | 'E';
}
async function seed(rows: Seed[]) {
  await db.insert(corp).values(
    rows.map((r) => ({
      corpCode: corpCodeOf(r.n),
      corpName: r.name,
      stockCode: r.stock ?? null,
      corpCls: r.cls ?? null,
    })),
  );
}
const names = async (q: string, limit?: number) =>
  (await searchCompanies(db, q, limit)).map((h) => h.corpName);

describe('이름 부분 일치와 결과 필드', () => {
  it('부분 문자열로 찾고 corpName/stockCode/corpCls/corpCode/isListed/isWatched 를 돌려준다', async () => {
    await seed([
      { n: 398701, name: '엘앤에프', stock: '066970', cls: 'K' },
      { n: 1, name: '비상장 엘앤에프 협력사' },
      { n: 2, name: '삼성전자', stock: '005930', cls: 'Y' },
    ]);
    const hits = await searchCompanies(db, '앤에');
    expect(hits).toEqual([
      {
        corpCode: '00398701',
        corpName: '엘앤에프',
        stockCode: '066970',
        corpCls: 'K',
        isListed: true,
        isWatched: false,
      },
      {
        corpCode: '00000001',
        corpName: '비상장 엘앤에프 협력사',
        stockCode: null,
        corpCls: null,
        isListed: false,
        isWatched: false,
      },
    ]);
  });

  it('영문은 대소문자를 구분하지 않는다', async () => {
    await seed([
      { n: 1, name: 'LG화학', stock: '051910' },
      { n: 2, name: '엘지화학' },
    ]);
    expect(await names('lg')).toEqual(['LG화학']);
    expect(await names('Lg화')).toEqual(['LG화학']);
  });

  it('공백만/빈 검색어는 빈 배열, 앞뒤 공백은 무시', async () => {
    await seed([{ n: 1, name: '삼성전자', stock: '005930' }]);
    expect(await searchCompanies(db, '')).toEqual([]);
    expect(await searchCompanies(db, '   ')).toEqual([]);
    expect(await names('  삼성  ')).toEqual(['삼성전자']);
  });

  it('SQL 인젝션 문자열은 일반 검색어로만 취급된다', async () => {
    await seed([{ n: 1, name: '삼성전자', stock: '005930' }]);
    expect(await searchCompanies(db, `'; DROP TABLE corp; --`)).toEqual([]);
    expect(await names('삼성')).toEqual(['삼성전자']);
  });

  it('WL13: 활성 구성원이면 isWatched=true, 종료된 구성원·비구성원은 false (membership 필드 없음)', async () => {
    await seed([
      { n: 1, name: '테스트 가', stock: '000001' },
      { n: 2, name: '테스트 나', stock: '000002' },
      { n: 3, name: '테스트 이전', stock: '000003' },
      { n: 4, name: '테스트 없음', stock: '000004' },
    ]);
    const base = { effectiveFrom: NOW, createdBy: 'test', backfillStatus: 'pending' as const };
    await db.insert(workspaceMember).values([
      { ...base, corpCode: '00000001', largeHoldingAlert: true },
      { ...base, corpCode: '00000002' },
      { ...base, corpCode: '00000003', effectiveTo: new Date(NOW.getTime() + 1000) },
    ]);
    const hits = await searchCompanies(db, '테스트');
    const m = Object.fromEntries(hits.map((h) => [h.corpCode, h.isWatched]));
    expect(m).toEqual({
      '00000001': true,
      '00000002': true, // 대량보유 알림 설정과 무관하게 관심 회사
      '00000003': false,
      '00000004': false,
    });
    for (const h of hits) expect(h).not.toHaveProperty('membership');
  });

  it('같은 회사에 과거 종료 이력과 현재 구성원이 있어도 결과가 중복되지 않는다', async () => {
    await seed([{ n: 1, name: '이력회사', stock: '000001' }]);
    const base = { corpCode: '00000001', createdBy: 'test', backfillStatus: 'pending' as const };
    await db.insert(workspaceMember).values([
      { ...base, effectiveFrom: NOW, effectiveTo: new Date(NOW.getTime() + 1000) },
      { ...base, effectiveFrom: new Date(NOW.getTime() + 2000) },
    ]);
    const hits = await searchCompanies(db, '이력');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.isWatched).toBe(true);
  });
});

describe('종목코드 검색 (6자 영숫자, 대소문자 무시)', () => {
  beforeEach(async () => {
    await seed([
      { n: 1, name: '한진칼', stock: '0001A0', cls: 'Y' },
      { n: 2, name: '삼성전자', stock: '005930', cls: 'Y' },
      { n: 3, name: '이름에 005930 포함된 회사' },
      { n: 4, name: '이름에 0001A0 포함된 상장사', stock: '999999' },
    ]);
  });

  it('숫자 종목코드 정확 일치 — 이름에 코드가 들어간 다른 회사보다 먼저', async () => {
    const hits = await searchCompanies(db, '005930');
    expect(hits[0]).toMatchObject({ corpName: '삼성전자', stockCode: '005930', corpCls: 'Y' });
    expect(hits.map((h) => h.corpName)).toContain('이름에 005930 포함된 회사');
  });

  it.each(['0001A0', '0001a0', ' 0001a0 '])(
    '영숫자 종목코드 %j 를 대소문자 무관하게 찾는다',
    async (q) => {
      const hits = await searchCompanies(db, q);
      expect(hits[0]).toMatchObject({ corpName: '한진칼', stockCode: '0001A0' });
    },
  );

  it('종목코드 일치는 상장사 이름 일치보다도 먼저 나온다', async () => {
    const hits = await searchCompanies(db, '0001A0');
    expect(hits.map((h) => h.corpName)).toEqual(['한진칼', '이름에 0001A0 포함된 상장사']);
  });

  it('6자가 아닌 코드(부분/접두)는 종목코드 일치로 취급하지 않는다', async () => {
    // 이름에 '005930' 이 들어간 회사만 이름 부분 일치로 나오고, 종목코드가 005930 인 삼성전자는 나오지 않는다
    expect(await names('005')).toEqual(['이름에 005930 포함된 회사']);
    expect(await names('00593')).toEqual(['이름에 005930 포함된 회사']);
    expect(await names('0059300')).toEqual([]);
  });

  it('존재하지 않는 6자리 코드는 빈 결과', async () => {
    expect(await names('123456')).toEqual([]);
  });
});

describe('정렬: 상장사 우선 > 이름 정확 > 접두 > 포함', () => {
  it('상장사가 비상장사(이름이 더 정확하게 일치해도)보다 먼저', async () => {
    await seed([
      { n: 1, name: '엘앤에프' }, // 비상장, 정확 일치
      { n: 2, name: '엘앤에프플러스', stock: '999991' }, // 상장, 접두 일치
      { n: 3, name: '신엘앤에프', stock: '999992' }, // 상장, 포함 일치
    ]);
    expect(await names('엘앤에프')).toEqual(['엘앤에프플러스', '신엘앤에프', '엘앤에프']);
  });

  it('같은 상장 여부에서는 정확 일치 > 접두 일치 > 포함 일치', async () => {
    await seed([
      { n: 1, name: '가나다 에코', stock: '000011' }, // 포함
      { n: 2, name: '에코프로비엠', stock: '000012' }, // 접두
      { n: 3, name: '에코', stock: '000013' }, // 정확
      { n: 4, name: '에코프로', stock: '000014' }, // 접두 (더 짧음)
    ]);
    expect(await names('에코')).toEqual(['에코', '에코프로', '에코프로비엠', '가나다 에코']);
  });

  it('비상장사끼리도 정확 > 접두 > 포함 순서', async () => {
    await seed([
      { n: 1, name: '신흥 테크' },
      { n: 2, name: '테크윈' },
      { n: 3, name: '테크' },
    ]);
    expect(await names('테크')).toEqual(['테크', '테크윈', '신흥 테크']);
  });

  it('영문 정확 일치도 대소문자 무시', async () => {
    await seed([
      { n: 1, name: 'LGES', stock: '000021' },
      { n: 2, name: 'LGES 부품', stock: '000022' },
    ]);
    expect(await names('lges')).toEqual(['LGES', 'LGES 부품']);
  });

  it('동순위는 이름 길이, 이름, corp_code 순으로 결정적이다', async () => {
    await seed([
      { n: 3, name: '동일 B' },
      { n: 2, name: '동일 A' },
      { n: 1, name: '동일 A' },
    ]);
    const hits = await searchCompanies(db, '동일');
    expect(hits.map((h) => `${h.corpName}/${h.corpCode}`)).toEqual([
      '동일 A/00000001',
      '동일 A/00000002',
      '동일 B/00000003',
    ]);
  });
});

describe('limit ≤ 20', () => {
  beforeEach(async () => {
    await seed(
      Array.from({ length: 50 }, (_, i) => ({
        n: i + 1,
        name: `대량회사${String(i).padStart(2, '0')}`,
      })),
    );
  });

  it('기본 20건', async () => {
    expect(SEARCH_MAX_LIMIT).toBe(20);
    expect(await searchCompanies(db, '대량')).toHaveLength(20);
  });

  it('limit 이 더 작으면 그만큼만, 더 크면 20건으로 제한', async () => {
    expect(await searchCompanies(db, '대량', 5)).toHaveLength(5);
    expect(await searchCompanies(db, '대량', 1000)).toHaveLength(20);
    expect(await searchCompanies(db, '대량', 21)).toHaveLength(20);
  });

  it('limit 이 0 이하/소수여도 최소 1건, 정수로 내림', async () => {
    expect(await searchCompanies(db, '대량', 0)).toHaveLength(1);
    expect(await searchCompanies(db, '대량', -3)).toHaveLength(1);
    expect(await searchCompanies(db, '대량', 3.9)).toHaveLength(3);
  });
});

describe('LIKE 특수문자 이스케이프 (%, _, \\)', () => {
  beforeEach(async () => {
    await seed([
      { n: 1, name: '100%성장' },
      { n: 2, name: '1000성장' },
      { n: 3, name: 'A_B회사' },
      { n: 4, name: 'AxB회사' },
      { n: 5, name: '경로\\회사' },
      { n: 6, name: '일반회사' },
    ]);
  });

  it('% 는 리터럴로만 일치한다', async () => {
    expect(await names('%')).toEqual(['100%성장']);
    expect(await names('100%')).toEqual(['100%성장']);
    expect(await names('%%')).toEqual([]);
  });

  it('_ 는 임의의 한 글자가 아니라 리터럴로 일치한다', async () => {
    expect(await names('_')).toEqual(['A_B회사']);
    expect(await names('A_B')).toEqual(['A_B회사']);
    expect(await names('A_B')).not.toContain('AxB회사');
  });

  it('백슬래시도 리터럴로 일치하며 오류를 내지 않는다', async () => {
    expect(await names('\\')).toEqual(['경로\\회사']);
    expect(await names('\\\\')).toEqual([]);
  });

  it('와일드카드만으로는 전체 목록이 나오지 않는다', async () => {
    expect((await names('%_')).length).toBe(0);
  });
});

describe('종목코드 검색어 이스케이프', () => {
  it('6자 영숫자가 아닌 검색어 속 _ 는 종목코드 매칭에 쓰이지 않는다', async () => {
    await seed([{ n: 1, name: '코드회사', stock: 'ABC123' }]);
    expect(await names('ABC_23')).toEqual([]);
    expect(await names('ABC%23')).toEqual([]);
    expect(await names('ABC123')).toEqual(['코드회사']);
  });
});

describe('corp_cls 전달', () => {
  it('corp_cls 가 있으면 그대로, 없으면 null', async () => {
    await seed([
      { n: 1, name: '코스닥사', stock: '000031', cls: 'K' },
      { n: 2, name: '코스닥아님', stock: '000032' },
    ]);
    await db.update(corp).set({ corpCls: 'N' }).where(eq(corp.corpCode, '00000002'));
    const by = Object.fromEntries(
      (await searchCompanies(db, '코스닥')).map((h) => [h.corpCode, h.corpCls]),
    );
    expect(by).toEqual({ '00000001': 'K', '00000002': 'N' });
  });
});
