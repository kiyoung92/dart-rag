// 사업보고서 Q&A 질문 상세 /qa/{questionId} (P2-M4 PD-41, P2-15·P2-17·P2-21).
// - 질문 id 는 1~16자리 숫자이고 안전한 양의 정수여야 한다. 형식이 틀리거나 질문이 없으면 404 화면을 보여 준다.
// - 질문·답변은 누구나 읽을 수 있다. 관리자 진단 정보는 includeAdminDetails = session.isAdmin 일 때만
//   쿼리가 읽으며(방문자에게는 admin = null), 서버 컴포넌트(QaAdminDetails)로만 렌더링한다.
// - 대기 중이면 QaStatusPoller 가 5초마다 화면을 다시 읽어 완료 상태로 바꾼다. 폴러에는 불리언·문구만 넘긴다.
// - 질문 텍스트는 <title> 에 넣지 않는다 (제목은 '질문 {id}').
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getSession } from '@/server/auth/session';
import { getQaQuestion } from '@/server/queries/qa';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { QaAdminDetails } from '@/components/qa/QaAdminDetails';
import { QaAnswer } from '@/components/qa/QaAnswer';
import { QaStatusPoller } from '@/components/qa/QaStatusPoller';
import { QA_DETAIL_PENDING_TEXT, QA_STATUS_TONES, isQaPending } from '@/components/qa/qa-text';
import { Badge } from '@/components/ui/Badge';

const QUESTION_ID_RE = /^\d{1,16}$/;

type Params = Promise<{ questionId: string }>;

/** 경로 파라미터 → 질문 id. 형식이 틀리면 null */
function parseQuestionId(raw: string): number | null {
  if (!QUESTION_ID_RE.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id >= 1 ? id : null;
}

const linkClass =
  'inline-flex min-h-9 items-center rounded text-sm font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800';

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { questionId } = await params;
  const id = parseQuestionId(questionId);
  return { title: id === null ? '질문을 찾을 수 없습니다' : `질문 ${id}` };
}

export default async function QaQuestionPage({ params }: { params: Params }) {
  const { questionId } = await params;
  const id = parseQuestionId(questionId);
  if (id === null) notFound();

  const session = await getSession().catch(() => ({ isAdmin: false }));
  const dto = await getQaQuestion(id, { includeAdminDetails: session.isAdmin });
  if (!dto) notFound();

  const pending = isQaPending(dto.status);

  return (
    <>
      <p className="mb-2">
        <Link href="/qa" className={linkClass}>
          ← 질문 목록
        </Link>
      </p>
      <h1 className="mb-6 text-2xl font-bold tracking-tight wrap-anywhere text-slate-900">
        {dto.corpName || dto.corpCode} {dto.fiscalPeriod} 사업보고서 질문
      </h1>

      <section aria-labelledby="qa-question-heading" className="mb-6">
        <h2 id="qa-question-heading" className="mb-2 text-lg font-semibold">
          질문
        </h2>
        <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-4">
          <p
            data-testid="qa-question"
            className="min-w-0 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-slate-900"
          >
            {dto.question}
          </p>
          <p className="text-xs text-slate-600">
            등록{' '}
            <time dateTime={toIsoAttribute(dto.createdAt)} className="tabular-nums">
              {formatKstDateTime(dto.createdAt)}
            </time>{' '}
            (KST)
          </p>
          <p className="flex flex-wrap gap-x-4 gap-y-1">
            <Link href={`/filings/${dto.rceptNo}`} className={linkClass}>
              공시 상세
            </Link>
            <Link href={`/filings/${dto.rceptNo}/source`} className={linkClass}>
              사업보고서 원문
            </Link>
          </p>
        </div>
      </section>

      <section aria-labelledby="qa-answer-heading">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 id="qa-answer-heading" className="text-lg font-semibold">
            답변
          </h2>
          <span data-testid="qa-status" data-qa-status={dto.status}>
            <Badge tone={QA_STATUS_TONES[dto.status]}>{dto.label}</Badge>
          </span>
        </div>
        <QaStatusPoller
          pending={pending}
          pendingText={QA_DETAIL_PENDING_TEXT}
          doneText={`답변 상태: ${dto.label}`}
        />
        <QaAnswer
          answer={{
            status: dto.status,
            rceptNo: dto.rceptNo,
            statements: dto.statements,
            partial: dto.partial,
            provider: dto.provider,
            modelUsed: dto.modelUsed,
            generatedAt: dto.generatedAt,
          }}
        />
      </section>

      {dto.admin ? <QaAdminDetails admin={dto.admin} /> : null}
    </>
  );
}
