'use client';

// LLM 작업(연결 테스트·Ollama 모델 목록 새로고침) 결과 폴링 훅.
// - 202 { jobId } 를 받은 뒤 GET /api/admin/llm/settings 를 1.5초마다 최대 90초 동안 다시 읽는다.
// - 결과 판정은 호출하는 쪽의 match 함수가 한다 (결과의 jobId 일치 = done, 같은 작업이 대기/실행 중 = pending,
//   둘 다 아니면 lost = 작업 실패 또는 설정 변경).
// - 컴포넌트가 사라지면 진행 중인 요청과 대기를 모두 중단한다 (AbortController).
import { useCallback, useEffect, useRef } from 'react';
import type { LlmSettingsDTO } from '@/server/contracts';
import { apiRequest } from '../api-client';

/** 폴링 간격 (ms) */
export const LLM_POLL_INTERVAL_MS = 1500;
/** 폴링 최대 시간 (ms) */
export const LLM_POLL_TIMEOUT_MS = 90_000;

export type LlmJobMatch = 'done' | 'pending' | 'lost';

export type LlmPollOutcome =
  | { kind: 'done'; settings: LlmSettingsDTO }
  | { kind: 'lost'; settings: LlmSettingsDTO }
  | { kind: 'timeout'; settings: LlmSettingsDTO | null }
  | { kind: 'error'; message: string }
  | { kind: 'aborted' };

export interface LlmPollOptions {
  /** 최신 설정에서 작업 결과 상태를 판정한다 */
  match: (settings: LlmSettingsDTO) => LlmJobMatch;
  /** 읽어 올 때마다 최신 설정을 전달한다 (화면 갱신용) */
  onSnapshot?: (settings: LlmSettingsDTO) => void;
}

/** signal 이 중단되면 즉시 끝나는 대기. 중단되었으면 false */
function wait(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      resolve(false);
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function useLlmJobPoll() {
  const controllerRef = useRef<AbortController | null>(null);

  // 화면을 떠나면 폴링을 중단한다
  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, []);

  const poll = useCallback(
    async ({ match, onSnapshot }: LlmPollOptions): Promise<LlmPollOutcome> => {
      // 이전 폴링이 남아 있으면 정리한다 (동시에 하나만)
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      const { signal } = controller;
      const deadline = Date.now() + LLM_POLL_TIMEOUT_MS;
      let latest: LlmSettingsDTO | null = null;

      try {
        while (Date.now() < deadline) {
          if (!(await wait(LLM_POLL_INTERVAL_MS, signal))) return { kind: 'aborted' };
          const res = await apiRequest<LlmSettingsDTO>('/api/admin/llm/settings', { signal });
          if (signal.aborted) return { kind: 'aborted' };
          if (!res.ok) {
            // 세션 만료·권한 오류는 더 기다려도 해결되지 않는다. 그 밖의 일시 오류는 다시 시도한다
            if (res.status === 401 || res.status === 403) {
              return { kind: 'error', message: res.message };
            }
            continue;
          }
          if (res.data === null) continue;
          latest = res.data;
          onSnapshot?.(latest);
          const state = match(latest);
          if (state === 'done') return { kind: 'done', settings: latest };
          if (state === 'lost') return { kind: 'lost', settings: latest };
        }
        return { kind: 'timeout', settings: latest };
      } finally {
        if (controllerRef.current === controller) controllerRef.current = null;
      }
    },
    [],
  );

  return { poll } as const;
}
