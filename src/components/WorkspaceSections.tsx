// 우리 회사·경쟁사 목록 (읽기 전용 표시). 관리자 편집기는 actions 슬롯으로 버튼을 넣는다.
// 훅을 쓰지 않으므로 서버 컴포넌트(방문자 화면)와 클라이언트 편집기 양쪽에서 사용한다.
import type { ReactNode } from 'react';
import type { Member, WorkspaceDTO } from '@/server/contracts';
import { MemberCard } from './MemberCard';

export interface WorkspaceSectionsProps {
  workspace: WorkspaceDTO;
  /** 경쟁사 카드별 동작 (관리자 전용) */
  peerActions?: (member: Member) => ReactNode;
  /** 각 섹션 아래 추가 영역 (관리자 전용: 피드백 메시지 등) */
  ourFooter?: ReactNode;
  peersFooter?: ReactNode;
}

export function WorkspaceSections({
  workspace,
  peerActions,
  ourFooter,
  peersFooter,
}: WorkspaceSectionsProps) {
  return (
    <>
      <section
        aria-labelledby="our-heading"
        className="rounded-lg border border-slate-200 bg-white p-4 sm:p-5"
      >
        <h2 id="our-heading" className="text-lg font-semibold">
          우리 회사
        </h2>
        <div className="mt-3">
          {workspace.our ? (
            <MemberCard member={workspace.our} />
          ) : (
            <p className="text-sm text-slate-600">우리 회사가 아직 지정되지 않았습니다.</p>
          )}
        </div>
        {ourFooter}
      </section>

      <section
        aria-labelledby="peers-heading"
        className="rounded-lg border border-slate-200 bg-white p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="peers-heading" tabIndex={-1} className="text-lg font-semibold">
            경쟁사
          </h2>
          <p className="text-sm text-slate-600 tabular-nums">
            {workspace.peers.length} / {workspace.peerLimit}곳
          </p>
        </div>
        {workspace.peers.length === 0 ? (
          <p className="mt-3 text-sm text-slate-600">등록된 경쟁사가 없습니다.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {workspace.peers.map((m) => (
              <li key={m.memberId}>
                <MemberCard member={m} actions={peerActions?.(m)} />
              </li>
            ))}
          </ul>
        )}
        {peersFooter}
      </section>
    </>
  );
}
