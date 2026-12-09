// 원문 뷰어 /filings/{rceptNo}/source?cite={citationId}&file={fileName} (M5, 공개 — P9, ADR-012).
// - 접수번호는 14자리 숫자만 허용한다. 형식이 틀리거나 저장되지 않은 공시면 404 화면을 보여 준다.
// - cite 는 1–18자리 숫자, file 은 허용 형식일 때만 쓰고 그 밖에는 무시한다 (오류 아님, M5-25).
// - 서버 렌더링에서 DB 만 읽는다 (외부 DART·LLM 호출 없음, M5-28). 방문자와 관리자가 같은 내용을 본다.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getSource, getSourceTitle, SOURCE_FILE_NAME_RE } from '@/server/queries/source';
import { SourceViewer } from '@/components/SourceViewer';

const RCEPT_NO_RE = /^[0-9]{14}$/;
const CITE_RE = /^\d{1,18}$/;

type Params = Promise<{ rceptNo: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** 단일 문자열 쿼리 값만 받는다 (배열·없음은 무시) */
function single(value: string | string[] | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

/** cite → 양의 안전 정수 (그 밖에는 null) */
function parseCite(value: string | null): number | null {
  if (value === null || !CITE_RE.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** file → 허용 형식 파일 이름 (그 밖에는 null) */
function parseFile(value: string | null): string | null {
  if (value === null || !SOURCE_FILE_NAME_RE.test(value) || value.includes('..')) return null;
  return value;
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { rceptNo } = await params;
  if (!RCEPT_NO_RE.test(rceptNo)) return { title: '공시를 찾을 수 없습니다' };
  // 제목만 필요하므로 보고서명 한 행만 읽는다 (문단 조회는 본문 렌더링에서 한 번만).
  // 조회 오류는 본문 렌더링에서 오류 화면으로 처리하므로 여기서는 기본 제목만 쓴다
  const title = await getSourceTitle(rceptNo).catch(() => undefined);
  if (title === undefined) return { title: '원문' };
  return { title: title ? `원문 — ${title.reportNm}` : '공시를 찾을 수 없습니다' };
}

export default async function FilingSourcePage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const { rceptNo } = await params;
  if (!RCEPT_NO_RE.test(rceptNo)) notFound();

  const sp = await searchParams;
  const source = await getSource(rceptNo, {
    cite: parseCite(single(sp.cite)),
    file: parseFile(single(sp.file)),
  });
  if (!source) notFound();

  return <SourceViewer source={source} />;
}
