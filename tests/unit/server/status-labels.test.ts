// 수집 오류 코드 라벨(M6-6)과 파이프라인 상태 라벨 완비(M6-5)
import { describe, expect, it } from 'vitest';
import {
  AI_ANSWER_LABEL,
  DOCUMENT_PIPELINE_STATUS_LABELS,
  DOCUMENT_STATUS_KEYS,
  POLL_ERROR_LABELS,
  QA_ERROR_LABELS,
  QA_NO_EVIDENCE_MESSAGE,
  QA_NUMBER_WARNING_LABEL,
  QA_PAGE_SIZE,
  QA_PARTIAL_NOTICE,
  QA_QUESTION_STATUS_KEYS,
  QA_STATUS_LABELS,
  QUESTION_MAX_CHARS as CONTRACT_QUESTION_MAX_CHARS,
  SUMMARY_PIPELINE_STATUS_LABELS,
  SUMMARY_STATUS_KEYS,
  pollErrorLabel,
  qaErrorLabel,
} from '@/server/contracts';
import { FILING_DOCUMENT_STATUSES } from '@/db/schema/documents';
import { SUMMARY_STATUSES } from '@/db/schema/summaries';
import { LLM_ERROR_CODES } from '@/lib/llm-settings';
import {
  QA_NO_EVIDENCE_CODES,
  QA_QUESTION_STATUSES,
  QA_RUN_ERROR_CODES,
  QA_VALIDATION_FAILURE_CODES,
  QUESTION_MAX_CHARS,
} from '@/db/schema/qa';

describe('pollErrorLabel', () => {
  it('null/빈 문자열은 null', () => {
    expect(pollErrorLabel(null)).toBeNull();
    expect(pollErrorLabel('')).toBeNull();
  });

  it('dart_NNN 은 상태 코드를 넣은 문구', () => {
    expect(pollErrorLabel('dart_020')).toBe('OpenDART 오류 (상태 코드 020)');
    expect(pollErrorLabel('dart_010')).toBe('OpenDART 오류 (상태 코드 010)');
    expect(pollErrorLabel('dart_800')).toBe('OpenDART 오류 (상태 코드 800)');
  });

  it('어휘 전체에 한국어 문구가 있다', () => {
    const expected: Record<string, string> = {
      http_5xx: 'OpenDART 서버 오류(5xx)',
      http_4xx: 'OpenDART 요청 오류(4xx)',
      timeout: '응답 시간 초과',
      network: '네트워크 오류',
      invalid_response: '응답 형식 오류',
      response_too_large: '응답이 너무 큼',
      halted: 'OpenDART 호출 중단 중',
      soft_cap: '일일 소프트 상한',
      aborted: '작업 중단',
      internal_error: '내부 오류',
    };
    for (const [code, label] of Object.entries(expected)) {
      expect(pollErrorLabel(code), code).toBe(label);
    }
    // 어휘 표와 기대표가 같은 집합 (코드 추가 시 테스트가 알려 준다)
    expect(Object.keys(POLL_ERROR_LABELS).sort()).toEqual(Object.keys(expected).sort());
  });

  it('모르는 코드는 원문을 괄호로 붙인 폴백', () => {
    expect(pollErrorLabel('weird_code')).toBe('기타 오류 (weird_code)');
    expect(pollErrorLabel('dart_12')).toBe('기타 오류 (dart_12)');
    expect(pollErrorLabel('dart_0200')).toBe('기타 오류 (dart_0200)');
  });

  it('Object 프로토타입 키(constructor 등)를 라벨로 오인하지 않는다', () => {
    expect(pollErrorLabel('constructor')).toBe('기타 오류 (constructor)');
    expect(pollErrorLabel('toString')).toBe('기타 오류 (toString)');
    expect(pollErrorLabel('__proto__')).toBe('기타 오류 (__proto__)');
  });
});

describe('파이프라인 상태 라벨 (M6-5)', () => {
  it('문서 상태 키는 스키마의 모든 상태와 같고 라벨이 모두 있다', () => {
    expect([...DOCUMENT_STATUS_KEYS].sort()).toEqual([...FILING_DOCUMENT_STATUSES].sort());
    for (const k of DOCUMENT_STATUS_KEYS) {
      expect(DOCUMENT_PIPELINE_STATUS_LABELS[k], k).toMatch(/\S/);
    }
  });

  it('요약 상태 키는 스키마의 모든 상태와 같고 라벨이 모두 다르다 (개수 표에서 구분됨)', () => {
    expect([...SUMMARY_STATUS_KEYS].sort()).toEqual([...SUMMARY_STATUSES].sort());
    const labels = SUMMARY_STATUS_KEYS.map((k) => SUMMARY_PIPELINE_STATUS_LABELS[k]);
    for (const l of labels) expect(l).toMatch(/\S/);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('문서 라벨도 서로 다르다', () => {
    const labels = DOCUMENT_STATUS_KEYS.map((k) => DOCUMENT_PIPELINE_STATUS_LABELS[k]);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

// P2-M3-12: Q&A 상태·오류 라벨 (contracts 는 db 를 import 하지 않아 목록을 복제한다 — 어긋나면 여기서 잡는다)
describe('Q&A 상태·오류 라벨 (P2-M3)', () => {
  it('QA_QUESTION_STATUS_KEYS 는 스키마의 QA_QUESTION_STATUSES 와 같은 집합이고 라벨이 모두 있다', () => {
    expect([...QA_QUESTION_STATUS_KEYS].sort()).toEqual([...QA_QUESTION_STATUSES].sort());
    expect(Object.keys(QA_STATUS_LABELS).sort()).toEqual([...QA_QUESTION_STATUSES].sort());
    for (const k of QA_QUESTION_STATUSES) expect(QA_STATUS_LABELS[k], k).toMatch(/\S/);
  });

  it('대기 중이 아닌 상태의 라벨은 서로 다르다 (이력에서 구분된다), queued·generating 은 같은 문구다', () => {
    const terminal = QA_QUESTION_STATUSES.filter((k) => k !== 'queued' && k !== 'generating');
    const labels = terminal.map((k) => QA_STATUS_LABELS[k]);
    expect(new Set(labels).size).toBe(labels.length);
    expect(QA_STATUS_LABELS.queued).toBe(QA_STATUS_LABELS.generating);
  });

  it('QA_ERROR_LABELS 는 스키마의 실행·검증·근거없음 코드 전체와 같은 집합이다 (각 라벨 비어 있지 않음)', () => {
    const codes = [
      ...QA_RUN_ERROR_CODES,
      ...QA_VALIDATION_FAILURE_CODES,
      ...QA_NO_EVIDENCE_CODES,
    ].sort();
    expect(Object.keys(QA_ERROR_LABELS).sort()).toEqual(codes);
    for (const c of codes)
      expect(qaErrorLabel(c), c).toBe(QA_ERROR_LABELS[c as keyof typeof QA_ERROR_LABELS]);
    for (const l of Object.values(QA_ERROR_LABELS)) expect(l).toMatch(/\S/);
  });

  it('context_budget_too_small 은 실행 오류 코드이며 설정 확인을 안내하는 전용 라벨이 있다 (기타 오류 폴백이 아님)', () => {
    expect(QA_RUN_ERROR_CODES).toContain('context_budget_too_small');
    const label = qaErrorLabel('context_budget_too_small');
    expect(label).toBe(QA_ERROR_LABELS.context_budget_too_small);
    expect(label).toMatch(/LLM_MAX_INPUT_CHARS/);
    expect(label).toMatch(/OLLAMA_NUM_CTX/);
    expect(label).toMatch(/LLM_MAX_OUTPUT_TOKENS/);
    expect(label).not.toMatch(/^기타 오류/);
    // report_not_ready 와는 다른 라벨이다 (구분 목적)
    expect(label).not.toBe(qaErrorLabel('report_not_ready'));
  });

  it('qaErrorLabel: null 은 null, LLM 오류 코드는 LLM 라벨, 모르는 코드는 폴백, 프로토타입 키는 라벨이 아니다', () => {
    expect(qaErrorLabel(null)).toBeNull();
    for (const c of LLM_ERROR_CODES) expect(qaErrorLabel(c), c).toMatch(/\S/);
    expect(qaErrorLabel('timeout')).not.toMatch(/^기타 오류/);
    expect(qaErrorLabel('weird_code')).toBe('기타 오류 (weird_code)');
    expect(qaErrorLabel('constructor')).toBe('기타 오류 (constructor)');
    expect(qaErrorLabel('__proto__')).toBe('기타 오류 (__proto__)');
  });

  it('화면 문구·상수: 질문 최대 글자 수는 스키마와 같고, 이력 페이지 크기는 20이며 고정 안내문이 있다', () => {
    expect(CONTRACT_QUESTION_MAX_CHARS).toBe(QUESTION_MAX_CHARS);
    expect(QUESTION_MAX_CHARS).toBe(500);
    expect(QA_PAGE_SIZE).toBe(20);
    for (const m of [
      AI_ANSWER_LABEL,
      QA_NO_EVIDENCE_MESSAGE,
      QA_PARTIAL_NOTICE,
      QA_NUMBER_WARNING_LABEL,
    ]) {
      expect(m).toMatch(/\S/);
    }
  });
});
