// 설정 화면: 워크스페이스(관심 회사 0~11곳, 회사별 대량보유 알림 설정) 구성.
// 관리자는 편집할 수 있고, 방문자는 같은 내용을 읽기 전용으로 본다 (편집 컨트롤 없음, AC27).
// LLM 설정(M3): 관리자는 제공자·모델·API 키·연결 테스트를 관리하고, 방문자는 제공자와 모델만 본다.
import type { Metadata } from 'next';
import Link from 'next/link';
import { getSession } from '@/server/auth/session';
import { getLlmPublicSettings, getLlmSettings } from '@/server/queries/llm-settings';
import { getMasterMarketStatus } from '@/server/queries/status';
import { getWorkspace } from '@/server/queries/workspace';
import { MarketSyncInfo } from '@/components/MarketSyncInfo';
import { MasterInfo } from '@/components/MasterInfo';
import { LlmSettingsEditor } from '@/components/llm/LlmSettingsEditor';
import { LlmSettingsView } from '@/components/llm/LlmSettingsView';
import { MembershipHistory } from '@/components/MembershipHistory';
import { PageHeader } from '@/components/PageHeader';
import { WorkspaceEditor } from '@/components/WorkspaceEditor';
import { WorkspaceSections } from '@/components/WorkspaceSections';
import { Notice } from '@/components/ui/Notice';

export const metadata: Metadata = { title: '설정' };

export default async function SettingsPage() {
  const [{ isAdmin }, workspace, status] = await Promise.all([
    getSession(),
    getWorkspace(),
    getMasterMarketStatus(),
  ]);
  // 관리자에게만 키 상태·테스트 결과가 담긴 설정을 읽는다. 방문자는 제공자·모델만
  const [llmAdmin, llmPublic] = isAdmin
    ? [await getLlmSettings(), null]
    : [null, await getLlmPublicSettings()];

  return (
    <>
      <PageHeader
        title="설정"
        description={`모니터링할 관심 회사를 최대 ${workspace.companyLimit}곳까지 등록하고, 공시 요약에 사용할 LLM 을 설정합니다.`}
      />

      {isAdmin ? (
        <div className="space-y-6">
          <WorkspaceEditor
            workspace={workspace}
            masterRowCount={status.masterRowCount}
            masterLastSyncAt={status.masterLastSyncAt}
            marketLastSyncAt={status.marketLastSyncAt}
            marketUnknownListedCount={status.marketUnknownListedCount}
            marketSync={status.marketSync}
          />
          {llmAdmin ? <LlmSettingsEditor initialSettings={llmAdmin} /> : null}
        </div>
      ) : (
        <div className="space-y-6">
          <Notice level="info" title="읽기 전용 화면입니다.">
            <p>
              워크스페이스를 바꾸려면{' '}
              <Link href="/login" className="font-medium underline underline-offset-2">
                관리자로 로그인
              </Link>
              하세요.
            </p>
          </Notice>
          <WorkspaceSections workspace={workspace} />
          <MembershipHistory history={workspace.history} />
          <section
            aria-labelledby="master-heading"
            className="rounded-lg border border-slate-200 bg-white p-4 sm:p-5"
          >
            <h2 id="master-heading" className="mb-3 text-lg font-semibold">
              회사 마스터
            </h2>
            <MasterInfo rowCount={status.masterRowCount} lastSyncAt={status.masterLastSyncAt} />
            <h3 className="mt-4 mb-2 text-sm font-semibold">시장 구분</h3>
            <MarketSyncInfo
              lastSyncAt={status.marketLastSyncAt}
              unknownListedCount={status.marketUnknownListedCount}
              lastRun={status.marketSync}
            />
          </section>
          {llmPublic ? <LlmSettingsView settings={llmPublic} /> : null}
        </div>
      )}
    </>
  );
}
