'use client';

// 상태 화면의 "관리 작업" 버튼 (관리자 전용, M6 D3 · M6-4).
// - "지금 폴링": POST /api/admin/poll/run-now → 202 작업 등록. 409(이미 대기·실행 중)·423(OpenDART 호출 중단)·429 는 서버 문구를 그대로 보여 준다.
// - "중단 해제": config_error 중단일 때만 보인다. POST /api/admin/system/clear-halt → 204. 409(다른 사유의 중단)는 서버 문구를 보여 준다.
// - "재무 데이터 지금 갱신": POST /api/admin/financials/refresh → 202 작업 등록 (P3-M1 D-f).
//   409(이미 대기·실행 중)·412(회사 마스터 비어 있음)·429 는 서버 문구를 그대로 보여 준다.
// - 요청 중에는 모든 버튼 비활성화해 중복 요청을 막는다. 결과는 결과 대화상자로 알린다 (ADR-029).
// - 대화상자를 닫으면 누른 버튼으로 포커스를 되돌린다. 새로고침 뒤 버튼이 사라졌으면(중단 해제 성공) 섹션 제목으로 옮긴다.
// - 서버 데이터는 스칼라 값(haltReason)만 받는다.
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  CLEAR_HALT_SUCCESS_MESSAGE,
  FIN_REFRESH_SUCCESS_MESSAGE,
  RUN_NOW_SUCCESS_MESSAGE,
  type HaltReason,
  type JobAcceptedResponse,
} from '@/server/contracts';
import { apiRequest } from './api-client';
import { Button } from './ui/Button';
import { ResultDialog, useResultDialog } from './ui/ResultDialog';

type Action = 'run-now' | 'clear-halt' | 'fin-refresh';

const ACTIONS: Record<Action, { title: string; path: string; success: string }> = {
  'run-now': {
    title: '지금 폴링',
    path: '/api/admin/poll/run-now',
    success: RUN_NOW_SUCCESS_MESSAGE,
  },
  'clear-halt': {
    title: '중단 해제',
    path: '/api/admin/system/clear-halt',
    success: CLEAR_HALT_SUCCESS_MESSAGE,
  },
  'fin-refresh': {
    title: '재무 데이터 지금 갱신',
    path: '/api/admin/financials/refresh',
    success: FIN_REFRESH_SUCCESS_MESSAGE,
  },
};

export function AdminStatusActions({
  haltReason,
  fallbackFocusId,
}: {
  /** 현재 OpenDART 호출 중단 사유 (없으면 null) */
  haltReason: HaltReason | null;
  /** 닫은 뒤 버튼을 쓸 수 없을 때 포커스를 옮길 요소 id (tabIndex=-1 인 제목) */
  fallbackFocusId: string;
}) {
  const router = useRouter();
  const [busyAction, setBusyAction] = useState<Action | null>(null);
  const [isPending, startTransition] = useTransition();
  const result = useResultDialog({ blocked: busyAction !== null || isPending });
  const busy = busyAction !== null || isPending;

  async function run(action: Action) {
    if (busy) return;
    const spec = ACTIONS[action];
    result.begin();
    setBusyAction(action);
    const res = await apiRequest<JobAcceptedResponse | null>(spec.path, { method: 'POST' });
    setBusyAction(null);
    const fallback = () => document.getElementById(fallbackFocusId);
    if (!res.ok) {
      result.show({ tone: 'error', title: spec.title, message: res.message }, { fallback });
      return;
    }
    result.show({ tone: 'success', title: spec.title, message: spec.success }, { fallback });
    startTransition(() => router.refresh());
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-slate-800">즉시 폴링</h3>
        <p className="text-xs text-slate-600">
          다음 수집 주기를 기다리지 않고 관심 회사의 새 공시를 바로 확인합니다. 워커가 실행 중이어야
          처리되며, OpenDART 호출이 중단된 동안에는 등록할 수 없습니다.
        </p>
        <Button
          variant="secondary"
          busy={busyAction === 'run-now'}
          disabled={busy}
          onClick={() => void run('run-now')}
          data-testid="admin-run-now"
        >
          지금 폴링
        </Button>
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-slate-800">재무 데이터 갱신</h3>
        <p className="text-xs text-slate-600">
          정기 일정을 기다리지 않고 상장사 재무 주요계정 적재를 바로 등록합니다. 최근 2개 사업연도를
          다시 받고 밀린 연도와 실패 배치가 남은 연도를 이어서 적재하며, 워커가 실행 중이어야
          처리됩니다. 회사 마스터가 비어 있으면 등록할 수 없습니다.
        </p>
        <Button
          variant="secondary"
          busy={busyAction === 'fin-refresh'}
          disabled={busy}
          onClick={() => void run('fin-refresh')}
          data-testid="admin-fin-refresh"
        >
          재무 데이터 지금 갱신
        </Button>
      </div>
      {haltReason === 'config_error' ? (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-slate-800">인증키 오류 중단 해제</h3>
          <p className="text-xs text-slate-600">
            .env 의 OpenDART 인증키를 고친 뒤 해제하세요. 워커가 다음 호출 때 인증키를 다시
            확인합니다. 한도 초과·점검 중단은 자동으로 풀립니다.
          </p>
          <Button
            variant="danger"
            busy={busyAction === 'clear-halt'}
            disabled={busy}
            onClick={() => void run('clear-halt')}
            data-testid="admin-clear-halt"
          >
            중단 해제
          </Button>
        </div>
      ) : null}
      <ResultDialog {...result.dialogProps} />
    </div>
  );
}
