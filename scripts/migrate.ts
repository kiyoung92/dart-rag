// 사용법:
//   pnpm db:migrate            → DATABASE_URL 에 적용
//   pnpm db:migrate --test     → TEST_DATABASE_URL 에 적용
//   pnpm db:migrate:test       → 위와 동일
//   node dist/migrate.js --guard
//     → 보호 모드 (docker compose 의 migrate 서비스). 빈 DB 면 전부 적용, 적용할 것이 없으면 그대로 종료(0),
//       데이터가 있는 DB 에 미적용 마이그레이션이 있으면 적용하지 않고 안내를 출력한 뒤 종료 코드 3 으로 끝난다
//       (web·worker 는 migrate 가 성공해야 기동하므로 함께 멈춘다). 백업 후 --guard 없이 명시적으로 적용한다.
//       DB 가 이미지의 저널보다 앞서 있으면(더 새 커밋에서 마이그레이션한 DB) 역시 종료 코드 3 으로 멈춘다
//       (DB 에 적용된 마지막 마이그레이션을 포함하는 커밋에서 이미지를 다시 빌드해야 한다).
// 접속 재시도: DB 컨테이너가 healthy 여도 최초 볼륨 초기화(initdb) 중에는 TCP 접속이 잠시 거부될 수 있어
// 2초 간격으로 최대 10회 접속을 확인한 뒤 진행한다 (각 접속 시도는 5초 연결 제한 — src/db/migrate.ts).
import { pingDatabase, runMigrations } from '../src/db/migrate';
import { maskString } from '../src/core/shared/logger';

/** 보호 모드에서 미적용 마이그레이션 또는 DB 앞섬(db-ahead)을 거부했을 때의 종료 코드 */
const EXIT_PENDING_REFUSED = 3;
const CONNECT_ATTEMPTS = 10;
const CONNECT_DELAY_MS = 2000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitForDatabase(url: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await pingDatabase(url);
      return;
    } catch (err) {
      if (attempt >= CONNECT_ATTEMPTS) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(
        `[migrate] DB 접속 대기 중 (${attempt}/${CONNECT_ATTEMPTS}): ${maskString(msg)}`,
      );
      await sleep(CONNECT_DELAY_MS);
    }
  }
}

function printRefusedGuidance(pending: string[]): void {
  console.error(
    '[migrate] 데이터가 있는 DB 에 적용되지 않은 마이그레이션이 있어 자동 적용을 멈췄습니다.',
  );
  console.error(`[migrate] 미적용 마이그레이션 (${pending.length}개): ${pending.join(', ')}`);
  console.error(
    '[migrate] 다음 순서로 백업한 뒤 직접 적용하세요 (README "Local deployment (Docker Compose)" 참고):',
  );
  console.error(
    '[migrate]   1) 백업: docker compose exec -T db pg_dump -U dart -d dart_api > "$HOME/dart-api-backup-$(date +%Y%m%d-%H%M%S).sql"',
  );
  console.error('[migrate]   2) 적용: docker compose run --rm migrate node dist/migrate.js');
  console.error('[migrate]   3) 기동: docker compose up -d');
  console.error('[migrate]   (컨테이너 없이 개발 환경에서는 pnpm db:migrate)');
  console.error(
    '[migrate] 마이그레이션은 되돌리기(down)가 없는 전진 전용입니다. 문제가 생기면 위 백업으로 복원합니다 (README 참고).',
  );
}

function printDbAheadGuidance(): void {
  console.error(
    '[migrate] DB 에 이 이미지의 마이그레이션 저널에 없는(더 나중의) 마이그레이션이 적용돼 있어 기동을 멈췄습니다.',
  );
  console.error(
    '[migrate] 이미지가 DB 보다 오래된 커밋에서 빌드됐습니다 (예: 개발 체크아웃의 더 새 브랜치에서 pnpm db:migrate 를 실행함).',
  );
  console.error(
    '[migrate] DB 에 적용된 마지막 마이그레이션을 포함하는 커밋(또는 그 이후)을 체크아웃한 뒤 이미지를 다시 빌드하세요:',
  );
  console.error('[migrate]   docker compose up -d --build');
  console.error(
    '[migrate] (DB 는 바꾸지 않았습니다. 옛 코드를 새 스키마에서 실행하지 않도록 멈춘 것입니다.)',
  );
}

async function main(): Promise<void> {
  const useTest = process.argv.includes('--test');
  const guard = process.argv.includes('--guard');
  const key = useTest ? 'TEST_DATABASE_URL' : 'DATABASE_URL';
  const url = process.env[key];
  if (!url) {
    console.error(
      `[migrate] ${key} 가 설정되지 않았습니다. .env 를 확인하세요 (.env.example 참고).`,
    );
    process.exit(1);
  }
  await waitForDatabase(url);
  console.log(
    `[migrate] ${key} 에 마이그레이션 적용 중${guard ? ' (보호 모드)' : ''}: ${maskString(url)}`,
  );
  const result = await runMigrations(url, undefined, { guard });
  switch (result.status) {
    case 'up-to-date':
      console.log('[migrate] 적용할 마이그레이션이 없습니다 (no pending).');
      break;
    case 'fresh-applied':
      console.log(
        `[migrate] 빈 DB(fresh)에 마이그레이션 ${result.pending.length}개를 적용했습니다.`,
      );
      break;
    case 'applied':
      console.log(
        `[migrate] 마이그레이션 ${result.pending.length}개를 적용했습니다: ${result.pending.join(', ')}`,
      );
      break;
    case 'refused':
      printRefusedGuidance(result.pending);
      process.exit(EXIT_PENDING_REFUSED);
    case 'db-ahead':
      printDbAheadGuidance();
      process.exit(EXIT_PENDING_REFUSED);
  }
  console.log('[migrate] 완료');
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[migrate] 실패: ${maskString(msg)}`);
  process.exit(1);
});
