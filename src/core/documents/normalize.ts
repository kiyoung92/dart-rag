// 문단·인용 텍스트 정규화 (워커 전용, 추출기와 인용 검증기가 공유한다).
// - NFC 정규화
// - 제어 문자(C0/C1, 공백류 제외)를 공백으로 바꾼다
// - 공백류(\s, NBSP U+00A0, 전각 공백 U+3000, 폭 없는 공백 U+200B–U+200D, BOM U+FEFF)를 한 칸으로 합친다
// - 앞뒤 공백 제거
// 저장되는 문단 텍스트가 이미 정규화되어 있으므로 인용 오프셋은 저장 텍스트에 그대로 대응한다.

// eslint 의 no-control-regex 를 피하려고 RegExp 생성자로 만든다 (C0: U+0000–U+001F, DEL, C1: U+0080–U+009F)
const CONTROL_RE = new RegExp('[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F]', 'g');
const SPACE_RE = /[\s 　​-‍﻿]+/g;

export function normalizeText(input: string): string {
  return input.normalize('NFC').replace(CONTROL_RE, ' ').replace(SPACE_RE, ' ').trim();
}
