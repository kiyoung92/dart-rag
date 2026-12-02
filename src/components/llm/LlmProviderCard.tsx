'use client';

// LLM 제공자 카드 (관리자 설정 화면): 모델 선택/입력, API 키 등록·삭제, 연결 테스트, 마지막 테스트 결과.
// - Ollama: 워커가 저장한 텍스트 생성 가능 모델 목록에서 고르는 네이티브 <select> + 모델 목록 새로고침.
// - Claude/OpenAI: 모델 텍스트 입력 + 쓰기 전용 API 키 입력 (저장된 키는 끝 4자리만 표시, 입력란은 미리 채우지 않음).
// - 상태(성공·실패·재등록 필요 등)는 색과 함께 항상 텍스트로 표시한다.
// - 서버 호출과 결과 대화상자는 상위 LlmSettingsEditor 가 처리한다. 이 컴포넌트는 표시와 입력만 맡는다.
import { useId, type FormEvent } from 'react';
import {
  LLM_PROVIDER_LABELS,
  OLLAMA_EXCLUDED_REASON_LABELS,
  type LlmProviderId,
  type LlmSettingsDTO,
  type LlmTestResultDTO,
} from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';

/** 입력란·버튼 문구에 쓰는 짧은 제공자 이름 */
export const LLM_PROVIDER_SHORT_NAMES: Record<LlmProviderId, string> = {
  ollama: 'Ollama',
  anthropic: 'Claude',
  openai: 'OpenAI',
};

export const inputClass =
  'block w-full min-w-0 min-h-11 rounded-md border border-slate-400 bg-white px-3 text-base text-slate-900 placeholder:text-slate-500 focus-visible:border-brand-700 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500';

/** 제외 모델은 짧게만 보여 준다 */
const EXCLUDED_PREVIEW_MAX = 5;

/** 카드 제목 요소 ID (동작 버튼이 사라졌을 때 포커스 대상) */
export function llmCardHeadingId(provider: LlmProviderId): string {
  return `llm-card-${provider}-heading`;
}

function KstTime({ value }: { value: string }) {
  return (
    <>
      <time dateTime={toIsoAttribute(value)}>{formatKstDateTime(value)}</time> (KST)
    </>
  );
}

/** 지연 시간(ms) → '1.2초' */
export function formatLatency(ms: number): string {
  return `${(ms / 1000).toFixed(1)}초`;
}

export function keySourceLabel(source: LlmTestResultDTO['keySource']): string | null {
  if (source === 'db') return '키 출처: 화면 등록(DB)';
  if (source === 'env') return '키 출처: .env';
  return null;
}

function LastTestResult({ result }: { result: LlmTestResultDTO }) {
  const details = result.ok
    ? [
        result.model ? `모델 ${result.model}` : null,
        result.latencyMs !== null ? formatLatency(result.latencyMs) : null,
        keySourceLabel(result.keySource),
      ]
    : [
        `${result.errorLabel ?? '알 수 없는 오류'}${result.httpStatus !== null ? ` (HTTP ${result.httpStatus})` : ''}`,
        result.model ? `모델 ${result.model}` : null,
        keySourceLabel(result.keySource),
      ];
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <Badge tone={result.ok ? 'success' : 'danger'}>{result.ok ? '성공' : '실패'}</Badge>
      <span className="min-w-0 text-xs break-words text-slate-700">
        {details.filter(Boolean).join(' · ')} · <KstTime value={result.testedAt} />
      </span>
    </p>
  );
}

export interface LlmProviderCardProps {
  provider: LlmProviderId;
  settings: LlmSettingsDTO;
  /** 현재 실제로 적용 중인 제공자인지 */
  isActive: boolean;
  modelDraft: string;
  onModelDraftChange: (value: string) => void;
  /** API 키 입력값 (Ollama 는 사용하지 않음) */
  keyDraft: string;
  onKeyDraftChange: (value: string) => void;
  /** 어떤 동작이든 처리 중이면 true (중복 제출 방지) */
  busy: boolean;
  busyAction: string | null;
  onSaveModel: () => void;
  onSaveKey: () => void;
  onDeleteKey: () => void;
  onTest: () => void;
  onRefreshModels: () => void;
}

export function LlmProviderCard({
  provider,
  settings,
  isActive,
  modelDraft,
  onModelDraftChange,
  keyDraft,
  onKeyDraftChange,
  busy,
  busyAction,
  onSaveModel,
  onSaveKey,
  onDeleteKey,
  onTest,
  onRefreshModels,
}: LlmProviderCardProps) {
  const baseId = useId();
  const modelId = `${baseId}-model`;
  const modelHintId = `${baseId}-model-hint`;
  const keyId = `${baseId}-key`;
  const keyHintId = `${baseId}-key-hint`;
  const testHintId = `${baseId}-test-hint`;
  const headingId = llmCardHeadingId(provider);

  const dto = settings.providers[provider];
  const shortName = LLM_PROVIDER_SHORT_NAMES[provider];
  const savedModel = dto.model ?? '';
  const modelDirty = modelDraft.trim() !== savedModel;
  const testBusy = busyAction === `test-${provider}`;

  function submitModel(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !modelDirty) return;
    onSaveModel();
  }

  function submitKey(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !settings.encryptionConfigured || keyDraft.trim() === '') return;
    onSaveKey();
  }

  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 space-y-4 rounded-lg border border-slate-200 bg-white p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={headingId} tabIndex={-1} className="text-base font-semibold">
          {LLM_PROVIDER_LABELS[provider]}
        </h3>
        {isActive ? <Badge tone="brand">적용 중</Badge> : null}
      </div>

      {/* 모델 */}
      <form onSubmit={submitModel} className="space-y-2" noValidate>
        <label htmlFor={modelId} className="block text-sm font-medium text-slate-800">
          {shortName} 모델
        </label>
        {provider === 'ollama' ? (
          <OllamaModelSelect
            id={modelId}
            hintId={modelHintId}
            settings={settings}
            value={modelDraft}
            disabled={busy}
            onChange={onModelDraftChange}
          />
        ) : (
          <input
            id={modelId}
            name={`${provider}-model`}
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={128}
            value={modelDraft}
            disabled={busy}
            onChange={(e) => onModelDraftChange(e.target.value)}
            placeholder={
              provider === 'anthropic'
                ? `비우면 .env 설정 사용 (기본 ${settings.anthropicDefaultModel})`
                : '비우면 .env 설정 사용 (예: gpt-5.1)'
            }
            aria-describedby={modelHintId}
            className={inputClass}
          />
        )}
        <p id={modelHintId} className="text-xs text-slate-600">
          {savedModel
            ? `저장된 모델: ${savedModel}`
            : provider === 'anthropic'
              ? `저장된 모델 없음 (.env 설정 사용, 없으면 ${settings.anthropicDefaultModel})`
              : '저장된 모델 없음 (.env 설정 사용)'}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            busy={busyAction === `model-${provider}`}
            disabled={busy || !modelDirty}
          >
            모델 저장
          </Button>
          {provider === 'ollama' ? (
            <Button
              size="sm"
              variant="secondary"
              busy={busyAction === 'refresh-models'}
              disabled={busy}
              onClick={onRefreshModels}
            >
              {busyAction === 'refresh-models' ? '새로고침 중…' : '모델 목록 새로고침'}
            </Button>
          ) : null}
        </div>
      </form>

      {provider === 'ollama' ? <OllamaModelsInfo settings={settings} /> : null}

      {/* API 키 (Claude/OpenAI) */}
      {dto.apiKey ? (
        <div className="space-y-2 border-t border-slate-200 pt-4">
          <h4 className="text-sm font-semibold">API 키</h4>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            {dto.apiKey.isSet ? (
              <>
                <Badge tone={dto.apiKey.needsReentry ? 'warning' : 'success'}>
                  {dto.apiKey.needsReentry ? '다시 등록 필요' : '등록됨'}
                </Badge>
                <span className="text-xs break-words text-slate-700">
                  {dto.apiKey.last4 ? `…${dto.apiKey.last4}` : '끝자리 정보 없음'}
                  {dto.apiKey.updatedAt ? (
                    <>
                      {' '}
                      · 갱신 <KstTime value={dto.apiKey.updatedAt} />
                    </>
                  ) : null}
                </span>
              </>
            ) : (
              <span className="text-xs text-slate-700">
                등록된 키 없음 (.env 키가 있으면 그 값을 사용)
              </span>
            )}
          </p>
          {dto.apiKey.isSet && dto.apiKey.needsReentry ? (
            <Notice level="warning">
              암호화 키가 바뀌어 저장된 키를 쓸 수 없습니다. 다시 등록하세요.
            </Notice>
          ) : null}
          <form onSubmit={submitKey} className="space-y-2" noValidate>
            <label htmlFor={keyId} className="block text-sm font-medium text-slate-800">
              새 {shortName} API 키
            </label>
            <input
              id={keyId}
              name={`${provider}-api-key`}
              type="password"
              autoComplete="new-password"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={600}
              value={keyDraft}
              disabled={busy || !settings.encryptionConfigured}
              onChange={(e) => onKeyDraftChange(e.target.value)}
              aria-describedby={keyHintId}
              className={inputClass}
            />
            <p id={keyHintId} className="text-xs text-slate-600">
              {settings.encryptionConfigured
                ? '저장한 키는 암호화되어 보관되며 다시 표시되지 않습니다 (끝 4자리만 표시).'
                : '서버에 APP_ENCRYPTION_KEY 가 없어 키를 저장할 수 없습니다 (위 안내 참고).'}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                busy={busyAction === `key-${provider}`}
                disabled={busy || !settings.encryptionConfigured || keyDraft.trim() === ''}
              >
                API 키 저장
              </Button>
              {dto.apiKey.isSet ? (
                <Button
                  size="sm"
                  variant="danger"
                  busy={busyAction === `key-delete-${provider}`}
                  disabled={busy}
                  onClick={onDeleteKey}
                >
                  API 키 삭제
                </Button>
              ) : null}
            </div>
          </form>
        </div>
      ) : null}

      {/* 연결 테스트 */}
      <div className="space-y-2 border-t border-slate-200 pt-4">
        <h4 className="text-sm font-semibold">연결 테스트</h4>
        {dto.lastTest ? (
          <LastTestResult result={dto.lastTest} />
        ) : (
          <p className="text-xs text-slate-600">아직 테스트하지 않았습니다.</p>
        )}
        {dto.testJob && !testBusy ? (
          <p className="text-xs text-slate-700">
            연결 테스트 작업 {dto.testJob.jobId}번이{' '}
            {dto.testJob.status === 'running' ? '실행 중' : '대기 중'}입니다.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button
            size="sm"
            variant="secondary"
            busy={testBusy}
            disabled={busy || modelDirty}
            onClick={onTest}
            aria-describedby={modelDirty ? testHintId : undefined}
          >
            {testBusy ? '테스트 중…' : '연결 테스트'}
          </Button>
          {modelDirty ? (
            <span id={testHintId} className="text-xs text-amber-900">
              모델 변경이 저장되지 않았습니다. 저장 후 테스트하세요.
            </span>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function OllamaModelSelect({
  id,
  hintId,
  settings,
  value,
  disabled,
  onChange,
}: {
  id: string;
  hintId: string;
  settings: LlmSettingsDTO;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const models = settings.ollamaModels.models;
  const saved = settings.providers.ollama.model;
  const names = new Set(models.map((m) => m.name));
  // 저장된 모델(또는 현재 선택값)이 목록에 없으면 별도 항목으로 보여 준다
  const missing = [saved, value].filter(
    (name, i, arr): name is string =>
      typeof name === 'string' && name !== '' && !names.has(name) && arr.indexOf(name) === i,
  );
  return (
    <select
      id={id}
      name="ollama-model"
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      aria-describedby={hintId}
      className={inputClass}
    >
      <option value="">(.env 설정 사용)</option>
      {models.map((m) => (
        <option key={m.name} value={m.name}>
          {m.parameterSize ? `${m.name} · ${m.parameterSize}` : m.name}
        </option>
      ))}
      {missing.map((name) => (
        <option key={`missing-${name}`} value={name}>
          {name} (목록에 없음)
        </option>
      ))}
    </select>
  );
}

function OllamaModelsInfo({ settings }: { settings: LlmSettingsDTO }) {
  const info = settings.ollamaModels;
  const excludedPreview = info.excluded.slice(0, EXCLUDED_PREVIEW_MAX);
  const excludedRest = info.excluded.length - excludedPreview.length;
  return (
    <div className="space-y-1 text-xs text-slate-700">
      {info.refreshedAt ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            마지막 새로고침: <KstTime value={info.refreshedAt} />
          </span>
          <Badge tone={info.status === 'failed' ? 'danger' : 'success'}>
            {info.status === 'failed' ? '실패' : '성공'}
          </Badge>
        </p>
      ) : (
        <p>아직 모델 목록을 불러오지 않았습니다.</p>
      )}
      {info.status === 'failed' ? (
        <p className="break-words">
          사유: {info.errorLabel ?? '알 수 없는 오류'}. 이전 목록을 유지합니다
          {info.lastSuccessAt ? (
            <>
              {' '}
              (마지막 성공 <KstTime value={info.lastSuccessAt} />)
            </>
          ) : null}
          .
        </p>
      ) : null}
      {info.models.length === 0 ? (
        <p>선택할 수 있는 모델이 없습니다. &lsquo;모델 목록 새로고침&rsquo;을 눌러 불러오세요.</p>
      ) : (
        <p>텍스트 생성 모델 {info.models.length}개</p>
      )}
      {info.excluded.length > 0 ? (
        <p className="break-words">
          제외된 모델 {info.excluded.length}개:{' '}
          {excludedPreview
            .map((m) => `${m.name} (${OLLAMA_EXCLUDED_REASON_LABELS[m.reason]})`)
            .join(', ')}
          {excludedRest > 0 ? ` 외 ${excludedRest}개` : ''}
        </p>
      ) : null}
      {info.refreshJob ? (
        <p>
          모델 목록 새로고침 작업 {info.refreshJob.jobId}번이{' '}
          {info.refreshJob.status === 'running' ? '실행 중' : '대기 중'}입니다.
        </p>
      ) : null}
      <p className="text-slate-600">Ollama 주소는 서버 .env 의 OLLAMA_BASE_URL 로만 설정합니다.</p>
    </div>
  );
}
