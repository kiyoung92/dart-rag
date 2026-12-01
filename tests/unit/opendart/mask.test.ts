// OpenDART 인증키 마스킹 유틸 (AC30): maskDartUrl, keyFingerprint, safeDartMessage, 응답 본문 파서
import { afterEach, describe, expect, it } from 'vitest';
import { isZipBytes, parseDartStatusBody } from '@/core/opendart/client';
import { keyFingerprint, maskDartUrl, safeDartMessage } from '@/core/opendart/mask';
import { MASK, clearRegisteredSecrets, registerSecret } from '@/core/shared/logger';

const KEY = 'exampleDartApiKey00000000000000000000000';

afterEach(() => clearRegisteredSecrets());

describe('maskDartUrl', () => {
  it('crtfc_key 값을 *** 로 바꾸고 다른 파라미터는 유지한다', () => {
    const out = maskDartUrl(
      `https://opendart.fss.or.kr/api/list.json?crtfc_key=${KEY}&corp_code=00126380&bgn_de=20260101`,
    );
    expect(out).not.toContain(KEY);
    expect(out).toContain('crtfc_key=***');
    expect(out).toContain('corp_code=00126380');
    expect(out).toContain('bgn_de=20260101');
  });

  it('URL 객체와 crtfc_key 가 첫 파라미터가 아닌 경우도 가린다', () => {
    const out = maskDartUrl(
      new URL(
        `https://opendart.fss.or.kr/api/document.xml?rcept_no=20260101000001&crtfc_key=${KEY}`,
      ),
    );
    expect(out).not.toContain(KEY);
    expect(out).toContain('rcept_no=20260101000001');
  });

  it('파싱할 수 없는 문자열이어도 패턴으로 가린다', () => {
    const out = maskDartUrl(`/api/list.json?crtfc_key=${KEY}&x=1`);
    expect(out).not.toContain(KEY);
    expect(out).toContain(`crtfc_key=${MASK}`);
  });

  it('crtfc_key 가 없는 URL 은 그대로 둔다', () => {
    const url = 'https://opendart.fss.or.kr/api/list.json?corp_code=00126380';
    expect(maskDartUrl(url)).toBe(url);
  });
});

describe('keyFingerprint', () => {
  it('sha256 앞 8 hex 이며 키 원문을 포함하지 않는다', () => {
    const fp = keyFingerprint(KEY);
    expect(fp).toMatch(/^[0-9a-f]{8}$/);
    expect(fp).toBe(keyFingerprint(KEY));
    expect(KEY.toLowerCase()).not.toContain(fp);
    expect(keyFingerprint(`${KEY}x`)).not.toBe(fp);
  });
});

describe('safeDartMessage', () => {
  it('문자열이 아니면 빈 문자열', () => {
    expect(safeDartMessage(undefined)).toBe('');
    expect(safeDartMessage(42)).toBe('');
    expect(safeDartMessage(null)).toBe('');
  });

  it('메시지 속 crtfc_key 와 등록된 키 원문을 가린다', () => {
    registerSecret(KEY);
    const out = safeDartMessage(`  등록되지 않은 키 ${KEY} (crtfc_key=${KEY}&a=1)  `);
    expect(out).not.toContain(KEY);
    expect(out).toContain(MASK);
  });

  it('300자로 자른다', () => {
    expect(safeDartMessage('가'.repeat(1000))).toHaveLength(300);
  });
});

describe('parseDartStatusBody', () => {
  const enc = (s: string) => new TextEncoder().encode(s);

  it('JSON status/message 를 읽는다', () => {
    const r = parseDartStatusBody(
      enc(JSON.stringify({ status: '013', message: '조회된 데이타가 없습니다.' })),
    );
    expect(r).toMatchObject({ status: '013', message: '조회된 데이타가 없습니다.' });
    expect(r?.json).toMatchObject({ status: '013' });
  });

  it('XML 오류 본문(document.xml 형식)도 읽는다', () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?><result><status>014</status><message>파일이 존재하지 않습니다.</message></result>';
    const r = parseDartStatusBody(enc(xml));
    expect(r).toMatchObject({ status: '014', message: '파일이 존재하지 않습니다.', json: null });
  });

  it('BOM 이 붙어 있어도 읽는다', () => {
    const r = parseDartStatusBody(enc('﻿{"status":"000","message":"정상"}'));
    expect(r?.status).toBe('000');
  });

  it('status 가 3자리 숫자가 아니거나 해석 불가하면 null', () => {
    expect(parseDartStatusBody(enc('{"status":"ok"}'))).toBeNull();
    expect(parseDartStatusBody(enc('<html>Bad gateway</html>'))).toBeNull();
    expect(parseDartStatusBody(enc(''))).toBeNull();
  });

  it('메시지에 섞인 인증키는 가려서 돌려준다', () => {
    const r = parseDartStatusBody(
      enc(JSON.stringify({ status: '010', message: `bad crtfc_key=${KEY}` })),
    );
    expect(r?.message).not.toContain(KEY);
  });
});

describe('isZipBytes', () => {
  it('PK\\x03\\x04 매직만 ZIP 으로 본다', () => {
    expect(isZipBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0]))).toBe(true);
    expect(isZipBytes(new Uint8Array([0x50, 0x4b, 0x05, 0x06]))).toBe(false);
    expect(isZipBytes(new TextEncoder().encode('<result>'))).toBe(false);
    expect(isZipBytes(new Uint8Array([0x50, 0x4b]))).toBe(false);
  });
});
