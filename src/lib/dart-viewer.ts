// DART 원문 뷰어 URL (순수 함수, 웹·워커 공용).
// 템플릿(env DART_VIEWER_URL_TEMPLATE)은 https 이며 {rcept_no} 자리표시자를 포함하도록 env 에서 검증된다.
// G11 확인: https://dart.fss.or.kr/dsaf001/main.do?rcpNo=<rcept_no>

/** 템플릿의 {rcept_no} 자리에 URL 인코딩한 접수번호를 넣는다 */
export function dartViewerUrl(template: string, rceptNo: string): string {
  return template.replace('{rcept_no}', encodeURIComponent(rceptNo));
}
