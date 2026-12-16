// #111 (단위): OwnershipStatus 서버 컴포넌트의 정적 렌더 문구 — 보류 안내의 재개 조건(사유별)과
// 관리자 실패 칸의 오류 문구(모르는 코드는 코드를 한 번만 보임, 아는 코드는 그대로)
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  OwnershipStatus,
  type OwnershipFailureView,
  type OwnershipStatusProps,
} from '@/components/OwnershipStatus';
import {
  OWNERSHIP_STOP_REASON_LABELS,
  OWNERSHIP_STOP_REASONS,
  type OwnershipStopReason,
} from '@/lib/ownership';

const HALT_TEXT = 'OpenDART 호출 중단이 해제되면 자동으로 재개합니다.';
const SOFT_CAP_TEXT = '일일 상한이 초기화되는 다음 날(KST)에 자동으로 재개합니다.';
const NEUTRAL_TEXT = '다음 실행 때 다시 시도합니다.';
const OLD_TEXT = '해제 후 자동 재개합니다.';

function deferredProps(stopReason: OwnershipStopReason | null): OwnershipStatusProps {
  return {
    job: { queued: 0, running: 0 },
    run: {
      outcome: 'deferred',
      stopReason,
      at: '2026-12-16T10:00:00.000Z',
      deferredSince: null,
    } as OwnershipStatusProps['run'],
    sources: [],
    failures: null,
    showFailures: false,
  };
}

function renderDeferred(stopReason: OwnershipStopReason | null): string {
  return renderToStaticMarkup(createElement(OwnershipStatus, deferredProps(stopReason)));
}

/** 보류 안내 영역의 텍스트만 꺼낸다 */
function deferredNotice(html: string): string {
  const m = /data-testid="ownership-deferred"[^>]*>([\s\S]*?)<\/p>/.exec(html);
  expect(m, '보류 안내 영역이 없습니다').not.toBeNull();
  return m![1]!.replace(/<[^>]+>/g, '');
}

function failure(over: Partial<OwnershipFailureView>): OwnershipFailureView {
  return {
    corpCode: '01160363',
    corpName: '엘앤에프',
    sourceLabel: '주식의 총수',
    bsnsYear: 2025,
    errorClass: 'own_unknown_x',
    dartStatus: null,
    errorLabel: '기타 오류 (own_unknown_x)',
    consecutiveFailures: 1,
    attemptedAt: '2026-12-16T10:00:00.000Z',
    ...over,
  };
}

/** 실패 1건을 렌더하고 오류 칸(4번째 td)의 텍스트를 돌려준다 */
function failureCell(f: OwnershipFailureView): string {
  const html = renderToStaticMarkup(
    createElement(OwnershipStatus, {
      job: { queued: 0, running: 0 },
      run: null,
      sources: [],
      failures: [f],
      showFailures: true,
    }),
  );
  const row = /data-testid="ownership-failure"[^>]*>([\s\S]*?)<\/tr>/.exec(html);
  expect(row, '실패 행이 없습니다').not.toBeNull();
  const cells = [...row![1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) =>
    m[1]!.replace(/<[^>]+>/g, ''),
  );
  return cells[3]!;
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe('OwnershipStatus 보류 안내: 사유별 재개 조건 문구', () => {
  it.each(['rate_limited', 'config_error', 'maintenance'] as const)(
    'halt 사유(%s)는 호출 중단 해제 후 자동 재개로 안내한다',
    (reason) => {
      const text = deferredNotice(renderDeferred(reason));
      expect(text).toContain('지분 데이터 갱신이 보류 중입니다.');
      expect(text).toContain(`사유: ${OWNERSHIP_STOP_REASON_LABELS[reason]}.`);
      expect(text).toContain(HALT_TEXT);
      expect(text).not.toContain(SOFT_CAP_TEXT);
      expect(text).not.toContain(NEUTRAL_TEXT);
      expect(text).not.toContain(OLD_TEXT);
    },
  );

  it('soft_cap 은 일일 상한이 초기화되는 다음 날(KST) 자동 재개로 안내한다', () => {
    const text = deferredNotice(renderDeferred('soft_cap'));
    expect(text).toContain('사유: 일일 소프트 상한 도달.');
    expect(text).toContain(SOFT_CAP_TEXT);
    expect(text).not.toContain(HALT_TEXT);
    expect(text).not.toContain(NEUTRAL_TEXT);
    expect(text).not.toContain(OLD_TEXT);
  });

  it('aborted 와 사유 없음(null)은 중립 문구로 안내하고 해제 조건을 말하지 않는다', () => {
    const aborted = deferredNotice(renderDeferred('aborted'));
    expect(aborted).toContain('사유: 작업 중단.');
    expect(aborted).toContain(NEUTRAL_TEXT);
    expect(aborted).not.toContain(HALT_TEXT);
    expect(aborted).not.toContain(SOFT_CAP_TEXT);

    const none = deferredNotice(renderDeferred(null));
    expect(none).toContain('지분 데이터 갱신이 보류 중입니다.');
    expect(none).not.toContain('사유:');
    expect(none).toContain(NEUTRAL_TEXT);
    expect(none).not.toContain(HALT_TEXT);
    expect(none).not.toContain(SOFT_CAP_TEXT);
  });

  it('모든 중단 사유가 세 문구 중 정확히 하나만 보인다 (이전 고정 문구는 없다)', () => {
    for (const reason of OWNERSHIP_STOP_REASONS) {
      const text = deferredNotice(renderDeferred(reason));
      const hits = [HALT_TEXT, SOFT_CAP_TEXT, NEUTRAL_TEXT].filter((t) => text.includes(t));
      expect(hits, reason).toHaveLength(1);
      expect(text, reason).not.toContain(OLD_TEXT);
    }
  });

  it('보류가 아닌 실행에는 보류 안내가 없다', () => {
    const props = deferredProps('soft_cap');
    const html = renderToStaticMarkup(
      createElement(OwnershipStatus, {
        ...props,
        run: { ...props.run!, outcome: 'completed' },
      }),
    );
    expect(html).not.toContain('ownership-deferred');
    expect(html).not.toContain(SOFT_CAP_TEXT);
  });
});

describe('OwnershipStatus 실패 칸: 오류 문구', () => {
  it("모르는 코드('기타 오류 (코드)' 라벨)는 코드를 한 번만 보인다", () => {
    const cell = failureCell(failure({}));
    expect(cell).toBe('기타 오류 (코드 own_unknown_x)');
    expect(count(cell, 'own_unknown_x')).toBe(1);
  });

  it('모르는 코드에 OpenDART 상태 코드가 있으면 상태 코드를 덧붙이되 코드는 한 번만 보인다', () => {
    const cell = failureCell(failure({ dartStatus: '800' }));
    expect(cell).toBe('기타 오류 (코드 own_unknown_x, 상태 코드 800)');
    expect(count(cell, 'own_unknown_x')).toBe(1);
  });

  it('라벨이 코드 그대로 오는 경우(?? errorClass 대체값)도 코드를 한 번만 보인다', () => {
    const cell = failureCell(failure({ errorLabel: 'own_unknown_x' }));
    expect(cell).toBe('기타 오류 (코드 own_unknown_x)');
    expect(count(cell, 'own_unknown_x')).toBe(1);
  });

  it('아는 코드는 라벨 + (코드 x) 로 이전과 같게 보인다', () => {
    const cell = failureCell(
      failure({ errorClass: 'all_rows_rejected', errorLabel: '응답 행을 모두 해석하지 못함' }),
    );
    expect(cell).toBe('응답 행을 모두 해석하지 못함 (코드 all_rows_rejected)');
  });

  it('아는 코드 + 상태 코드는 (코드 x, 상태 코드 NNN) 으로 보인다', () => {
    const cell = failureCell(
      failure({
        errorClass: 'dart_db_error',
        errorLabel: 'OpenDART 비표준 서버 오류 (요청 거부)',
        dartStatus: '800',
      }),
    );
    expect(cell).toBe('OpenDART 비표준 서버 오류 (요청 거부) (코드 dart_db_error, 상태 코드 800)');
  });

  it('라벨에 상태 코드가 이미 있으면 상태 코드를 중복해서 붙이지 않는다', () => {
    const cell = failureCell(
      failure({
        errorClass: 'dart_020',
        errorLabel: 'OpenDART 오류 (상태 코드 020)',
        dartStatus: '020',
      }),
    );
    expect(cell).toBe('OpenDART 오류 (상태 코드 020) (코드 dart_020)');
    expect(count(cell, '020')).toBe(2);
  });
});
