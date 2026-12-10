// P2-M2 M2-12: src/worker/main.ts 의 색인 배선 정적 검사 (기동 진입점은 실행할 수 없어 소스를 읽어 확인한다)
// - REPORT_INDEX_ENABLED=false 면 핸들러(createHandlers)와 스윕(tick) 둘 다에 reportIndex 를 넘기지 않는다
// - 색인 설정은 OLLAMA_BASE_URL·OLLAMA_EMBED_MODEL 만 쓰고 텍스트 생성 제공자 설정과 무관하다
// - llm 레인 동시성은 1 이다 (요약·색인 직렬화, P2-26)
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(path.resolve(process.cwd(), 'src/worker/main.ts'), 'utf8');
/** 줄 주석을 제거한 코드 */
const code = src
  .split('\n')
  .filter((l) => !l.trim().startsWith('//'))
  .join('\n');

describe('src/worker/main.ts 색인 배선', () => {
  it('reportIndex 설정은 env.REPORT_INDEX_ENABLED 로만 만들고, 꺼져 있으면 undefined 이다', () => {
    const m =
      /const reportIndex[^=]*=\s*env\.REPORT_INDEX_ENABLED\s*\?([\s\S]*?):\s*undefined/.exec(code);
    expect(m, 'env.REPORT_INDEX_ENABLED ? {...} : undefined 형태').not.toBeNull();
    const enabled = m![1]!;
    expect(enabled).toContain('env.OLLAMA_BASE_URL');
    expect(enabled).toContain('env.OLLAMA_EMBED_MODEL');
    expect(enabled).toContain('fetch');
    // 텍스트 생성 제공자 설정을 쓰지 않는다
    expect(enabled).not.toMatch(
      /LLM_PROVIDER|OLLAMA_MODEL\b|resolveProviderConfig|readEffectiveProvider/,
    );
  });

  it('핸들러와 스케줄러 tick 모두 reportIndex 가 있을 때만 받는다 (둘 다 꺼진다)', () => {
    expect(code).toMatch(/\.\.\.\(reportIndex \? \{ reportIndex \} : \{\}\)/); // createHandlers
    expect(code).toMatch(
      /\.\.\.\(reportIndex \? \{ reportIndex: \{ embedModel: reportIndex\.embedModel \} \} : \{\}\)/,
    ); // tick
  });

  it('기동 로그에 worker.report_index { enabled, embedModel } 을 남긴다 (모델명만, 주소·키 없음)', () => {
    const m = /worker\.report_index['"][\s\S]{0,200}?\}/.exec(code);
    expect(m).not.toBeNull();
    expect(m![0]).toContain('enabled');
    expect(m![0]).toContain('embedModel');
    expect(m![0]).not.toMatch(/OLLAMA_BASE_URL|baseUrl|ollamaBaseUrl/);
  });

  it('llm 레인 동시성은 1 이다 (요약과 색인이 동시에 GPU 를 쓰지 않는다)', () => {
    expect(code).toMatch(/\{\s*name:\s*'llm',\s*concurrency:\s*1\s*\}/);
  });

  it('워커 프로세스 표식(markWorkerProcess)을 기동 직후 호출한다 (embedOllama 의 워커 전용 가드)', () => {
    expect(code).toMatch(/markWorkerProcess\(\)/);
  });
});
