// 상태 화면의 "문서·요약·사업보고서" 섹션 (M6, M6-5 · Q6, P2-M1).
// - 원문 수집 상태별·요약 상태별 건수를 고정 순서(DOCUMENT_STATUS_KEYS / SUMMARY_STATUS_KEYS)로 모두 보여 준다. 0건도 "0건"으로 표시한다.
// - 상태 이름은 색이 아닌 텍스트 라벨로 구분한다 (dl/dt/dd).
// - 공개 집계만 다룬다 (공시별 진단 정보 없음).
// - 사업보고서 색인은 현재 버전(is_current) 상태별 건수와, 정정 등으로 대체된 이전 버전 수만 보여 준다
//   (회사명·접수번호·오류 코드 없음, 방문자와 관리자가 같은 내용을 본다).
// - 질의 가능 청크 수(현재 ready 보고서의 청크 합계)와, 색인 중인 보고서가 있을 때만 임베딩 진행(E / T 청크)을
//   보여 준다 (P2-M2, P2-24). 둘 다 건수만 담은 공개 집계다.
import {
  DOCUMENT_PIPELINE_STATUS_LABELS,
  DOCUMENT_STATUS_KEYS,
  REPORT_INDEX_STATUS_KEYS,
  REPORT_INDEX_STATUS_LABELS,
  SUMMARY_PIPELINE_STATUS_LABELS,
  SUMMARY_STATUS_KEYS,
  type PipelineStatusDTO,
} from '@/server/contracts';

const numberFormat = new Intl.NumberFormat('ko-KR');

function CountGrid<K extends string>({
  heading,
  keys,
  labels,
  counts,
  testIdPrefix,
}: {
  heading: string;
  keys: readonly K[];
  labels: Record<K, string>;
  counts: Record<K, number>;
  testIdPrefix: string;
}) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold text-slate-800">{heading}</h3>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {keys.map((key) => (
          <div
            key={key}
            className="min-w-0 rounded-md border border-slate-200 px-3 py-2"
            data-testid={`${testIdPrefix}-${key}`}
          >
            <dt className="text-xs font-medium break-words text-slate-600">{labels[key]}</dt>
            <dd className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
              {numberFormat.format(counts[key] ?? 0)}건
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function PipelineStatus({ pipeline }: { pipeline: PipelineStatusDTO }) {
  return (
    <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
      <CountGrid
        heading="원문 수집"
        keys={DOCUMENT_STATUS_KEYS}
        labels={DOCUMENT_PIPELINE_STATUS_LABELS}
        counts={pipeline.documents}
        testIdPrefix="pipeline-document"
      />
      <CountGrid
        heading="요약"
        keys={SUMMARY_STATUS_KEYS}
        labels={SUMMARY_PIPELINE_STATUS_LABELS}
        counts={pipeline.summaries}
        testIdPrefix="pipeline-summary"
      />
      <div>
        <CountGrid
          heading="사업보고서 색인"
          keys={REPORT_INDEX_STATUS_KEYS}
          labels={REPORT_INDEX_STATUS_LABELS}
          counts={pipeline.reports}
          testIdPrefix="pipeline-report"
        />
        <p className="mt-2 text-xs text-slate-600" data-testid="pipeline-report-superseded">
          대체된 이전 버전 {numberFormat.format(pipeline.reportsSuperseded)}건
        </p>
        <p className="mt-1 text-xs text-slate-600" data-testid="pipeline-report-chunks">
          질의 가능 청크 {numberFormat.format(pipeline.reportChunks)}개
        </p>
        {pipeline.reportIndexProgress.total > 0 ? (
          <p className="mt-1 text-xs text-slate-600" data-testid="pipeline-report-progress">
            색인 진행 {numberFormat.format(pipeline.reportIndexProgress.embedded)} /{' '}
            {numberFormat.format(pipeline.reportIndexProgress.total)} 청크
          </p>
        ) : null}
      </div>
    </div>
  );
}
