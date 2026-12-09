// 원문 뷰어 표시 구간 계산 (순수 함수, M6 — ADR-046 P7-C / ADR-050).
// 긴 파일은 기준 문단(인용 문단, 없으면 첫 문단)을 반드시 포함하고, 뒤 1개 → 앞 1개 순서로 번갈아 넓히며
// 문단 수·글자 수 상한을 넘기 직전에 멈춘다. 한쪽이 끝나면 다른 쪽으로만 넓힌다.
// 'server-only' 를 import 하지 않아 단위 테스트에서 바로 쓸 수 있다.

export interface ParagraphWindowCaps {
  /** 최대 문단 수 (1 이상) */
  maxParagraphs: number;
  /** 최대 글자 수 (기준 문단 하나가 이보다 길어도 기준 문단은 포함한다) */
  maxChars: number;
}

/** 포함 구간 [lo, hi] (배열 인덱스, 양 끝 포함). 문단이 없으면 { lo: 0, hi: -1 } */
export interface ParagraphWindow {
  lo: number;
  hi: number;
}

/**
 * lengths: 파일의 문단별 글자 수 (seq 순). anchor: 반드시 포함할 문단 인덱스 (범위 밖이면 0 으로 본다).
 * 전체가 상한 안이면 전체 구간을 돌려준다.
 */
export function computeParagraphWindow(
  lengths: readonly number[],
  anchor: number,
  caps: ParagraphWindowCaps,
): ParagraphWindow {
  const n = lengths.length;
  if (n === 0) return { lo: 0, hi: -1 };
  const a = Number.isInteger(anchor) && anchor >= 0 && anchor < n ? anchor : 0;
  const maxParagraphs = Math.max(1, Math.floor(caps.maxParagraphs));
  const len = (i: number) => Math.max(0, lengths[i] ?? 0);

  let lo = a;
  let hi = a;
  let count = 1;
  let chars = len(a);
  // 뒤쪽부터 번갈아 넓힌다. 한쪽에서 상한에 걸리면 그 방향은 닫는다 (구간이 연속이어야 하므로)
  let afterOpen = hi + 1 < n;
  let beforeOpen = lo - 1 >= 0;
  let turnAfter = true;
  while ((afterOpen || beforeOpen) && count < maxParagraphs) {
    const useAfter: boolean = afterOpen && (turnAfter || !beforeOpen);
    const idx = useAfter ? hi + 1 : lo - 1;
    if (chars + len(idx) > caps.maxChars) {
      if (useAfter) afterOpen = false;
      else beforeOpen = false;
    } else {
      chars += len(idx);
      count += 1;
      if (useAfter) {
        hi = idx;
        afterOpen = hi + 1 < n;
      } else {
        lo = idx;
        beforeOpen = lo - 1 >= 0;
      }
    }
    turnAfter = !useAfter;
  }
  return { lo, hi };
}
