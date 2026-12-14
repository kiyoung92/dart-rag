// Q&A 출력 검증 (워커 전용, 순수 함수, D5·D6·D7).
// 1) 중단 사유 refusal → validation_failed/refusal. JSON 이 아니면 invalid_json, 형식이 다르면 schema_mismatch
// 2) answerable=false 이거나 문장이 0개 → no_evidence/model_no_evidence (문장은 무시, 저장 없음)
// 3) 구조(엄격 — 어기면 validation_failed): 문장 최대 5개(statement_count), 정규화한 문장 1~300자(statement_length),
//    문장당 인용 1~3개(citation_count)
// 4) 문장별 인용은 요약과 같은 P5 규칙(matchQuotes): 프롬프트에 들어간 문단의 부분 문자열만 유효.
//    유효한 인용이 0개인 문장은 버린다.
//    단, 모델이 프롬프트의 문단 줄 표지("[f1.p00123] ")를 인용 앞에 복사하는 경우가 있어(P2-M5 C2),
//    인용 맨 앞의 표지 하나만 먼저 떼어 낸다 (stripParagraphMarker). 표지가 가리키는 para_id 의 문단을
//    먼저 찾아보고, 없으면 일반 규칙(입력 순서상 처음 포함하는 문단)으로 돌아간다
// 5) 남은 문장이 없으면 no_evidence/no_valid_citations, 있으면 ready (버린 인용·문장 수와 함께).
//    남은 문장마다 D7 숫자 검사(numberWarning)를 한다 — 경고만 달고 버리지 않는다.
//    numberContext(질문·사업연도·사업기간)는 연도와 월·일 숫자 판정에만 쓴다 (numbers.ts, ADR-083)

import { z } from 'zod';
import { MAX_STATEMENT_CHARS, MAX_STATEMENTS } from '../../db/schema/qa';
import { normalizeText } from '../documents/normalize';
import type { SourceParagraph } from '../summaries/prompt';
import {
  MAX_QUOTES,
  MIN_QUOTES,
  matchQuotes,
  normalizeQuote,
  type ValidatedCitation,
} from '../summaries/validate';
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

/**
 * 인용 맨 앞의 문단 줄 표지 1개 (prompt.ts paragraphLine 의 "[f{파일 seq + 1}.{para_id}] ").
 * 모델이 여는 '[' 를 빠뜨린 "f1.p07494] …" 형태도 받는다. para_id 형식은 paraIdOf (p + 5자리).
 * 맨 앞만 보고(^), 닫는 ']' 는 반드시 있어야 한다 — 인용 중간의 같은 모양 글자는 건드리지 않는다
 */
const PARAGRAPH_MARKER_RE = /^\[?f\d+\.(p\d{5})\]\s*/;

/**
 * 인용 맨 앞의 문단 줄 표지 하나를 떼어 낸다 (normalizeText 후, 앞 공백 포함).
 * 반환: 표지를 뗀 인용과 표지가 가리킨 para_id (표지가 없으면 null)
 */
export function stripParagraphMarker(raw: string): { quote: string; paraId: string | null } {
  const text = normalizeText(raw);
  const m = PARAGRAPH_MARKER_RE.exec(text);
  if (!m) return { quote: text, paraId: null };
  return { quote: text.slice(m[0].length), paraId: m[1]! };
}

/**
 * 문장 하나의 인용 목록을 검증한다 (표지 제거 → P5 규칙 matchQuotes).
 * - 같은 목록 안 중복은 표지를 뗀 정규화 인용 기준으로 하나만 남긴다 (제외 수에 넣지 않음 — matchQuotes 와 같음)
 * - 표지가 있으면 그 para_id 인 문단들(입력 순서)에서 먼저 찾는다. 표지의 f 번호는 보지 않는다
 *   (검증 입력 문단에 파일 seq 가 없어서. 같은 para_id 가 여러 파일에 있으면 입력 순서상 처음 포함하는 문단).
 *   거기서 못 찾거나 모르는 para_id 면 표지를 무시하고 전체 문단에서 일반 규칙으로 찾는다
 * - 길이(5~300자)·부분 문자열 규칙과 저장되는 인용(표지를 뗀 텍스트)은 matchQuotes 그대로
 */
function matchQaQuotes(
  rawQuotes: readonly string[],
  paragraphs: readonly SourceParagraph[],
): { citations: ValidatedCitation[]; dropped: number } {
  const seen = new Set<string>();
  const citations: ValidatedCitation[] = [];
  let dropped = 0;
  for (const raw of rawQuotes) {
    const { quote, paraId } = stripParagraphMarker(raw);
    const key = normalizeQuote(quote);
    if (seen.has(key)) continue;
    seen.add(key);
    if (paraId !== null) {
      const hinted = paragraphs.filter((p) => p.paraId === paraId);
      const first = matchQuotes([quote], hinted);
      if (first.citations.length > 0) {
        citations.push(...first.citations);
        continue;
      }
    }
    const all = matchQuotes([quote], paragraphs);
    citations.push(...all.citations);
    dropped += all.dropped;
  }
  return { citations, dropped };
}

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
    const matched = matchQaQuotes(s.quotes, paragraphs);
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
