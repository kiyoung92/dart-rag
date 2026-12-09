// 원문 뷰어 (M5, P7·P9). 인용된 파일(또는 선택한 파일)의 문단을 보여 준다.
// - 파일이 길면 서버가 인용 문단(없으면 첫 문단) 주변의 상한 안 구간만 내려 준다 (M6, ADR-046 P7-C).
//   이때 문단 목록 위에 일부만 표시한다는 안내와 표시/전체 문단 수, DART 원문 링크를 보여 준다.
// - 머리말(회사·보고서명), "공시 상세로"·"DART 원문 보기" 링크, 파일이 둘 이상이면 파일 전환 링크를 보여 준다.
// - 원문이 수집되지 않았으면 상태 문구와 DART 원문 링크만 보여 준다.
// - 문단 구역은 화면 낭독기용 h2 제목을 갖고, 문단은 종류별(heading=h3 / para / table_row)로 텍스트 노드로만 그린다 (HTML 해석 없음, style 속성 없음 — CSP).
// - 인용 범위는 해당 문단 안의 <mark id="quote"> 하나에만 들어간다. 클라이언트에서 스크롤·포커스를 옮긴다.
// - 줄바꿈 없는 긴 표 행도 가로 스크롤을 만들지 않도록 어디서든 줄바꿈한다.
import Link from 'next/link';
import type { SourceDTO } from '@/server/contracts';
import {
  SOURCE_ATTRIBUTION,
  SOURCE_NOT_FETCHED_LABEL,
  SOURCE_STATUS_LABELS,
  SOURCE_TRUNCATED_NOTICE,
} from '@/server/contracts';
import { Notice } from './ui/Notice';
import { SourceHighlightFocus } from './SourceHighlightFocus';

const linkClass =
  'inline-flex min-h-9 items-center gap-1 rounded text-sm font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800';

const numberFormat = new Intl.NumberFormat('ko-KR');

const fileLinkBase =
  'inline-flex min-h-9 max-w-full items-center rounded-md border px-3 text-sm font-medium break-all';
const fileLinkIdle = 'border-slate-300 bg-white text-slate-800 hover:bg-slate-100';
const fileLinkCurrent = 'border-2 border-brand-700 bg-brand-50 text-brand-800';

/** 인용 하이라이트 요소 id (클라이언트 컴포넌트가 스크롤·포커스 대상으로 쓴다) */
const SOURCE_QUOTE_ID = 'quote';

type Paragraph = SourceDTO['paragraphs'][number];
type Highlight = NonNullable<SourceDTO['highlight']>;

/** 파일 전환 링크 경로 */
function fileHref(rceptNo: string, fileName: string): string {
  return `/filings/${rceptNo}/source?file=${encodeURIComponent(fileName)}`;
}

/** 문단 본문. 인용 문단이면 앞 / <mark> / 뒤로 나눈다 */
function ParagraphText({ text, highlight }: { text: string; highlight: Highlight | null }) {
  if (!highlight) return <>{text}</>;
  return (
    <>
      {text.slice(0, highlight.charStart)}
      <span className="sr-only">인용 구절: </span>
      <mark
        id={SOURCE_QUOTE_ID}
        tabIndex={-1}
        data-testid="source-highlight"
        data-citation-id={highlight.citationId}
        className="rounded-sm bg-amber-200 text-slate-950 focus:outline-3 focus:outline-offset-2 focus:outline-brand-600"
      >
        {text.slice(highlight.charStart, highlight.charEnd)}
      </mark>
      {text.slice(highlight.charEnd)}
    </>
  );
}

function SourceParagraph({
  paragraph,
  highlight,
}: {
  paragraph: Paragraph;
  highlight: Highlight | null;
}) {
  const body = <ParagraphText text={paragraph.text} highlight={highlight} />;
  if (paragraph.kind === 'heading') {
    return (
      <h3 data-para-id={paragraph.paraId} className="pt-3 text-base font-semibold wrap-anywhere">
        {body}
      </h3>
    );
  }
  if (paragraph.kind === 'table_row') {
    return (
      <p
        data-para-id={paragraph.paraId}
        className="border-b border-slate-200 bg-slate-50 px-2 py-1 text-xs wrap-anywhere"
      >
        {body}
      </p>
    );
  }
  return (
    <p data-para-id={paragraph.paraId} className="leading-relaxed wrap-anywhere">
      {body}
    </p>
  );
}

export function SourceViewer({ source }: { source: SourceDTO }) {
  const { rceptNo, files, selectedFile, paragraphs, highlight, paragraphWindow } = source;
  const isFetched = source.status === 'fetched';
  // 선택한 파일의 문단에만 하이라이트를 적용한다
  const activeHighlight = highlight && highlight.fileName === selectedFile ? highlight : null;
  // filing_document 행이 없으면 "아직 수집되지 않음", 있으면 상태 문구
  const statusText =
    source.status === null ? SOURCE_NOT_FETCHED_LABEL : SOURCE_STATUS_LABELS[source.status];

  return (
    <article aria-labelledby="source-title" data-testid="source-viewer">
      <div className="mb-6">
        <p className="text-sm font-semibold break-words text-slate-900">{source.corpName}</p>
        <h1
          id="source-title"
          className="mt-2 text-2xl font-bold tracking-tight break-words text-slate-900"
        >
          {source.reportNm}
          <span className="ml-2 text-lg font-normal text-slate-600">원문</span>
        </h1>
        <nav aria-label="원문 이동" className="mt-3 flex flex-wrap items-center gap-x-4">
          <Link href={`/filings/${rceptNo}`} className={linkClass}>
            공시 상세로
          </Link>
          <a
            href={source.dartViewerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
          >
            DART 원문 보기
            <span className="sr-only"> (새 탭에서 열림)</span>
            <span aria-hidden="true">↗</span>
          </a>
        </nav>
      </div>

      {isFetched && files.length > 1 ? (
        <nav aria-label="파일" className="mb-4" data-testid="source-file-switcher">
          <ul className="flex flex-wrap gap-2">
            {files.map((file) => {
              const current = file.fileName === selectedFile;
              return (
                <li key={file.fileName} className="max-w-full">
                  <Link
                    href={fileHref(rceptNo, file.fileName)}
                    aria-current={current ? 'page' : undefined}
                    className={`${fileLinkBase} ${current ? fileLinkCurrent : fileLinkIdle}`}
                  >
                    {file.fileName}
                    <span className="ml-1 text-xs font-normal text-slate-600 tabular-nums">
                      (문단 {file.paragraphCount})
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}

      {isFetched && paragraphWindow.truncated ? (
        <Notice level="info" className="mb-4">
          <div data-testid="source-truncated-notice">
            <p>{SOURCE_TRUNCATED_NOTICE}</p>
            <p className="text-xs tabular-nums">
              전체 {numberFormat.format(paragraphWindow.total)}개 문단 중{' '}
              {numberFormat.format(paragraphWindow.shown)}개 문단을 표시합니다.
            </p>
            <p>
              <a
                href={source.dartViewerUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={linkClass}
              >
                DART 원문에서 전체 보기
                <span className="sr-only"> (새 탭에서 열림)</span>
                <span aria-hidden="true">↗</span>
              </a>
            </p>
          </div>
        </Notice>
      ) : null}

      {isFetched ? (
        <section
          aria-labelledby="source-paragraphs-title"
          className="min-w-0 space-y-2 rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-900"
          data-testid="source-paragraphs"
        >
          {/* 제목 단계(h1 → h2 → h3)를 지키기 위한 구역 제목. 문서 안 제목 문단은 h3 로 그린다 */}
          <h2 id="source-paragraphs-title" className="sr-only">
            {selectedFile ? `원문 파일 ${selectedFile}` : '원문'}
          </h2>
          {paragraphs.length > 0 ? (
            paragraphs.map((paragraph) => (
              <SourceParagraph
                key={paragraph.paraId}
                paragraph={paragraph}
                highlight={
                  activeHighlight && activeHighlight.paraId === paragraph.paraId
                    ? activeHighlight
                    : null
                }
              />
            ))
          ) : (
            <p className="text-slate-700">표시할 문단이 없습니다.</p>
          )}
        </section>
      ) : (
        <div
          className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-900"
          data-testid="source-status"
          data-source-status={source.status ?? 'none'}
        >
          <p>{statusText}</p>
          <p className="mt-2">
            <a
              href={source.dartViewerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={linkClass}
            >
              DART에서 원문 확인하기
              <span className="sr-only"> (새 탭에서 열림)</span>
              <span aria-hidden="true">↗</span>
            </a>
          </p>
        </div>
      )}

      {activeHighlight ? (
        <SourceHighlightFocus
          targetId={SOURCE_QUOTE_ID}
          highlightKey={`${activeHighlight.citationId}`}
        />
      ) : null}

      <p className="mt-8 border-t border-slate-200 pt-3 text-xs text-slate-600">
        {SOURCE_ATTRIBUTION}
      </p>
    </article>
  );
}
