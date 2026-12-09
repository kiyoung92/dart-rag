// M5-6/M5-15: normalizeText — 추출기와 인용 검증기가 공유하는 정규화
import { describe, expect, it } from 'vitest';
import { normalizeText } from '@/core/documents/normalize';

describe('normalizeText', () => {
  it('공백류(탭·개행·NBSP·전각 공백·폭 없는 공백·BOM)를 한 칸으로 합치고 앞뒤를 자른다', () => {
    expect(normalizeText('  가\t나\n\n다 라　마​바﻿사  ')).toBe('가 나 다 라 마 바 사');
  });

  it('제어 문자(C0/C1/DEL/NUL)는 공백으로 바꾼다', () => {
    expect(normalizeText('가\u0000나\u0007다\u007f라\u0085마')).toBe('가 나 다 라 마');
  });

  it('NFC 로 정규화한다 (NFD 한글 자모 → 완성형)', () => {
    const nfd = '한글'.normalize('NFD');
    expect(nfd).not.toBe('한글');
    expect(normalizeText(nfd)).toBe('한글');
  });

  it('빈 문자열·공백만 있는 문자열은 빈 문자열', () => {
    expect(normalizeText('')).toBe('');
    expect(normalizeText(' \n\t　​ ')).toBe('');
  });

  it('멱등이다', () => {
    const once = normalizeText(' a  b\u0000c ');
    expect(normalizeText(once)).toBe(once);
  });

  it('일반 구두점·숫자·기호는 그대로 둔다', () => {
    expect(normalizeText('발행가액: 5,000원 (액면가 100원) | 비고')).toBe(
      '발행가액: 5,000원 (액면가 100원) | 비고',
    );
  });
});
