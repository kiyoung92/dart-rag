// P2-M4 (PD-41, PD-44): Q&A 화면 전용 문구가 관리자 전용 오류 라벨과 겹치지 않고 모든 상태에 값이 있다.
// 겹치면 "방문자 HTML 에 관리자 라벨이 없다" 검사가 우연히 통과·실패할 수 있다.
import { describe, expect, it } from 'vitest';
import {
  QA_DETAIL_PENDING_TEXT,
  QA_FAILURE_DETAIL,
  QA_FORM_CAP_WARNING,
  QA_FORM_NO_ASKABLE_NOTICE,
  QA_FORM_NO_REPORTS_NOTICE,
  QA_FORM_PENDING_NOTICE,
  QA_FORM_PROVIDER_DISABLED_NOTICE,
  QA_LIST_DONE_TEXT,
  QA_LIST_PENDING_TEXT,
  QA_PENDING_DETAIL,
  QA_POLL_INTERVAL_MS,
  QA_QUESTION_LENGTH_ERROR,
  QA_STATUS_TONES,
  isQaPending,
} from '@/components/qa/qa-text';
import {
  QA_ERROR_LABELS,
  QA_QUESTION_STATUS_KEYS,
  QA_STATUS_LABELS,
  QUESTION_MAX_CHARS,
} from '@/server/contracts';
import { LLM_ERROR_LABELS } from '@/lib/llm-settings';

const adminOnlyLabels = [...Object.values(QA_ERROR_LABELS), ...Object.values(LLM_ERROR_LABELS)];

describe('Q&A 화면 문구 (qa-text)', () => {
  it('실패 상태 설명은 세 상태 모두 비어 있지 않다', () => {
    expect(Object.keys(QA_FAILURE_DETAIL).sort()).toEqual(
      ['cap_exceeded', 'failed', 'validation_failed'].sort(),
    );
    for (const [status, text] of Object.entries(QA_FAILURE_DETAIL)) {
      expect(text.trim().length, status).toBeGreaterThan(0);
    }
  });

  it('실패 설명·대기 안내는 어떤 오류 라벨과도 같거나 포함 관계가 아니다', () => {
    const texts = [...Object.values(QA_FAILURE_DETAIL), QA_PENDING_DETAIL];
    expect(QA_PENDING_DETAIL.trim().length).toBeGreaterThan(0);
    for (const text of texts) {
      for (const label of adminOnlyLabels) {
        expect(text, `"${text}" == "${label}"`).not.toBe(label);
        expect(text.includes(label), `"${text}" ⊃ "${label}"`).toBe(false);
        expect(label.includes(text), `"${label}" ⊃ "${text}"`).toBe(false);
      }
    }
  });

  it('실패 설명은 같은 상태의 공개 상태 라벨과 다르고 서로 다르다', () => {
    const entries = Object.entries(QA_FAILURE_DETAIL) as Array<
      [keyof typeof QA_FAILURE_DETAIL, string]
    >;
    for (const [status, text] of entries) {
      expect(text).not.toBe(QA_STATUS_LABELS[status]);
    }
    expect(new Set(entries.map(([, t]) => t)).size).toBe(entries.length);
  });

  it('QA_STATUS_TONES 는 모든 질문 상태에 색을 준다 (키 집합이 같다)', () => {
    expect(Object.keys(QA_STATUS_TONES).sort()).toEqual([...QA_QUESTION_STATUS_KEYS].sort());
    for (const key of QA_QUESTION_STATUS_KEYS) {
      expect(QA_STATUS_TONES[key], key).toBeTruthy();
    }
  });

  it('isQaPending 은 queued·generating 만 대기로 본다', () => {
    for (const key of QA_QUESTION_STATUS_KEYS) {
      expect(isQaPending(key), key).toBe(key === 'queued' || key === 'generating');
    }
  });

  it('폴링 간격은 10초 이내(P2-17)이고 너무 잦지 않다', () => {
    expect(QA_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(1000);
    expect(QA_POLL_INTERVAL_MS).toBeLessThan(10_000);
  });

  it('질문 길이 오류 문구는 서버 400 과 같은 한도를 말한다', () => {
    expect(QA_QUESTION_LENGTH_ERROR).toContain(`1~${QUESTION_MAX_CHARS}자`);
  });

  it('폼 안내·실시간 알림 문구가 비어 있지 않고 서로 구별된다', () => {
    const texts = [
      QA_FORM_PENDING_NOTICE,
      QA_FORM_PROVIDER_DISABLED_NOTICE,
      QA_FORM_NO_REPORTS_NOTICE,
      QA_FORM_NO_ASKABLE_NOTICE,
      QA_FORM_CAP_WARNING,
      QA_LIST_PENDING_TEXT,
      QA_LIST_DONE_TEXT,
      QA_DETAIL_PENDING_TEXT,
    ];
    for (const t of texts) expect(t.trim().length).toBeGreaterThan(0);
    expect(new Set(texts).size).toBe(texts.length);
  });
});
