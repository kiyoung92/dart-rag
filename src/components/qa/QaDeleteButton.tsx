'use client';

// 질문 이력 행의 삭제 버튼 (관리자 전용, P2-M4 PD-40).
// - 실수로 지우지 않도록 2단계로 확인한다: "삭제" → "삭제 확인"(위험) / "취소". window.confirm 은 쓰지 않는다 (ADR-029).
//   확인 단계를 열면 안전한 "취소" 버튼에, 취소하면 다시 "삭제" 버튼에 포커스를 둔다.
// - DELETE /api/admin/qa/questions/{id} → 204 이면 성공 대화상자를 보여 주고 목록을 새로고침한다.
//   409(question_pending: 그사이 생성이 시작됨)·404 등은 서버 문구를 그대로 보여 주고 함께 새로고침한다.
// - 결과 대화상자는 이력 섹션 전체에 하나만 둔다 (QaDeleteProvider, /qa 페이지가 섹션을 감싼다).
//   행이나 목록 안에 두면 새로고침으로 행(또는 마지막 행이 사라져 목록 전체)이 빈 상태 안내로 바뀔 때
//   대화상자도 함께 사라지기 때문이다. 행이 사라지면 닫은 뒤 목록 제목(fallbackFocusId, tabIndex=-1)으로 포커스를 옮긴다.
// - 요청 중에는 모든 삭제 버튼을 비활성화해 중복 요청을 막는다.
// - props 는 질문 id 와 포커스 대상 id 만 받는다.
import { useRouter } from 'next/navigation';
import {
  createContext,
  use,
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from 'react';
import { QA_DELETE_SUCCESS_MESSAGE } from '@/server/contracts';
import { apiRequest } from '@/components/api-client';
import { Button } from '@/components/ui/Button';
import { ResultDialog, useResultDialog } from '@/components/ui/ResultDialog';

const DIALOG_TITLE = '질문 삭제';

interface QaDeleteContextValue {
  /** 처리·새로고침 중이면 true (모든 삭제 버튼 비활성) */
  blocked: boolean;
  /** 삭제 중인 질문 id */
  busyId: number | null;
  remove: (questionId: number, fallbackFocusId: string) => Promise<void>;
}

const QaDeleteContext = createContext<QaDeleteContextValue | null>(null);

/** 질문 이력 섹션(제목·목록·빈 상태 안내)을 감싸 삭제 요청 상태와 결과 대화상자를 한곳에서 관리한다 */
export function QaDeleteProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [isRefreshing, startTransition] = useTransition();
  const blocked = busyId !== null || isRefreshing;
  const result = useResultDialog({ blocked });

  async function remove(questionId: number, fallbackFocusId: string) {
    if (blocked) return;
    result.begin();
    setBusyId(questionId);
    const res = await apiRequest<null>(`/api/admin/qa/questions/${questionId}`, {
      method: 'DELETE',
    });
    setBusyId(null);
    const fallback = () => document.getElementById(fallbackFocusId);
    if (!res.ok) {
      result.show({ tone: 'error', title: DIALOG_TITLE, message: res.message }, { fallback });
    } else {
      result.show(
        { tone: 'success', title: DIALOG_TITLE, message: QA_DELETE_SUCCESS_MESSAGE },
        { fallback },
      );
    }
    // 성공이면 행이 사라지고, 실패(409·404)여도 상태가 바뀌었을 수 있으므로 새로고침한다
    startTransition(() => router.refresh());
  }

  return (
    <QaDeleteContext value={{ blocked, busyId, remove }}>
      {children}
      <ResultDialog {...result.dialogProps} />
    </QaDeleteContext>
  );
}

export function QaDeleteButton({
  questionId,
  fallbackFocusId,
}: {
  questionId: number;
  /** 삭제 뒤 포커스를 옮길 목록 제목 id (tabIndex=-1) */
  fallbackFocusId: string;
}) {
  const ctx = use(QaDeleteContext);
  if (!ctx) throw new Error('QaDeleteButton 은 QaDeleteProvider 안에서만 쓸 수 있습니다.');
  const { blocked, busyId, remove } = ctx;
  const [confirming, setConfirming] = useState(false);
  const pendingFocusId = useRef<string | null>(null);

  const deleteId = `qa-delete-${questionId}`;
  const cancelId = `qa-delete-cancel-${questionId}`;

  // 확인 단계 전환 뒤 대응하는 버튼으로 포커스를 옮긴다 (사라지는 버튼 대신)
  useEffect(() => {
    const id = pendingFocusId.current;
    if (id === null) return;
    pendingFocusId.current = null;
    document.getElementById(id)?.focus();
  });

  function openConfirm() {
    pendingFocusId.current = cancelId;
    setConfirming(true);
  }

  function cancelConfirm() {
    pendingFocusId.current = deleteId;
    setConfirming(false);
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {confirming ? (
        <>
          <Button
            size="sm"
            variant="danger"
            busy={busyId === questionId}
            disabled={blocked}
            onClick={() => void remove(questionId, fallbackFocusId)}
            data-testid="qa-delete-confirm"
          >
            삭제 확인<span className="sr-only"> 질문 {questionId}</span>
          </Button>
          <Button
            id={cancelId}
            size="sm"
            variant="ghost"
            disabled={blocked}
            onClick={cancelConfirm}
            data-testid="qa-delete-cancel"
          >
            취소<span className="sr-only"> 질문 {questionId} 삭제</span>
          </Button>
        </>
      ) : (
        <Button
          id={deleteId}
          size="sm"
          variant="secondary"
          disabled={blocked}
          onClick={openConfirm}
          data-testid="qa-delete"
        >
          삭제<span className="sr-only"> 질문 {questionId}</span>
        </Button>
      )}
    </div>
  );
}
