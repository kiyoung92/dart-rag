// Slack 메시지 형식 (순수 함수, M4 D1).
// 내용: 회사명, 카테고리 라벨, 정정 표시, 보고서명(+ 상세), 접수일, DART 원문 링크, 앱 공시 상세 링크.
// 역할·요약·제출인은 넣지 않는다. 페이로드는 text(mrkdwn) 하나와 미리보기 끄기만 쓴다 (blocks 없음).
// - 모든 텍스트 필드는 escapeMrkdwn 으로 & < > 를 이스케이프하고 제어 문자·줄바꿈을 공백으로 바꾼다
//   (공시 원문 텍스트가 Slack 링크·멘션(<!channel> 등)으로 해석되지 않도록, AC31)
// - URL 은 검증된 템플릿·APP_BASE_URL·14자리 접수번호로만 만들며 <url|라벨> 안에만 넣는다

import { categoryLabel } from '../../lib/categories';
import { dartViewerUrl } from '../../lib/dart-viewer';

const RCEPT_NO_RE = /^[0-9]{14}$/;

/** Slack mrkdwn 제어 문자 이스케이프 + 제어 문자·줄바꿈을 공백으로 정리 */
export function escapeMrkdwn(value: string): string {
  return value
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** <url|라벨> 링크 안에서 구분자로 해석되는 문자를 퍼센트 인코딩한다 (검증된 URL 에 대한 방어) */
function safeLinkUrl(url: string): string {
  return url.replace(/[|<>\s]/g, (ch) => encodeURIComponent(ch));
}

export interface SlackMessageInput {
  rceptNo: string;
  /** 표시용 회사명 (마스터 우선, 없으면 공시 수집 시점 값) */
  corpName: string;
  /** 카테고리 키 */
  category: string;
  /** 정규화된 보고서명 (접두 포함) */
  reportNm: string;
  reportNmDetail: string | null;
  isAmendment: boolean;
  /** KST 'YYYY-MM-DD' */
  rceptDt: string;
  /** env APP_BASE_URL */
  appBaseUrl: string;
  /** env DART_VIEWER_URL_TEMPLATE */
  dartViewerTemplate: string;
}

export interface SlackMessagePayload {
  text: string;
  unfurl_links: false;
  unfurl_media: false;
}

/** 앱의 공시 상세 URL ({APP_BASE_URL}/filings/{rceptNo}) */
export function filingDetailUrl(appBaseUrl: string, rceptNo: string): string {
  return `${appBaseUrl.replace(/\/+$/, '')}/filings/${rceptNo}`;
}

/** 알림 1건의 Slack 메시지. 접수번호가 14자리 숫자가 아니면 RangeError */
export function buildSlackMessage(input: SlackMessageInput): SlackMessagePayload {
  if (!RCEPT_NO_RE.test(input.rceptNo)) {
    throw new RangeError('rcept_no 는 14자리 숫자여야 합니다.');
  }
  const corpName = escapeMrkdwn(input.corpName) || input.rceptNo;
  const header = `*${corpName}* · ${escapeMrkdwn(categoryLabel(input.category))}${
    input.isAmendment ? ' · [정정]' : ''
  }`;
  const detail = input.reportNmDetail ? escapeMrkdwn(input.reportNmDetail) : '';
  const title = detail ? `${escapeMrkdwn(input.reportNm)} ${detail}` : escapeMrkdwn(input.reportNm);
  const viewer = safeLinkUrl(dartViewerUrl(input.dartViewerTemplate, input.rceptNo));
  const app = safeLinkUrl(filingDetailUrl(input.appBaseUrl, input.rceptNo));
  const footer = `접수일 ${escapeMrkdwn(input.rceptDt)}  ·  <${viewer}|DART 원문>  ·  <${app}|상세 보기>`;
  return { text: `${header}\n${title}\n${footer}`, unfurl_links: false, unfurl_media: false };
}
