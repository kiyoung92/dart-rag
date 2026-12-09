// 워커 프로세스 표식 (M3, LS5 심층 방어).
// API 키 복호화(openApiKey)는 워커 프로세스에서만 허용한다. 표식은 모듈 수준 변수이므로
// 환경 변수로 켤 수 없고, 워커 진입점(src/worker/main.ts)이 기동 직후 markWorkerProcess() 를 호출해야만 켜진다.
// 웹 프로세스가 경계 규칙을 우회해 이 디렉터리를 import 하더라도 복호화는 실패한다.

let workerProcess = false;

/** 현재 프로세스를 워커로 표시한다 (워커 진입점에서만 호출) */
export function markWorkerProcess(): void {
  workerProcess = true;
}

/** 현재 프로세스가 워커로 표시되었는지 */
export function isWorkerProcess(): boolean {
  return workerProcess;
}

/** 워커가 아닌 프로세스에서 복호화·키 해석을 시도했을 때 던지는 고정 오류 (키 재료는 담지 않는다) */
export class DecryptNotAllowedError extends Error {
  constructor() {
    super('decrypt_not_allowed_outside_worker');
    this.name = 'DecryptNotAllowedError';
  }
}

/** 워커 프로세스가 아니면 DecryptNotAllowedError 를 던진다 */
export function assertWorkerProcess(): void {
  if (!workerProcess) throw new DecryptNotAllowedError();
}
