// E2E 전역 준비: 테스트 DB 마이그레이션 + 합성 마스터 픽스처 적재 (실제 OpenDART 호출 없음).
import { noopLogger } from '../../../src/core/shared/logger';
import { syncCorpMasterFromZip } from '../../../src/core/master/sync';
import { systemClock } from '../../../src/core/shared/clock';
import { buildCorpCodeZip, corpCodeOf, demoMasterRows } from '../../support/corp-zip';
import { createTestDb, migrateTestDatabase, truncateAll } from '../../support/db';

/** E2E 마스터: 데모 6곳 + 함정 데이터 + 관심 회사 후보 14곳(종목코드 200000~200013) */
export function e2eMasterRows() {
  return [
    ...demoMasterRows(),
    ...Array.from({ length: 14 }, (_, i) => ({
      corpCode: corpCodeOf(i + 1),
      corpName: `후보회사${i + 1}`,
      stockCode: String(200_000 + i),
    })),
  ];
}

export default async function globalSetup(): Promise<void> {
  await migrateTestDatabase();
  const { db, close } = createTestDb({ max: 2 });
  try {
    await truncateAll(db);
    await syncCorpMasterFromZip(
      { db, clock: systemClock, logger: noopLogger },
      buildCorpCodeZip(e2eMasterRows()),
    );
  } finally {
    await close();
  }
}
