// 질문 상세의 관리자 전용 진단 정보 (P2-M4 PD-41, ADR-047).
// - 서버 컴포넌트다. 상세 페이지가 dto.admin 이 있을 때(관리자)만 렌더링한다.
//   방문자에게는 쿼리 단계에서 admin = null 이므로 이 정보가 HTML·RSC 페이로드에 실리지 않는다.
// - 클라이언트 컴포넌트에 넘기지 않는다. 값은 텍스트 노드로만 렌더링한다.
import type { ReactNode } from 'react';
import type { QaAdminDetailsDTO } from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';

const numberFormat = new Intl.NumberFormat('ko-KR');

function num(value: number | null): string {
  return value === null ? '—' : numberFormat.format(value);
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:gap-3">
      <dt className="shrink-0 text-xs font-medium text-slate-600 sm:w-36">{label}</dt>
      <dd className="min-w-0 text-sm wrap-anywhere text-slate-900">{children}</dd>
    </div>
  );
}

export function QaAdminDetails({ admin }: { admin: QaAdminDetailsDTO }) {
  return (
    <section
      aria-labelledby="qa-admin-heading"
      className="mt-6 rounded-lg border border-slate-200 bg-white p-4"
    >
      <h2 id="qa-admin-heading" className="mb-3 text-base font-semibold">
        관리자 진단 정보
      </h2>
      <dl className="space-y-2" data-testid="qa-admin-details">
        <Row label="오류">
          {admin.errorCode ? (
            <>
              {admin.errorLabel ?? admin.errorCode}{' '}
              <code className="rounded bg-slate-100 px-1 font-mono text-xs">{admin.errorCode}</code>
            </>
          ) : (
            '없음'
          )}
        </Row>
        <Row label="입력/출력 토큰">
          <span className="tabular-nums">
            {num(admin.inputTokens)} / {num(admin.outputTokens)}
          </span>
        </Row>
        <Row label="사용한 발췌 수">
          <span className="tabular-nums">{num(admin.contextChunks)}</span>
        </Row>
        <Row label="입력 글자 수">
          <span className="tabular-nums">{num(admin.inputChars)}</span>
        </Row>
        <Row label="버린 문장/인용">
          <span className="tabular-nums">
            {numberFormat.format(admin.droppedStatements)} /{' '}
            {numberFormat.format(admin.droppedCitations)}
          </span>
        </Row>
        <Row label="작업 시작">
          {admin.startedAt ? (
            <>
              <time dateTime={toIsoAttribute(admin.startedAt)} className="tabular-nums">
                {formatKstDateTime(admin.startedAt)}
              </time>{' '}
              (KST)
            </>
          ) : (
            '아직 시작하지 않음'
          )}
        </Row>
      </dl>
    </section>
  );
}
