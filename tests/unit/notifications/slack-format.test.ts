// M4-6 (AC31, D1): Slack 메시지 형식 — 순수 함수
// 회사명·카테고리 라벨·보고서명·접수일·정정 표시·DART 링크·앱 상세 링크가 들어가고, 역할·요약·제출인은 없다.
// & < > 이스케이프, 제어 문자 정리, 링크 구분자 인코딩, 접수번호 검증.
import { describe, expect, it } from 'vitest';
import {
  buildSlackMessage,
  escapeMrkdwn,
  filingDetailUrl,
  type SlackMessageInput,
} from '@/core/notifications/slack-format';

const TEMPLATE = 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo={rcept_no}';
const BASE: SlackMessageInput = {
  rceptNo: '20260302000123',
  corpName: '엘앤에프',
  category: 'rights_offering',
  reportNm: '주요사항보고서(유상증자결정)',
  reportNmDetail: null,
  isAmendment: false,
  rceptDt: '2026-03-02',
  appBaseUrl: 'https://app.example.test',
  dartViewerTemplate: TEMPLATE,
};
const build = (over: Partial<SlackMessageInput> = {}) => buildSlackMessage({ ...BASE, ...over });

describe('buildSlackMessage: 내용 (D1)', () => {
  it('3줄 구성: 헤더(회사·카테고리) / 보고서명 / 접수일·DART 원문·상세 보기 링크', () => {
    const { text } = build();
    expect(text.split('\n')).toEqual([
      '*엘앤에프* · 유상증자',
      '주요사항보고서(유상증자결정)',
      '접수일 2026-03-02  ·  <https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260302000123|DART 원문>  ·  <https://app.example.test/filings/20260302000123|상세 보기>',
    ]);
  });

  it('페이로드는 text 하나와 미리보기 끄기(unfurl_links/unfurl_media=false)뿐이다 (blocks 없음)', () => {
    const payload = build();
    expect(Object.keys(payload).sort()).toEqual(['text', 'unfurl_links', 'unfurl_media']);
    expect(payload.unfurl_links).toBe(false);
    expect(payload.unfurl_media).toBe(false);
  });

  it('정정 공시는 헤더에 " · [정정]" 이 붙고, 아니면 붙지 않는다', () => {
    expect(build({ isAmendment: true }).text.split('\n')[0]).toBe('*엘앤에프* · 유상증자 · [정정]');
    expect(build({ isAmendment: false }).text).not.toContain('[정정]');
  });

  it('보고서명 상세(reportNmDetail)는 보고서명 뒤에 공백으로 이어 붙는다', () => {
    const { text } = build({ reportNmDetail: '(정정 안내)' });
    expect(text.split('\n')[1]).toBe('주요사항보고서(유상증자결정) (정정 안내)');
  });

  it('카테고리 라벨은 한국어 표시명이고 알 수 없는 키는 "기타"', () => {
    expect(build({ category: 'large_holding' }).text.split('\n')[0]).toContain('5% 대량보유');
    expect(build({ category: 'no_such_category' }).text.split('\n')[0]).toBe('*엘앤에프* · 기타');
  });

  it('역할·LLM 요약·제출인은 메시지에 없다 (D1)', () => {
    const { text } = build();
    expect(text).not.toMatch(/요약|summary|제출인|flr|역할|role/i);
  });

  it('APP_BASE_URL 끝의 슬래시는 중복되지 않는다', () => {
    expect(filingDetailUrl('https://app.example.test/', '20260302000123')).toBe(
      'https://app.example.test/filings/20260302000123',
    );
    expect(filingDetailUrl('https://app.example.test///', '20260302000123')).toBe(
      'https://app.example.test/filings/20260302000123',
    );
    expect(build({ appBaseUrl: 'http://localhost:3000/' }).text).toContain(
      '<http://localhost:3000/filings/20260302000123|상세 보기>',
    );
  });
});

describe('이스케이프와 정리 (AC31)', () => {
  it('& < > 는 HTML 엔티티로 바뀐다 (& 를 먼저 처리해 이중 변환하지 않는다)', () => {
    expect(escapeMrkdwn('a & b < c > d')).toBe('a &amp; b &lt; c &gt; d');
    expect(escapeMrkdwn('&lt;')).toBe('&amp;lt;');
  });

  it('제어 문자·줄바꿈·탭은 공백으로, 연속 공백은 하나로, 양끝은 다듬는다', () => {
    expect(escapeMrkdwn('  a\nb\t\tc\u0000d  \r\n e ')).toBe('a b c d e');
  });

  it('<script> 보고서명은 이스케이프된 리터럴 텍스트로만 나온다 (스크립트·링크로 해석될 문자 없음)', () => {
    const { text } = build({ reportNm: '<script>alert(1)</script>' });
    const title = text.split('\n')[1]!;
    expect(title).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(title).not.toContain('<');
    expect(title).not.toContain('>');
  });

  it('Slack 멘션·링크 문법(<!channel>, <@U1>, <url|x>)을 회사명·보고서명·상세에 넣어도 해석되지 않는다', () => {
    const { text } = build({
      corpName: '<!channel> 회사',
      reportNm: '<@U123> 보고 <https://evil.example|클릭>',
      reportNmDetail: '<!here>',
    });
    const [header, title] = text.split('\n') as [string, string, string];
    for (const line of [header, title]) {
      expect(line).not.toMatch(/<[!@h]/);
    }
    expect(header).toBe('*&lt;!channel&gt; 회사* · 유상증자');
    expect(title).toContain('&lt;@U123&gt;');
    expect(title).toContain('&lt;https://evil.example|클릭&gt;');
    expect(title.endsWith('&lt;!here&gt;')).toBe(true);
  });

  it('줄바꿈이 섞인 보고서명으로 메시지 줄 구조(3줄)를 깨뜨릴 수 없다', () => {
    const { text } = build({
      reportNm: '가\n접수일 1999-01-01  ·  <https://evil.example|DART 원문>',
    });
    expect(text.split('\n')).toHaveLength(3);
    // 가짜 링크의 꺾쇠가 이스케이프되어 링크가 되지 않는다
    expect(text.split('\n')[1]).toContain('&lt;https://evil.example|DART 원문&gt;');
  });

  it('접수일 필드도 이스케이프된다', () => {
    expect(build({ rceptDt: '<b>' }).text).toContain('접수일 &lt;b&gt;');
  });

  it('회사명이 비면 접수번호로 대신한다', () => {
    expect(build({ corpName: '  \n ' }).text.split('\n')[0]).toBe('*20260302000123* · 유상증자');
  });
});

describe('링크 URL 방어', () => {
  it('URL 안의 | < > 공백은 퍼센트 인코딩되어 <url|라벨> 구분자를 깨뜨릴 수 없다', () => {
    const { text } = build({
      appBaseUrl: 'https://app.example.test/a|b c<d>',
      dartViewerTemplate: 'https://v.example.test/x|y?no={rcept_no}&q=<1> 2',
    });
    const footer = text.split('\n')[2]!;
    expect(footer).toContain(
      '<https://v.example.test/x%7Cy?no=20260302000123&q=%3C1%3E%202|DART 원문>',
    );
    expect(footer).toContain(
      '<https://app.example.test/a%7Cb%20c%3Cd%3E/filings/20260302000123|상세 보기>',
    );
    // 라벨 구분자 | 는 링크당 정확히 1개
    expect(footer.match(/\|/g)).toHaveLength(2);
  });

  it('접수번호는 14자리 숫자여야 하고 아니면 RangeError (링크 주입 방지)', () => {
    for (const bad of [
      '',
      '2026030200012',
      '202603020001234',
      '2026030200012a',
      '<b>2026030200',
      ' 20260302000123',
    ]) {
      expect(() => build({ rceptNo: bad }), bad).toThrow(RangeError);
    }
  });
});
