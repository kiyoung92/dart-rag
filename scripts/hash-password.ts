// 관리자 비밀번호 해시 생성기.
// 사용법: pnpm hash-password   (권장: 프롬프트에 비밀번호 입력, 화면에 표시되지 않음)
//  - 비밀번호를 명령줄 인자나 echo 파이프로 넘기지 않는다 (셸 히스토리·프로세스 목록에 남는다).
//    표준 입력이 터미널이 아니면 표준 입력 전체를 비밀번호로 읽지만, 이는 비밀번호 관리자 등
//    히스토리에 남지 않는 도구와 연결할 때만 사용한다.
// 출력 형식·파라미터·검증 규칙: src/core/shared/scrypt-format.ts (M1 검증기와 공유)
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import {
  SCRYPT_DEFAULTS,
  deriveScryptKey,
  formatScryptHash,
  parseScryptHash,
} from '../src/core/shared/scrypt-format';

const MIN_PASSWORD_LENGTH = 12;

async function readPiped(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks)
    .toString('utf8')
    .replace(/\r?\n$/, '');
}

async function promptHidden(question: string): Promise<string> {
  // 입력 문자를 화면에 출력하지 않는 출력 스트림
  let muted = false;
  const output = new Writable({
    write(chunk: Buffer, _enc, cb) {
      if (!muted) process.stderr.write(chunk);
      cb();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      process.stderr.write('\n');
      resolve(answer);
    });
    muted = true;
  });
}

async function main(): Promise<void> {
  let password: string;
  if (process.stdin.isTTY) {
    password = await promptHidden('관리자 비밀번호: ');
    const again = await promptHidden('비밀번호 확인: ');
    if (password !== again) {
      console.error('비밀번호가 일치하지 않습니다.');
      process.exit(1);
    }
  } else {
    password = await readPiped();
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    console.error(`비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.`);
    process.exit(1);
  }
  const params = { N: SCRYPT_DEFAULTS.N, r: SCRYPT_DEFAULTS.r, p: SCRYPT_DEFAULTS.p };
  const salt = randomBytes(SCRYPT_DEFAULTS.saltLen);
  const key = await deriveScryptKey(password, salt, SCRYPT_DEFAULTS.keyLen, params);
  const encoded = formatScryptHash(params, salt, key);
  // 검증기(M1)가 그대로 받아들일 수 있는 형식인지 자체 확인
  if (!parseScryptHash(encoded)) throw new Error('생성한 해시가 검증 형식과 맞지 않습니다.');
  // 해시 문자열만 stdout 으로 출력 (ADMIN_PASSWORD_HASH 에 그대로 붙여넣기)
  process.stdout.write(`${encoded}\n`);
}

main().catch((err: unknown) => {
  console.error('해시 생성 실패:', err instanceof Error ? err.message : '알 수 없는 오류');
  process.exit(1);
});
