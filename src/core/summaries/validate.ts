// 요약 출력 검증 (워커 전용, 순수 함수).
// 1) 중단 사유 refusal → refusal. JSON 이 아니면 invalid_json, 형식이 다르면 schema_mismatch
// 2) 구조(엄격 — 어기면 validation_failed): 글머리표 1~5개(bullet_count), 정규화한 글머리표 텍스트 1~300자
//    (bullet_length), 글머리표당 인용 1~3개(citation_count)
// 3) 인용별(P5 제외 규칙): normalizeText → 앞의 "[라벨]" 제거 → 같은 글머리표 안 중복 제거.
//    5~300자이고 입력에 들어간 문단 하나의 부분 문자열이면 유효. 입력 순서상 처음 포함하는 문단에 대응시킨다
//    ({fileName, paraId, charStart, charEnd, quote}). 유효하지 않은 인용은 버리고, 인용이 하나도 남지 않은 글머리표도 버린다
// 4) 글머리표가 1개 이상 남으면 ready (버린 수를 함께 돌려준다), 아니면 no_valid_citations

import { z } from 'zod';
import { normalizeText } from '../documents/normalize';
import type { ValidationFailureCode } from './codes';
import type { SourceParagraph } from './prompt';

export const MIN_BULLETS = 1;
export const MAX_BULLETS = 5;
export const MAX_BULLET_CHARS = 300;
export const MIN_QUOTES = 1;
export const MAX_QUOTES = 3;
export const MIN_QUOTE_CHARS = 5;
export const MAX_QUOTE_CHARS = 300;

export interface ValidatedCitation {
  fileName: string;
  paraId: string;
  charStart: number;
  charEnd: number;
  quote: string;
}

export interface ValidatedBullet {
  text: string;
  citations: ValidatedCitation[];
}

export type SummaryValidation =
  | {
      ok: true;
      bullets: ValidatedBullet[];
      droppedCitations: number;
      droppedBullets: number;
    }
  | {
      ok: false;
      code: ValidationFailureCode;
      droppedCitations: number;
      droppedBullets: number;
    };

const outputSchema = z.object({
  bullets: z.array(
    z.object({
      text: z.string(),
      quotes: z.array(z.string()),
    }),
  ),
});

const LABEL_PREFIX_RE = /^\[[^\]]{1,20}\]\s*/;

const failed = (
  code: ValidationFailureCode,
  droppedCitations = 0,
  droppedBullets = 0,
): SummaryValidation => ({ ok: false, code, droppedCitations, droppedBullets });

/** 인용 1개 정규화 (라벨 제거 포함) */
export function normalizeQuote(raw: string): string {
  return normalizeText(normalizeText(raw).replace(LABEL_PREFIX_RE, ''));
}

/**
 * 인용 목록 1개(글머리표·답변 문장 하나의 quotes)를 P5 규칙으로 검증해 문단에 대응시킨다 (요약·Q&A 공용, P2-M3).
 * normalizeQuote → 같은 목록 안 중복 제거(제외 수에 넣지 않음) → 5~300자 → 입력 순서상 처음 포함하는 문단.
 * 반환: 유효한 인용(입력 순서)과 버린 인용 수
 */
export function matchQuotes(
  rawQuotes: readonly string[],
  paragraphs: readonly SourceParagraph[],
): { citations: ValidatedCitation[]; dropped: number } {
  const seen = new Set<string>();
  const citations: ValidatedCitation[] = [];
  let dropped = 0;
  for (const q of rawQuotes) {
    const quote = normalizeQuote(q);
    // 같은 목록 안의 중복은 하나만 남긴다 (검증 실패가 아니므로 제외 수에 넣지 않는다)
    if (seen.has(quote)) continue;
    seen.add(quote);
    if (quote.length < MIN_QUOTE_CHARS || quote.length > MAX_QUOTE_CHARS) {
      dropped += 1;
      continue;
    }
    let mapped: ValidatedCitation | null = null;
    for (const p of paragraphs) {
      const idx = p.text.indexOf(quote);
      if (idx >= 0) {
        mapped = {
          fileName: p.fileName,
          paraId: p.paraId,
          charStart: idx,
          charEnd: idx + quote.length,
          quote,
        };
        break;
      }
    }
    if (mapped) citations.push(mapped);
    else dropped += 1;
  }
  return { citations, dropped };
}

export function validateSummaryOutput(
  text: string,
  stopReason: string | null,
  paragraphs: readonly SourceParagraph[],
): SummaryValidation {
  if (stopReason === 'refusal') return failed('refusal');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return failed('invalid_json');
  }
  const parsed = outputSchema.safeParse(json);
  if (!parsed.success) return failed('schema_mismatch');

  const raw = parsed.data.bullets;
  if (raw.length < MIN_BULLETS || raw.length > MAX_BULLETS) return failed('bullet_count');
  const bulletTexts = raw.map((b) => normalizeText(b.text));
  if (bulletTexts.some((t) => t.length < 1 || t.length > MAX_BULLET_CHARS)) {
    return failed('bullet_length');
  }
  if (raw.some((b) => b.quotes.length < MIN_QUOTES || b.quotes.length > MAX_QUOTES)) {
    return failed('citation_count');
  }

  let droppedCitations = 0;
  let droppedBullets = 0;
  const bullets: ValidatedBullet[] = [];
  raw.forEach((b, i) => {
    const matched = matchQuotes(b.quotes, paragraphs);
    droppedCitations += matched.dropped;
    if (matched.citations.length === 0) droppedBullets += 1;
    else bullets.push({ text: bulletTexts[i]!, citations: matched.citations });
  });

  if (bullets.length === 0) return failed('no_valid_citations', droppedCitations, droppedBullets);
  return { ok: true, bullets, droppedCitations, droppedBullets };
}
