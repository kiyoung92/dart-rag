// M5 읽기 모델 테스트용 시드: filing_summary / filing_document / document_file / document_paragraph / summary_bullet / citation 을
// 직접 넣는다 (파이프라인을 거치지 않고 화면 상태를 정확히 재현). 공시 행은 seedAlert 로 먼저 만든다.
import type { Db } from '@/db/client';
import {
  documentFile,
  documentParagraph,
  filingDocument,
  type FilingDocumentStatus,
  type ParagraphKind,
} from '@/db/schema/documents';
import {
  citation,
  filingSummary,
  summaryBullet,
  type SummaryStatusValue,
} from '@/db/schema/summaries';

export interface SeedParagraph {
  kind?: ParagraphKind;
  text: string;
}

export interface SeedFile {
  fileName: string;
  paragraphs: SeedParagraph[];
}

/** 문서 행 + (fetched 면) 파일·문단 행. para_id 는 p%05d (파일별 0부터) */
export async function seedDocument(
  db: Db,
  rceptNo: string,
  status: FilingDocumentStatus,
  files: SeedFile[] = [],
  now = new Date('2026-03-03T01:00:00.000Z'),
): Promise<void> {
  await db.insert(filingDocument).values({
    rceptNo,
    status,
    createdAt: now,
    updatedAt: now,
    ...(status === 'fetched' ? { fetchedAt: now, extractorVersion: 1 } : {}),
  });
  if (status !== 'fetched') return;
  for (const [seq, f] of files.entries()) {
    const texts = f.paragraphs.map((p) => p.text);
    await db.insert(documentFile).values({
      rceptNo,
      fileName: f.fileName,
      seq,
      encoding: 'utf-8',
      textSha256: 'a'.repeat(64),
      charCount: texts.join('\n').length,
    });
    let offset = 0;
    const rows = f.paragraphs.map((p, i) => {
      const start = i === 0 ? 0 : offset + 1;
      offset = start + p.text.length;
      return {
        rceptNo,
        fileName: f.fileName,
        paraId: `p${String(i).padStart(5, '0')}`,
        seq: i,
        kind: p.kind ?? 'para',
        text: p.text,
        charStart: start,
        charEnd: offset,
      };
    });
    if (rows.length > 0) await db.insert(documentParagraph).values(rows);
  }
}

export interface SeedSummaryOptions {
  status: SummaryStatusValue;
  provider?: string | null;
  modelUsed?: string | null;
  promptVersion?: string | null;
  truncated?: boolean;
  outputRaw?: unknown;
  errorClass?: string | null;
  createdAt?: Date;
  completedAt?: Date | null;
  bullets?: Array<{
    text: string;
    citations: Array<{
      fileName: string;
      paraId: string;
      charStart: number;
      charEnd: number;
      quote: string;
    }>;
  }>;
}

/** filing_summary + 글머리표 + 인용. 인용 ID 를 글머리표 순서대로 돌려준다 */
export async function seedSummary(
  db: Db,
  rceptNo: string,
  o: SeedSummaryOptions,
): Promise<{ summaryId: number; citationIds: number[][] }> {
  const now = o.createdAt ?? new Date('2026-03-03T01:00:00.000Z');
  const [row] = await db
    .insert(filingSummary)
    .values({
      rceptNo,
      status: o.status,
      provider: o.provider ?? null,
      modelUsed: o.modelUsed ?? null,
      promptVersion: o.promptVersion ?? null,
      truncated: o.truncated ?? false,
      outputRaw: o.outputRaw ?? null,
      errorClass: o.errorClass ?? null,
      createdAt: now,
      completedAt:
        o.completedAt === undefined ? (o.status === 'ready' ? now : null) : o.completedAt,
    })
    .returning({ id: filingSummary.id });
  const citationIds: number[][] = [];
  for (const [i, b] of (o.bullets ?? []).entries()) {
    const [bullet] = await db
      .insert(summaryBullet)
      .values({ summaryId: row!.id, seq: i + 1, text: b.text })
      .returning({ id: summaryBullet.id });
    const ids: number[] = [];
    for (const c of b.citations) {
      const [cr] = await db
        .insert(citation)
        .values({
          ownerType: 'summary_bullet',
          ownerId: bullet!.id,
          rceptNo,
          fileName: c.fileName,
          paraId: c.paraId,
          charStart: c.charStart,
          charEnd: c.charEnd,
          quote: c.quote,
        })
        .returning({ id: citation.id });
      ids.push(cr!.id);
    }
    citationIds.push(ids);
  }
  return { summaryId: row!.id, citationIds };
}
