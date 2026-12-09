'use client';

// 알림 한 건 "읽음" 버튼 (관리자 전용, M4 D3).
// - 성공하면 별도 대화상자 없이 화면 상태(안 읽음 표시 사라짐)가 결과다.
//   버튼이 사라지므로 성공 직후 focusTargetIds 중 처음으로 찾은 요소로 포커스를 옮긴 뒤 서버 데이터를 다시 불러온다.
//   (전체 보기: 같은 항목의 "상세 보기" 링크 / "안 읽음만" 보기: 항목 자체가 사라지므로 다음·이전 항목 링크 또는 목록 제목)
// - 실패(세션 만료·요청 상한 등)는 결과 대화상자로 알린다 (ADR-029).
// - 처리 중에는 버튼을 비활성화해 중복 요청을 막는다.
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { apiRequest } from './api-client';
import { notifyReadStateChanged } from './read-state-events';
import { Button } from './ui/Button';
import { ResultDialog, useResultDialog } from './ui/ResultDialog';

export function MarkReadButton({
  alertId,
  itemLabel,
  focusTargetIds,
}: {
  alertId: number;
  /** 스크린리더용 항목 설명 (예: '삼성전자 주요사항보고서') */
  itemLabel: string;
  /** 성공 후 포커스를 옮길 요소 id 후보 (우선순위 순서, 처음으로 찾은 요소에 포커스) */
  focusTargetIds: readonly string[];
}) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [isPending, startTransition] = useTransition();
  const result = useResultDialog({ blocked: submitting || isPending });

  async function handleClick() {
    if (submitting || isPending) return;
    result.begin();
    setSubmitting(true);
    const res = await apiRequest(`/api/admin/alerts/${encodeURIComponent(String(alertId))}/read`, {
      method: 'POST',
    });
    setSubmitting(false);
    if (!res.ok) {
      result.show({ tone: 'error', title: '읽음 처리', message: res.message });
      return;
    }
    focusFirstAvailable(focusTargetIds);
    notifyReadStateChanged();
    startTransition(() => router.refresh());
  }

  return (
    <>
      <Button variant="secondary" size="sm" busy={submitting || isPending} onClick={handleClick}>
        읽음<span className="sr-only"> 처리: {itemLabel}</span>
      </Button>
      <ResultDialog {...result.dialogProps} />
    </>
  );
}

/** 후보 id 중 문서에 있는 첫 요소로 포커스를 옮긴다. */
function focusFirstAvailable(ids: readonly string[]): void {
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) {
      el.focus();
      return;
    }
  }
}
