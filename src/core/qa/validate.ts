// Q&A 출력 검증 (워커 전용, 순수 함수, D5·D6·D7).
// 1) 중단 사유 refusal → validation_failed/refusal. JSON 이 아니면 invalid_json, 형식이 다르면 schema_mismatch
// 2) answerable=false 이거나 문장이 0개 → no_evidence/model_no_evidence (문장은 무시, 저장 없음)
// 3) 구조(엄격 — 어기면 validation_failed): 문장 최대 5개(statement_count), 정규화한 문장 1~300자(statement_length),
//    문장당 인용 1~3개(citation_count)
// 4) 문장별 인용은 요약과 같은 P5 규칙(matchQuotes): 프롬프트에 들어간 문단의 부분 문자열만 유효.
//    유효한 인용이 0개인 문장은 버린다
// 5) 남은 문장이 없으면 no_evidence/no_valid_citations, 있으면 ready (버린 인용·문장 수와 함께).
//    남은 문장마다 D7 숫자 검사(numberWarning)를 한다 — 경고만 달고 버리지 않는다.
//    numberContext(질문·사업연도)는 연도 숫자 판정에만 쓴다 (numbers.ts)

import { z } from 'zod';
import { MAX_STATEMENT_CHARS, MAX_STATEMENTS } from '../../db/schema/qa';
import { normalizeText } from '../documents/normalize';
import type { SourceParagraph } from '../summaries/prompt';
import { MAX_QUOTES, MIN_QUOTES, matchQuotes, type ValidatedCitation } from '../summaries/validate';
import type { QaNoEvidenceCode, QaValidationFailureCode } from './codes';
import { numberWarning, type NumberContext } from './numbers';

export interface ValidatedStatement {
  text: string;
  numberWarning: boolean;
  citations: ValidatedCitation[];
}

export type QaValidation =
  | {
      kind: 'ready';
      statements: ValidatedStatement[];
      droppedCitations: number;
      droppedStatements: number;
      numberWarnings: number;
    }
  | {
      kind: 'no_evidence';
      code: QaNoEvidenceCode;
      droppedCitations: number;
      droppedStatements: number;
    }
  | {
      kind: 'validation_failed';
      code: QaValidationFailureCode;
    };

const outputSchema = z.object({
  answerable: z.boolean(),
  statements: z.array(
    z.object({
      text: z.string(),
      quotes: z.array(z.string()),
    }),
  ),
});

const invalid = (code: QaValidationFailureCode): QaValidation => ({
  kind: 'validation_failed',
  code,
});

export function validateQaOutput(
  text: string,
  stopReason: string | null,
  paragraphs: readonly SourceParagraph[],
  numberContext: NumberContext = {},
): QaValidation {
  if (stopReason === 'refusal') return invalid('refusal');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return invalid('invalid_json');
  }
  const parsed = outputSchema.safeParse(json);
  if (!parsed.success) return invalid('schema_mismatch');

  const { answerable, statements: raw } = parsed.data;
  if (!answerable || raw.length === 0) {
    return {
      kind: 'no_evidence',
      code: 'model_no_evidence',
      droppedCitations: 0,
      droppedStatements: 0,
    };
  }
  if (raw.length > MAX_STATEMENTS) return invalid('statement_count');
  const texts = raw.map((s) => normalizeText(s.text));
  if (texts.some((t) => t.length < 1 || t.length > MAX_STATEMENT_CHARS)) {
    return invalid('statement_length');
  }
  if (raw.some((s) => s.quotes.length < MIN_QUOTES || s.quotes.length > MAX_QUOTES)) {
    return invalid('citation_count');
  }

  let droppedCitations = 0;
  let droppedStatements = 0;
  let numberWarnings = 0;
  const statements: ValidatedStatement[] = [];
  raw.forEach((s, i) => {
    const matched = matchQuotes(s.quotes, paragraphs);
    droppedCitations += matched.dropped;
    if (matched.citations.length === 0) {
      droppedStatements += 1;
      return;
    }
    const statementText = texts[i]!;
    const warn = numberWarning(
      statementText,
      matched.citations.map((c) => c.quote),
      numberContext,
    );
    if (warn) numberWarnings += 1;
    statements.push({ text: statementText, numberWarning: warn, citations: matched.citations });
  });

  if (statements.length === 0) {
    return { kind: 'no_evidence', code: 'no_valid_citations', droppedCitations, droppedStatements };
  }
  return { kind: 'ready', statements, droppedCitations, droppedStatements, numberWarnings };
}
