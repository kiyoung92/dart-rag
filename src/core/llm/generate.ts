// 구조화 출력 생성 디스패처 (워커 전용, M5 요약).
// 제공자별 어댑터(generate-*.ts)로 요청 1회를 보낸다. 재시도는 하지 않는다 (ADR-009: rcept_no 당 호출 1회).

import { generateAnthropic } from './generate-anthropic';
import { generateMock } from './generate-mock';
import { generateOllama } from './generate-ollama';
import { generateOpenAI } from './generate-openai';
import type { StructuredGenerateFn } from './types';

export type {
  GenerateProvider,
  StructuredGenerateFn,
  StructuredGenerateInput,
  StructuredGenerateResult,
} from './types';

export const dispatchStructuredGenerate: StructuredGenerateFn = (input) => {
  switch (input.provider) {
    case 'anthropic':
      return generateAnthropic(input);
    case 'openai':
      return generateOpenAI(input);
    case 'ollama':
      return generateOllama(input);
    case 'mock':
      return generateMock(input);
  }
};
