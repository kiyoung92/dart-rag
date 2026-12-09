// 방문자용 LLM 설정 (읽기 전용, 서버 컴포넌트).
// - 적용 중인 제공자와 모델만 보여 준다. API 키 상태·테스트 결과·조작 컨트롤(선택 상자 포함)은 렌더링하지 않는다.
import { LLM_PROVIDER_LABELS, type LlmPublicSettingsDTO } from '@/server/contracts';

export function LlmSettingsView({ settings }: { settings: LlmPublicSettingsDTO }) {
  const hasModel = settings.activeProvider !== 'none' && settings.activeProvider !== 'mock';
  return (
    <section
      aria-labelledby="llm-view-heading"
      className="rounded-lg border border-slate-200 bg-white p-4 sm:p-5"
    >
      <h2 id="llm-view-heading" className="mb-3 text-lg font-semibold">
        LLM 설정
      </h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-slate-600">제공자</dt>
        <dd className="min-w-0 break-words">
          {LLM_PROVIDER_LABELS[settings.activeProvider]}
          {settings.activeProviderSource === 'env' ? ' (.env 설정)' : ''}
        </dd>
        <dt className="text-slate-600">모델</dt>
        <dd className="min-w-0 break-words">
          {hasModel ? (settings.model ?? '.env 설정 사용') : '없음'}
        </dd>
      </dl>
    </section>
  );
}
