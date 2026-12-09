'use client';

// 관리자용 워크스페이스 편집기 (설정 화면).
// - 관심 회사 추가/제외, 회사별 대량보유 알림 켜기/끄기, 데모 워크스페이스 구성,
//   회사 마스터 동기화·시장 구분 갱신 등록.
// - 규칙 위반(중복, 11곳 초과, 등록되지 않은 회사 등)은 서버가 판단하며, 서버 오류 메시지를 그대로 표시한다 (AC3).
// - 동작 결과(성공·실패)는 결과 대화상자(ResultDialog)로 알리고, 닫으면 동작을 시작한 버튼으로 포커스를 되돌린다.
// - 변경이 성공하면 router.refresh() 로 서버 데이터(워크스페이스·배너)를 다시 불러온다.
// - 처리 중에는 모든 변경 버튼을 비활성화해 중복 제출을 막는다.
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import {
  type CompanySearchItem,
  type CorpCodeRequest,
  type JobAcceptedResponse,
  type LargeHoldingAlertRequest,
  type MarketSyncDTO,
  type Member,
  type SeedDemoResponse,
  type WorkspaceDTO,
} from '@/server/contracts';
import { apiRequest, type ApiResult } from './api-client';
import { CompanyCodes, MarketBadge } from './CompanyMeta';
import { CompanySearch } from './CompanySearch';
import { MembershipHistory } from './MembershipHistory';
import { MarketSyncInfo } from './MarketSyncInfo';
import { MasterInfo } from './MasterInfo';
import { WorkspaceSections } from './WorkspaceSections';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { firstFocusableIn, ResultDialog, useResultDialog } from './ui/ResultDialog';

type ActionArea = 'select' | 'companies' | 'tools';

/** 동작을 시작한 버튼이 사라졌을 때 포커스를 옮길 영역 */
const AREA_SECTION_IDS: Record<ActionArea, string> = {
  select: 'select-heading',
  companies: 'companies-heading',
  tools: 'tools-heading',
};

/**
 * 대량보유 알림 토글이 눌린 상태(aria-pressed=true)의 모양: 채워진 브랜드 배경 + 흰 글자.
 * secondary 변형의 hover/disabled 배경보다 우선하도록 aria-pressed 변형으로 덮어쓴다.
 */
const TOGGLE_PRESSED_CLASS =
  'aria-pressed:border-brand-700 aria-pressed:bg-brand-700 aria-pressed:text-white aria-pressed:hover:bg-brand-800 aria-pressed:disabled:hover:bg-brand-700';

/** 관심 회사 제외 2단계 버튼의 요소 id (corpCode 는 숫자 8자리라 id 로 안전하다) */
function removeButtonId(corpCode: string): string {
  return `company-remove-${corpCode}`;
}
function removeCancelButtonId(corpCode: string): string {
  return `company-remove-cancel-${corpCode}`;
}

function areaFallback(area: ActionArea): () => HTMLElement | null {
  return () => {
    const heading = document.getElementById(AREA_SECTION_IDS[area]);
    // 영역 안의 첫 조작 요소, 없으면 영역 제목(tabIndex=-1)
    return firstFocusableIn(heading?.closest('section') ?? null) ?? heading;
  };
}

export interface WorkspaceEditorProps {
  workspace: WorkspaceDTO;
  masterRowCount: number;
  masterLastSyncAt: string | null;
  marketLastSyncAt: string | null;
  marketUnknownListedCount: number;
  marketSync: MarketSyncDTO | null;
}

const UNRESOLVED_REASON_LABELS: Record<SeedDemoResponse['unresolved'][number]['reason'], string> = {
  not_found: '회사 마스터에서 찾을 수 없음',
  ambiguous: '같은 이름의 후보가 여러 개',
};

export function WorkspaceEditor({
  workspace,
  masterRowCount,
  masterLastSyncAt,
  marketLastSyncAt,
  marketUnknownListedCount,
  marketSync,
}: WorkspaceEditorProps) {
  const router = useRouter();
  const [isRefreshing, startTransition] = useTransition();
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [selected, setSelected] = useState<CompanySearchItem | null>(null);
  const [searchKey, setSearchKey] = useState(0);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  // 제외 2단계 전환으로 버튼이 바뀐 뒤 포커스를 옮길 요소 id (렌더 후 처리)
  const pendingFocusId = useRef<string | null>(null);
  useEffect(() => {
    const id = pendingFocusId.current;
    if (id === null) return;
    pendingFocusId.current = null;
    document.getElementById(id)?.focus();
  });

  /** 제외 확인 단계 열기/닫기: 사라지는 버튼 대신 대응하는 버튼으로 포커스를 옮긴다 */
  function openRemoveConfirm(corpCode: string) {
    // 실수로 제외되지 않도록 안전한 "취소" 버튼에 포커스를 둔다
    pendingFocusId.current = removeCancelButtonId(corpCode);
    setConfirmRemove(corpCode);
  }
  function cancelRemoveConfirm(corpCode: string) {
    pendingFocusId.current = removeButtonId(corpCode);
    setConfirmRemove(null);
  }
  const [seedResult, setSeedResult] = useState<SeedDemoResponse | null>(null);
  const busy = busyAction !== null || isRefreshing;
  const result = useResultDialog({ blocked: busy });

  function notify(area: ActionArea, tone: 'success' | 'error', title: string, message: string) {
    result.show({ tone, title, message }, { fallback: areaFallback(area) });
  }

  function refresh() {
    startTransition(() => router.refresh());
  }

  /** 변경 요청 공통 처리: 중복 실행 방지, 실패 시 오류 대화상자 표시 */
  async function mutate<T>(
    action: string,
    area: ActionArea,
    title: string,
    request: () => Promise<ApiResult<T>>,
  ): Promise<T | null | undefined> {
    if (busy) return undefined;
    // 버튼이 비활성화되기 전에(동기 구간) 포커스를 되돌릴 요소를 기억한다
    result.begin();
    setBusyAction(action);
    try {
      const res = await request();
      if (!res.ok) {
        notify(area, 'error', title, res.message);
        return undefined;
      }
      return res.data;
    } finally {
      setBusyAction(null);
    }
  }

  /** 관심 회사 관리 API 경로 (회사별) */
  function companyPath(corpCode: string): string {
    return `/api/admin/workspace/companies/${encodeURIComponent(corpCode)}`;
  }

  async function addCompany(item: CompanySearchItem) {
    const body: CorpCodeRequest = { corpCode: item.corpCode };
    const data = await mutate<WorkspaceDTO>('add-company', 'select', '관심 회사 추가', () =>
      apiRequest<WorkspaceDTO>('/api/admin/workspace/companies', { method: 'POST', body }),
    );
    if (data === undefined) return;
    setSelected(null);
    setSearchKey((k) => k + 1);
    notify(
      'select',
      'success',
      '관심 회사 추가',
      `관심 회사로 추가했습니다: ${item.corpName} (과거 공시 수집 작업이 등록되었습니다)`,
    );
    refresh();
  }

  async function removeCompany(member: Member) {
    const data = await mutate<WorkspaceDTO>(
      `remove-${member.corpCode}`,
      'companies',
      '관심 회사 제외',
      () => apiRequest<WorkspaceDTO>(companyPath(member.corpCode), { method: 'DELETE' }),
    );
    setConfirmRemove(null);
    if (data === undefined) return;
    notify(
      'companies',
      'success',
      '관심 회사 제외',
      `관심 회사에서 제외했습니다: ${member.corpName} (구성 변경 이력에 남습니다)`,
    );
    refresh();
  }

  async function setLargeHoldingAlert(member: Member, enabled: boolean) {
    const body: LargeHoldingAlertRequest = { largeHoldingAlert: enabled };
    const title = '대량보유 알림 설정';
    const data = await mutate<WorkspaceDTO>(`alert-${member.corpCode}`, 'companies', title, () =>
      apiRequest<WorkspaceDTO>(companyPath(member.corpCode), { method: 'PATCH', body }),
    );
    if (data === undefined) return;
    notify(
      'companies',
      'success',
      title,
      enabled
        ? `${member.corpName}의 대량보유(5%) 보고 알림을 켰습니다. 이후 수집되는 공시부터 적용됩니다.`
        : `${member.corpName}의 대량보유(5%) 보고 알림을 껐습니다. 이미 만들어진 알림은 그대로 남습니다.`,
    );
    refresh();
  }

  async function seedDemo() {
    setSeedResult(null);
    const data = await mutate<SeedDemoResponse>('seed-demo', 'tools', '데모 워크스페이스', () =>
      apiRequest<SeedDemoResponse>('/api/admin/workspace/seed-demo', { method: 'POST' }),
    );
    if (data === undefined || data === null) return;
    setSeedResult(data);
    notify(
      'tools',
      'success',
      '데모 워크스페이스',
      `데모 워크스페이스를 구성했습니다: ${data.resolved.length}곳 등록, ${data.unresolved.length}곳 미확인`,
    );
    refresh();
  }

  async function syncMaster() {
    const data = await mutate<JobAcceptedResponse>(
      'master-sync',
      'tools',
      '회사 마스터 동기화',
      () => apiRequest<JobAcceptedResponse>('/api/admin/master/sync', { method: 'POST' }),
    );
    if (data === undefined) return;
    notify(
      'tools',
      'success',
      '회사 마스터 동기화',
      `회사 마스터 동기화 작업을 등록했습니다${data ? ` (작업 번호 ${data.jobId})` : ''}. 워커가 실행 중이어야 처리되며, 완료까지 몇 분 걸릴 수 있습니다.`,
    );
    refresh();
  }

  async function syncMarket() {
    const data = await mutate<JobAcceptedResponse>('market-sync', 'tools', '시장 구분 갱신', () =>
      apiRequest<JobAcceptedResponse>('/api/admin/master/market-sync', { method: 'POST' }),
    );
    if (data === undefined) return;
    notify(
      'tools',
      'success',
      '시장 구분 갱신',
      `시장 구분 갱신 작업을 등록했습니다${data ? ` (작업 번호 ${data.jobId})` : ''}. 워커가 실행 중이어야 처리되며, OpenDART 호출 한도 안에서 나누어 진행됩니다.`,
    );
    refresh();
  }

  const isFull = workspace.companies.length >= workspace.companyLimit;

  return (
    <div className="space-y-6">
      <ResultDialog {...result.dialogProps} />
      {/* 회사 검색 및 관심 회사 추가 */}
      <section
        aria-labelledby="select-heading"
        className="rounded-lg border border-slate-200 bg-white p-4 sm:p-5"
      >
        <h2 id="select-heading" tabIndex={-1} className="text-lg font-semibold">
          회사 검색
        </h2>
        <p className="mt-1 mb-4 text-sm text-slate-600">
          회사를 검색해 선택한 뒤 관심 회사로 추가하세요(최대 {workspace.companyLimit}곳). 상장사가
          먼저 표시됩니다.
        </p>
        <CompanySearch
          key={searchKey}
          label="회사명 또는 종목코드"
          description="회사명 일부 또는 종목코드 6자리(영문·숫자)로 검색합니다."
          onSelect={(item) => {
            setSelected(item);
          }}
        />

        {selected ? (
          <div
            className="mt-4 rounded-md border border-brand-100 bg-brand-50/60 p-3"
            aria-labelledby="selected-heading"
            role="group"
          >
            <h3 id="selected-heading" className="text-sm font-semibold text-slate-700">
              선택한 회사
            </h3>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-slate-900">{selected.corpName}</span>
              <MarketBadge corpCls={selected.corpCls} />
              {selected.isWatched ? <Badge tone="brand">관심 회사</Badge> : null}
            </div>
            <CompanyCodes stockCode={selected.stockCode} corpCode={selected.corpCode} />
            {isFull && !selected.isWatched ? (
              <p className="mt-2 text-xs text-slate-700">
                관심 회사가 최대 {workspace.companyLimit}곳까지 등록되어 있습니다. 추가하려면 먼저
                한 곳을 제외하세요.
              </p>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                size="sm"
                busy={busyAction === 'add-company'}
                disabled={busy}
                onClick={() => void addCompany(selected)}
              >
                관심 회사로 추가
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setSelected(null);
                  setSearchKey((k) => k + 1);
                }}
              >
                선택 취소
              </Button>
            </div>
          </div>
        ) : null}
      </section>

      <WorkspaceSections
        workspace={workspace}
        companyActions={(m) => (
          <>
            <Button
              size="sm"
              variant="secondary"
              busy={busyAction === `alert-${m.corpCode}`}
              disabled={busy}
              aria-pressed={m.largeHoldingAlert}
              className={TOGGLE_PRESSED_CLASS}
              onClick={() => void setLargeHoldingAlert(m, !m.largeHoldingAlert)}
            >
              {/* 토글 버튼 패턴: 접근 가능한 이름은 고정하고 상태는 aria-pressed 로 전달한다.
                  이름은 aria-label 대신 내용으로 만든다: 화면에 보이지 않는 회사명 + 보이는 "대량보유 알림"
                  (WCAG 2.5.3 Label in Name: 보이는 글자가 이름에 그대로 포함되어야 한다).
                  눈에 보이는 상태 글자는 색에만 의존하지 않기 위한 것이며 이름에 섞이지 않도록 숨긴다 */}
              <span className="sr-only">{`${m.corpName} `}</span>
              대량보유 알림
              <span
                aria-hidden="true"
                className="rounded border border-current px-1 text-xs font-semibold"
              >
                {m.largeHoldingAlert ? '켜짐' : '꺼짐'}
              </span>
            </Button>
            {confirmRemove === m.corpCode ? (
              <>
                <Button
                  size="sm"
                  variant="danger"
                  busy={busyAction === `remove-${m.corpCode}`}
                  disabled={busy}
                  onClick={() => void removeCompany(m)}
                  aria-label={`${m.corpName} 관심 회사에서 제외 확인`}
                >
                  제외 확인
                </Button>
                <Button
                  id={removeCancelButtonId(m.corpCode)}
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => cancelRemoveConfirm(m.corpCode)}
                  aria-label={`${m.corpName} 관심 회사에서 제외 취소`}
                >
                  취소
                </Button>
              </>
            ) : (
              <Button
                id={removeButtonId(m.corpCode)}
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => openRemoveConfirm(m.corpCode)}
                aria-label={`${m.corpName} 관심 회사에서 제외`}
              >
                제외
              </Button>
            )}
          </>
        )}
      />

      <MembershipHistory history={workspace.history} />

      {/* 데이터 관리 */}
      <section
        aria-labelledby="tools-heading"
        className="rounded-lg border border-slate-200 bg-white p-4 sm:p-5"
      >
        <h2 id="tools-heading" tabIndex={-1} className="text-lg font-semibold">
          데이터 관리
        </h2>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">회사 마스터 동기화</h3>
            <MasterInfo rowCount={masterRowCount} lastSyncAt={masterLastSyncAt} />
            <p className="text-xs text-slate-600">
              OpenDART 고유번호 목록(약 12만 개 회사)을 내려받아 갱신합니다. 작업은 워커가 처리하며,
              내용이 같으면 변경 없이 끝납니다.
            </p>
            <Button
              variant="secondary"
              busy={busyAction === 'master-sync'}
              disabled={busy}
              onClick={() => void syncMaster()}
            >
              마스터 동기화 실행
            </Button>
          </div>
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">시장 구분 갱신</h3>
            <MarketSyncInfo
              lastSyncAt={marketLastSyncAt}
              unknownListedCount={marketUnknownListedCount}
              lastRun={marketSync}
            />
            <p className="text-xs text-slate-600">
              상장사의 시장 구분(유가증권·코스닥·코넥스)을 OpenDART 공시 목록에서 일괄로 채웁니다.
              작업은 워커가 처리하며, 호출 한도에 도달하면 멈췄다가 다음 실행에서 이어집니다.
            </p>
            <Button
              variant="secondary"
              busy={busyAction === 'market-sync'}
              disabled={busy}
              onClick={() => void syncMarket()}
            >
              시장 구분 갱신
            </Button>
          </div>
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">데모 워크스페이스</h3>
            <p className="text-xs text-slate-600">
              엘앤에프, 에코프로비엠, 포스코퓨처엠, 코스모신소재, 에코프로, LG화학을 관심 회사로
              등록합니다. 비어 있는 워크스페이스에서만 실행할 수 있습니다.
            </p>
            <Button
              variant="secondary"
              busy={busyAction === 'seed-demo'}
              disabled={busy}
              onClick={() => void seedDemo()}
            >
              데모 구성 적용
            </Button>
          </div>
        </div>
        {seedResult ? <SeedResult result={seedResult} /> : null}
      </section>
    </div>
  );
}

function SeedResult({ result }: { result: SeedDemoResponse }) {
  return (
    <div className="mt-4 grid gap-4 md:grid-cols-2">
      <div>
        <h3 className="text-sm font-semibold">등록된 회사 ({result.resolved.length})</h3>
        {result.resolved.length === 0 ? (
          <p className="mt-1 text-sm text-slate-600">없음</p>
        ) : (
          <ul className="mt-1 space-y-1 text-sm">
            {result.resolved.map((r) => (
              <li key={r.corpCode} className="flex flex-wrap items-center gap-1.5">
                <span>{r.name}</span>
                <span className="text-xs text-slate-600 tabular-nums">고유번호 {r.corpCode}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h3 className="text-sm font-semibold">확인 필요 ({result.unresolved.length})</h3>
        {result.unresolved.length === 0 ? (
          <p className="mt-1 text-sm text-slate-600">없음</p>
        ) : (
          <ul className="mt-1 space-y-2 text-sm">
            {result.unresolved.map((u) => (
              <li key={u.name}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span>{u.name}</span>
                  <Badge tone="warning">{UNRESOLVED_REASON_LABELS[u.reason]}</Badge>
                </div>
                {u.candidates.length > 0 ? (
                  <ul className="mt-1 ml-4 list-disc text-xs text-slate-700">
                    {u.candidates.map((c) => (
                      <li key={c.corpCode}>
                        {c.corpName} · 종목코드 {c.stockCode ?? '비상장'} · 고유번호 {c.corpCode}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {result.unresolved.length > 0 ? (
          <p className="mt-2 text-xs text-slate-600">
            확인이 필요한 회사는 위 검색에서 직접 찾아 추가하세요.
          </p>
        ) : null}
      </div>
    </div>
  );
}
