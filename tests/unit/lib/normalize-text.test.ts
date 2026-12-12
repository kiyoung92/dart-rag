// P2-M3-15: normalizeText 는 web 도 쓰도록 src/lib 로 옮겼다. 동작은 그대로이고 core/documents 의 재내보내기는 같은 함수다.
import { describe, expect, it } from 'vitest';
import { normalizeText as fromDocuments } from '@/core/documents/normalize';
import { normalizeText } from '@/lib/normalize-text';

describe('normalizeText (src/lib)', () => {
  it('core/documents/normalize 의 재내보내기는 같은 함수다 (동일 참조)', () => {
    expect(fromDocuments).toBe(normalizeText);
  });

  it('앞뒤 공백을 지우고 연속 공백류(탭·줄바꿈·NBSP·전각 공백·폭 없는 공백·BOM)를 한 칸으로 합친다', () => {
    expect(normalizeText('  가\t나\n\n다 라　마​바﻿사  ')).toBe('가 나 다 라 마 바 사');
  });

  it('공백만 있거나 빈 문자열은 빈 문자열이 된다', () => {
    expect(normalizeText('')).toBe('');
    expect(normalizeText(' \t\n　  ')).toBe('');
  });

  it('C0/C1 제어 문자는 공백으로 바뀌어 합쳐진다 (질문 입력 정리)', () => {
    expect(normalizeText('가\u0000나\u0007다\u007f라\u0085마')).toBe('가 나 다 라 마');
    expect(normalizeText('\u0000\u0001\u0002')).toBe('');
  });

  it('NFC 로 정규화한다 (자모 분리 입력 → 완성형)', () => {
    const nfd = '한글'.normalize('NFD');
    expect(nfd).not.toBe('한글');
    expect(normalizeText(nfd)).toBe('한글');
  });

  it('멱등이다 (두 번 적용해도 같다)', () => {
    const once = normalizeText(' 가\t\u0001나 ');
    expect(normalizeText(once)).toBe(once);
  });

  it('본문의 일반 문장부호·숫자·영문은 그대로 둔다', () => {
    expect(normalizeText('매출은 35,000억 원(12.5%)인가요?')).toBe(
      '매출은 35,000억 원(12.5%)인가요?',
    );
  });
});
