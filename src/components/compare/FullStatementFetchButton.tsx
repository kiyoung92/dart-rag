'use client';

// 회사별 "전체 재무제표 불러오기" 버튼 (관리자 전용, P3-M3 S11·P3-15).
// - 서버 컴포넌트가 관리자 세션일 때만 렌더링한다 (방문자 HTML/RSC 에는 이 컴포넌트·경로가 없다, ADR-047).
// - POST /api/admin/financials/full-statements { corpCode } → 202 작업 등록. 404(상장사 아님)·409(이미 대기·실행 중)·
//   429(요청 과다) 등은 서버 문구를 그대로 결과 대화상자로 보여 준다 (ADR-029).
// - 성공하면 router.refresh() 로 대기 상태를 다시 읽는다. 이후 FullStatementPoller 가 완료까지 새로고침한다 (ADR-072).
// - 요청 중·대기 중에는 비활성화해 중복 요청을 막는다. 대기 중에는 보이는 라벨이 "불러오는 중" 이다.
// - 대화상자를 닫으면 버튼으로 포커스를 되돌린다. 버튼이 비활성화되었으면 회사 제목(fallbackFocusId)으로 옮긴다.
// - 서버 데이터는 스칼라 값(corpCode, corpName, pending)만 받는다.
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { FIN_FULL_FETCH_SUCCESS_MESSAGE, type JobAcceptedResponse } from '@/server/contracts';
import { apiRequest } from '../api-client';
import { Button } from '../ui/Button';
import { ResultDialog, useResultDialog } from '../ui/ResultDialog';

const FETCH_PATH = '/api/admin/financials/full-statements';
const DIALOG_TITLE = '전체 재무제표 불러오기';

export function FullStatementFetchButton({
  corpCode,
  corpName,
  pending,
  fallbackFocusId,
  testId,
}: {
  corpCode: string;
  corpName: string;
  /** 이 회사의 조회 작업이 대기·실행 중인지 (서버 값) */
  pending: boolean;
  /** 닫은 뒤 버튼을 쓸 수 없을 때 포커스를 옮길 요소 id (tabIndex=-1 인 제목) */
  fallbackFocusId: string;
  testId: string;
}) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [isRefreshing, startTransition] = useTransition();
  const busy = submitting || isRefreshing;
  const result = useResultDialog({ blocked: busy });

  async function run() {
    if (busy || pending) return;
    result.begin();
    setSubmitting(true);
    const res = await apiRequest<JobAcceptedResponse>(FETCH_PATH, {
      method: 'POST',
      body: { corpCode },
    });
    setSubmitting(false);
    const fallback = () => document.getElementById(fallbackFocusId);
    if (!res.ok) {
      result.show({ tone: 'error', title: DIALOG_TITLE, message: res.message }, { fallback });
      // 409(이미 대기·실행 중)이면 대기 상태를 화면에 반영한다
      if (res.status === 409) startTransition(() => router.refresh());
      return;
    }
    result.show(
      { tone: 'success', title: DIALOG_TITLE, message: FIN_FULL_FETCH_SUCCESS_MESSAGE },
      { fallback },
    );
    startTransition(() => router.refresh());
  }

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        busy={busy}
        disabled={pending}
        onClick={() => void run()}
        data-testid={testId}
      >
        {pending ? '불러오는 중' : '전체 재무제표 불러오기'}
        <span className="sr-only">: {corpName}</span>
      </Button>
      <ResultDialog {...result.dialogProps} />
    </>
  );
}
