'use client';

// 관리자용 LLM 설정 편집기 (설정 화면, ADR-027).
// - 사용할 제공자(사용 안 함/Ollama/Claude/OpenAI) 선택·적용. mock 은 화면에서 고를 수 없다.
// - 제공자 카드 3개: 모델 저장, API 키 저장·삭제(Claude/OpenAI), Ollama 모델 목록 새로고침, 연결 테스트.
// - 작업 등록(202 { jobId }) 뒤에는 설정을 1.5초마다 다시 읽어 결과를 기다리고(최대 90초), 결과를 대화상자로 알린다.
// - 모든 동작 결과는 ResultDialog 로 알리고, 닫으면 동작을 시작한 버튼으로 포커스를 되돌린다 (ADR-029).
// - 변경 API 응답(LlmSettingsDTO)으로 화면 상태를 바로 교체한다. API 키 원문은 저장 후 즉시 입력란에서 지운다.
// - 처리 중에는 모든 동작 버튼을 비활성화해 중복 제출을 막는다.
import { useId, useRef, useState, type RefObject } from 'react';
import {
  LLM_ACTIVE_PROVIDERS,
  LLM_PROVIDER_IDS,
  LLM_PROVIDER_LABELS,
  type ApiKeyProviderId,
  type JobAcceptedResponse,
  type LlmActiveProvider,
  type LlmApiKeyRequest,
  type LlmProviderId,
  type LlmProviderModelRequest,
  type LlmSettingsDTO,
  type LlmSettingsUpdateRequest,
} from '@/server/contracts';
import { apiRequest, type ApiResult } from '../api-client';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import {
  firstFocusableIn,
  ResultDialog,
  useResultDialog,
  type ResultTone,
} from '../ui/ResultDialog';
import {
  formatLatency,
  keySourceLabel,
  LLM_PROVIDER_SHORT_NAMES,
  LlmProviderCard,
  llmCardHeadingId,
} from './LlmProviderCard';
import { useLlmJobPoll, type LlmJobMatch } from './use-llm-job-poll';

const SECTION_HEADING_ID = 'llm-settings-heading';

const SETTINGS_PATH = '/api/admin/llm/settings';

function providerPath(provider: LlmProviderId): string {
  return `/api/admin/llm/providers/${encodeURIComponent(provider)}`;
}

/** 제공자 카드의 동작 버튼이 사라졌거나 비활성일 때 포커스를 옮길 곳 */
function cardFallback(provider: LlmProviderId): () => HTMLElement | null {
  return () => {
    const heading = document.getElementById(llmCardHeadingId(provider));
    return firstFocusableIn(heading?.closest('section') ?? null) ?? heading;
  };
}

/**
 * "제공자 적용" 버튼이 비활성일 때(적용 성공 직후 등) 포커스를 옮길 곳.
 * 선택(checked)된 라디오로 보내고, 없거나 비활성이면 섹션 제목(tabIndex -1)으로 보낸다.
 * 선택되지 않은 첫 라디오("사용 안 함")로는 절대 보내지 않는다.
 */
function applyFallback(
  fieldsetRef: RefObject<HTMLFieldSetElement | null>,
): () => HTMLElement | null {
  return () => {
    const checked = fieldsetRef.current?.querySelector<HTMLInputElement>(
      'input[type="radio"]:checked:not([disabled])',
    );
    return checked ?? document.getElementById(SECTION_HEADING_ID);
  };
}

function initialModelDrafts(settings: LlmSettingsDTO): Record<LlmProviderId, string> {
  return {
    ollama: settings.providers.ollama.model ?? '',
    anthropic: settings.providers.anthropic.model ?? '',
    openai: settings.providers.openai.model ?? '',
  };
}

function sourceText(source: LlmSettingsDTO['activeProviderSource']): string {
  return source === 'env' ? '.env 설정' : '화면에서 저장한 설정';
}

export interface LlmSettingsEditorProps {
  initialSettings: LlmSettingsDTO;
}

export function LlmSettingsEditor({ initialSettings }: LlmSettingsEditorProps) {
  const [settings, setSettings] = useState(initialSettings);
  const [selected, setSelected] = useState<LlmActiveProvider | null>(
    initialSettings.activeProvider === 'mock' ? null : initialSettings.activeProvider,
  );
  const [modelDrafts, setModelDrafts] = useState(() => initialModelDrafts(initialSettings));
  const [keyDrafts, setKeyDrafts] = useState<Record<ApiKeyProviderId, string>>({
    anthropic: '',
    openai: '',
  });
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const busy = busyAction !== null;
  const result = useResultDialog({ blocked: busy });
  const { poll } = useLlmJobPoll();
  const radioName = useId();
  const providerFieldsetRef = useRef<HTMLFieldSetElement>(null);

  function notify(
    provider: LlmProviderId | null,
    tone: ResultTone,
    title: string,
    message: string,
  ) {
    // provider 가 null 이면 "제공자 적용" 동작이다. 버튼이 아직 활성이면(오류·409) useResultDialog 가
    // 기억한 버튼으로 되돌리고, 비활성이면 선택된 라디오(또는 섹션 제목)로 보낸다.
    const fallback =
      provider === null ? applyFallback(providerFieldsetRef) : cardFallback(provider);
    result.show({ tone, title, message }, { fallback });
  }

  /** 변경 요청 공통 처리: 중복 실행 방지, 실패 시 대화상자 표시 (409 작업 중복은 안내) */
  async function mutate<T>(
    action: string,
    provider: LlmProviderId | null,
    title: string,
    request: () => Promise<ApiResult<T>>,
  ): Promise<T | undefined> {
    if (busy) return undefined;
    // 버튼이 비활성화되기 전에(동기 구간) 포커스를 되돌릴 요소를 기억한다
    result.begin();
    setBusyAction(action);
    try {
      const res = await request();
      if (!res.ok) {
        if (!res.aborted) {
          notify(provider, res.code === 'already_running' ? 'info' : 'error', title, res.message);
        }
        return undefined;
      }
      if (res.data === null) {
        notify(provider, 'error', title, '서버 응답을 해석하지 못했습니다. 화면을 새로고침하세요.');
        return undefined;
      }
      return res.data;
    } finally {
      setBusyAction(null);
    }
  }

  /** 작업 등록 + 결과 폴링을 하나의 처리 중 상태로 묶는다 */
  async function runJob(
    action: string,
    provider: LlmProviderId | null,
    title: string,
    path: string,
    match: (jobId: number) => (s: LlmSettingsDTO) => LlmJobMatch,
    describe: (s: LlmSettingsDTO) => { tone: ResultTone; message: string },
  ) {
    if (busy) return;
    result.begin();
    setBusyAction(action);
    try {
      const res = await apiRequest<JobAcceptedResponse>(path, { method: 'POST' });
      if (!res.ok) {
        if (!res.aborted) {
          notify(provider, res.code === 'already_running' ? 'info' : 'error', title, res.message);
        }
        return;
      }
      if (!res.data) {
        notify(provider, 'error', title, '작업 번호를 받지 못했습니다. 화면을 새로고침하세요.');
        return;
      }
      const outcome = await poll({ match: match(res.data.jobId), onSnapshot: setSettings });
      switch (outcome.kind) {
        case 'aborted':
          return;
        case 'done': {
          const d = describe(outcome.settings);
          notify(provider, d.tone, title, d.message);
          return;
        }
        case 'lost':
          notify(
            provider,
            'error',
            title,
            '결과를 받지 못했습니다 (작업 실패 또는 설정 변경). 다시 시도하세요.',
          );
          return;
        case 'timeout':
          notify(
            provider,
            'info',
            title,
            '아직 결과가 없습니다. 워커가 실행 중인지 확인하세요. 결과는 이 화면에 표시됩니다.',
          );
          return;
        case 'error':
          notify(provider, 'error', title, outcome.message);
          return;
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function applyProvider() {
    if (selected === null) return;
    const body: LlmSettingsUpdateRequest = { activeProvider: selected };
    const data = await mutate<LlmSettingsDTO>('apply-provider', null, 'LLM 제공자 적용', () =>
      apiRequest<LlmSettingsDTO>(SETTINGS_PATH, { method: 'PUT', body }),
    );
    if (!data) return;
    setSettings(data);
    notify(
      null,
      'success',
      'LLM 제공자 적용',
      data.activeProvider === 'none'
        ? 'LLM 을 사용하지 않도록 적용했습니다 (사용 안 함).'
        : `사용할 제공자를 적용했습니다: ${LLM_PROVIDER_LABELS[data.activeProvider]}`,
    );
  }

  async function saveModel(provider: LlmProviderId) {
    const model = modelDrafts[provider].trim();
    const body: LlmProviderModelRequest = { model: model === '' ? null : model };
    const title = `${LLM_PROVIDER_SHORT_NAMES[provider]} 모델 저장`;
    const data = await mutate<LlmSettingsDTO>(`model-${provider}`, provider, title, () =>
      apiRequest<LlmSettingsDTO>(providerPath(provider), { method: 'PUT', body }),
    );
    if (!data) return;
    setSettings(data);
    setModelDrafts((d) => ({ ...d, [provider]: data.providers[provider].model ?? '' }));
    const saved = data.providers[provider].model;
    notify(
      provider,
      'success',
      title,
      saved
        ? `모델을 저장했습니다: ${saved}`
        : '저장된 모델을 비웠습니다. 이제 .env 설정(또는 기본값)을 사용합니다.',
    );
  }

  async function saveKey(provider: ApiKeyProviderId) {
    const apiKey = keyDrafts[provider].trim();
    if (apiKey === '') return;
    const body: LlmApiKeyRequest = { apiKey };
    const title = `${LLM_PROVIDER_SHORT_NAMES[provider]} API 키 저장`;
    const data = await mutate<LlmSettingsDTO>(`key-${provider}`, provider, title, () =>
      apiRequest<LlmSettingsDTO>(`${providerPath(provider)}/api-key`, { method: 'PUT', body }),
    );
    if (!data) return;
    // 저장에 성공하면 원문을 즉시 지운다 (화면에는 끝 4자리만 남긴다)
    setKeyDrafts((d) => ({ ...d, [provider]: '' }));
    setSettings(data);
    const last4 = data.providers[provider].apiKey?.last4;
    notify(
      provider,
      'success',
      title,
      `API 키를 저장했습니다${last4 ? ` (…${last4})` : ''}. 연결 테스트로 동작을 확인하세요.`,
    );
  }

  async function deleteKey(provider: ApiKeyProviderId) {
    const title = `${LLM_PROVIDER_SHORT_NAMES[provider]} API 키 삭제`;
    const data = await mutate<LlmSettingsDTO>(`key-delete-${provider}`, provider, title, () =>
      apiRequest<LlmSettingsDTO>(`${providerPath(provider)}/api-key`, { method: 'DELETE' }),
    );
    if (!data) return;
    setSettings(data);
    notify(
      provider,
      'success',
      title,
      '저장된 API 키를 삭제했습니다. .env 에 키가 있으면 그 값을 사용합니다.',
    );
  }

  async function testConnection(provider: LlmProviderId) {
    await runJob(
      `test-${provider}`,
      provider,
      `${LLM_PROVIDER_SHORT_NAMES[provider]} 연결 테스트`,
      `${providerPath(provider)}/test`,
      (jobId) => (s) => {
        const p = s.providers[provider];
        if (p.lastTest?.jobId === jobId) return 'done';
        if (p.testJob?.jobId === jobId) return 'pending';
        return 'lost';
      },
      (s) => {
        const t = s.providers[provider].lastTest;
        if (!t) return { tone: 'error', message: '테스트 결과를 읽지 못했습니다.' };
        if (t.ok) {
          const parts = [
            t.model ? `모델 ${t.model}` : null,
            t.latencyMs !== null ? `응답 ${formatLatency(t.latencyMs)}` : null,
            keySourceLabel(t.keySource),
          ].filter(Boolean);
          return {
            tone: 'success',
            message: `연결에 성공했습니다.${parts.length > 0 ? ` ${parts.join(' · ')}` : ''}`,
          };
        }
        return {
          tone: 'error',
          message: `연결에 실패했습니다: ${t.errorLabel ?? '알 수 없는 오류'}${t.httpStatus !== null ? ` (HTTP ${t.httpStatus})` : ''}`,
        };
      },
    );
  }

  async function refreshModels() {
    await runJob(
      'refresh-models',
      'ollama',
      'Ollama 모델 목록 새로고침',
      '/api/admin/llm/models/refresh',
      (jobId) => (s) => {
        if (s.ollamaModels.jobId === jobId) return 'done';
        if (s.ollamaModels.refreshJob?.jobId === jobId) return 'pending';
        return 'lost';
      },
      (s) => {
        const m = s.ollamaModels;
        if (m.status === 'failed') {
          return {
            tone: 'error',
            message: `모델 목록을 가져오지 못했습니다: ${m.errorLabel ?? '알 수 없는 오류'}. 이전 목록을 유지합니다.`,
          };
        }
        return {
          tone: 'success',
          message: `텍스트 생성 모델 ${m.models.length}개를 찾았습니다${m.excluded.length > 0 ? ` (제외 ${m.excluded.length}개)` : ''}.`,
        };
      },
    );
  }

  const applyDisabled =
    selected === null ||
    (selected === settings.activeProvider && settings.activeProviderSource === 'db');

  return (
    <section
      aria-labelledby={SECTION_HEADING_ID}
      className="space-y-5 rounded-lg border border-slate-200 bg-white p-4 sm:p-5"
    >
      <ResultDialog {...result.dialogProps} />
      <div>
        <h2 id={SECTION_HEADING_ID} tabIndex={-1} className="text-lg font-semibold">
          LLM 설정
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          공시 요약에 사용할 LLM 제공자와 모델, API 키를 설정합니다. 화면에서 저장한 설정이 .env
          설정보다 우선합니다.
        </p>
      </div>

      {!settings.encryptionConfigured ? (
        <Notice level="warning" title="API 키를 저장할 수 없습니다.">
          <p>
            서버에 <code className="font-mono">APP_ENCRYPTION_KEY</code> 가 설정되어 있지 않습니다.{' '}
            <code className="font-mono break-all">openssl rand -base64 32</code> 로 만든 값을 서버
            .env 의 <code className="font-mono">APP_ENCRYPTION_KEY</code> 에 넣고 웹과 워커를 다시
            시작하세요.
          </p>
        </Notice>
      ) : null}

      {/* 사용할 제공자 */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!applyDisabled) void applyProvider();
        }}
        noValidate
        className="space-y-3"
      >
        <fieldset ref={providerFieldsetRef} className="min-w-0">
          <legend className="text-sm font-semibold text-slate-800">사용할 제공자</legend>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
            {LLM_ACTIVE_PROVIDERS.map((p) => (
              <label key={p} className="inline-flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="radio"
                  name={radioName}
                  value={p}
                  checked={selected === p}
                  disabled={busy}
                  onChange={() => setSelected(p)}
                  className="size-4 accent-brand-700"
                />
                {LLM_PROVIDER_LABELS[p]}
              </label>
            ))}
          </div>
        </fieldset>
        <p className="text-sm text-slate-700">
          현재 적용: {LLM_PROVIDER_LABELS[settings.activeProvider]} ·{' '}
          {sourceText(settings.activeProviderSource)}
        </p>
        {settings.activeProvider === 'mock' ? (
          <p className="text-xs text-slate-600">
            .env 의 LLM_PROVIDER=mock(테스트 전용)이 적용 중입니다. 화면에서는 mock 을 선택할 수
            없습니다.
          </p>
        ) : null}
        <Button
          type="submit"
          size="sm"
          busy={busyAction === 'apply-provider'}
          disabled={busy || applyDisabled}
        >
          제공자 적용
        </Button>
      </form>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {LLM_PROVIDER_IDS.map((provider) => (
          <LlmProviderCard
            key={provider}
            provider={provider}
            settings={settings}
            isActive={settings.activeProvider === provider}
            modelDraft={modelDrafts[provider]}
            onModelDraftChange={(value) => setModelDrafts((d) => ({ ...d, [provider]: value }))}
            keyDraft={provider === 'ollama' ? '' : keyDrafts[provider]}
            onKeyDraftChange={(value) => {
              if (provider !== 'ollama') setKeyDrafts((d) => ({ ...d, [provider]: value }));
            }}
            busy={busy}
            busyAction={busyAction}
            onSaveModel={() => void saveModel(provider)}
            onSaveKey={() => {
              if (provider !== 'ollama') void saveKey(provider);
            }}
            onDeleteKey={() => {
              if (provider !== 'ollama') void deleteKey(provider);
            }}
            onTest={() => void testConnection(provider)}
            onRefreshModels={() => void refreshModels()}
          />
        ))}
      </div>
    </section>
  );
}
