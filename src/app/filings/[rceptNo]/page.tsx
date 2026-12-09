// 공시 상세 /filings/{rceptNo} (M4 D3, D5, D6).
// - 접수번호는 14자리 숫자만 허용한다. 형식이 틀리거나 저장되지 않은 공시면 404 화면을 보여 준다.
// - 관리자가 안 읽은 알림의 상세를 열면 클라이언트에서 읽음 처리 요청을 한 번 보낸다 (MarkReadOnView).
//   서버 렌더링 중에는 아무것도 쓰지 않으므로 링크 프리페치로 읽음 처리되지 않는다.
// - 방문자에게는 읽음 상태를 보여 주지 않고 읽음 처리 요청도 보내지 않는다.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getSession } from '@/server/auth/session';
import { getFilingDetail } from '@/server/queries/filing';
import { FilingDetail } from '@/components/FilingDetail';
import { MarkReadOnView } from '@/components/MarkReadOnView';

const RCEPT_NO_RE = /^[0-9]{14}$/;

type Params = Promise<{ rceptNo: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { rceptNo } = await params;
  if (!RCEPT_NO_RE.test(rceptNo)) return { title: '공시를 찾을 수 없습니다' };
  // 제목만 필요하므로 읽음 상태 없이 조회한다
  // 조회 오류는 본문 렌더링에서 오류 화면으로 처리하므로 여기서는 기본 제목만 쓴다
  const detail = await getFilingDetail(rceptNo, { includeReadState: false }).catch(() => undefined);
  if (detail === undefined) return { title: '공시 상세' };
  return { title: detail ? detail.filing.reportNm : '공시를 찾을 수 없습니다' };
}

export default async function FilingDetailPage({ params }: { params: Params }) {
  const { rceptNo } = await params;
  if (!RCEPT_NO_RE.test(rceptNo)) notFound();

  const session = await getSession();
  const isAdmin = session.isAdmin;
  const detail = await getFilingDetail(rceptNo, { includeReadState: isAdmin });
  if (!detail) notFound();

  return (
    <>
      <FilingDetail detail={detail} isAdmin={isAdmin} />
      {isAdmin && detail.alert && !detail.alert.readAt ? (
        <MarkReadOnView alertId={detail.alert.id} />
      ) : null}
    </>
  );
}
