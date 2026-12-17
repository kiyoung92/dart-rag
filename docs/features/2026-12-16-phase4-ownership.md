# Phase 4 지분/주주 변동 추적

최종 수정: 2026-12-17

## 개요

상태: 완료 — 구현·검증 기준 (2026-12-17: P4-M3 이슈 #117 "차트·CSV·링크·골든 평가·하드닝"을 구현·검증·리뷰까지 마쳐 Phase 4(P4-M0~M3)가 완료됐고 병합됐다. 브랜치 `feature/117-p4m3-ownership-finish`: feature `a5be9ce` → develop 스쿼시 `cff6284`(PR #118, `Refs #117`) → main `29b5b7e`(PR #119, `Closes #117`). 2회차 델타 최종 재검토는 code `No blocking findings`, DB `No DB blockers`였고 푸시 전 보안 검사는 `No security blockers`였다. Phase 4 이후의 이월 정리와 로컬 배포는 이슈 #120([기능 기록](2026-12-17-local-docker-deploy.md))이다. 대체됨 (2026-12-17): ~~커밋 전 스테이징 상태이며 커밋·PR 해시와 2회차 델타 최종 재검토는 병합 후 기록~~ 기록 완료. 아래 "P4-M3 구현 계획·구현 내역"·"검증 이력 6회차"·"인수 기준 상태 (P4-M3)" 참고. 이슈 #114 P4-M2는 병합됐다(feature `e94cd71` → develop `100d3a9` PR #115 → main `a3c13f2` PR #116). 대체됨 (2026-12-17): ~~이슈 #114 커밋·병합 전~~ 병합됨. 이전 상태: 진행 중 (2026-12-17: P4-M2 이슈 #114 "읽기 모델과 화면"은 구현·검증·리뷰를 마쳤고 커밋·병합 전이다. 브랜치 `feature/114-p4m2-ownership-screens`, 커밋·PR 해시와 최종 재검토는 병합 후 기록. 아래 "P4-M2 구현 계획·구현 내역"·"검증 이력 5회차" 참고. 대체됨 (2026-12-17): ~~P4-M1 이슈 #111 "지분 적재"는 구현·검증을 마쳤고 병합 전이다~~ 병합됨(feature `963984d` → develop `64552c1` PR #112 → main `911db05` PR #113). 이하 이전 상태: P4-M0 스파이크 이슈 #105 완료·병합됨. 브랜치 `feature/105-p4m0-ownership-spike`. 대체됨 (2026-12-16): ~~병합 대기~~ 병합됨(feature `75f777f` → develop `0f594b6` PR #106 → main `8b51da1` PR #107). D11-a 이슈 #108(`/compare/statements` 선택기·폼 통합)은 구현·검증을 마쳤고 병합 후 기록 대기. 이슈 #102 계획 문서는 병합됨. 아래 "D3 조정"과 "구현 내역" 참고. 이하 원 계획 상태: 이슈 #102 "Phase 4 계획", 브랜치 `feature/102-phase4-plan`, develop `43ba343`에서 분기. 2026-12-16 product-analyst 분석 뒤 사용자가 결정 D1–D11을 모두 권장안으로 승인했다. 구현은 시작하지 않았고 다음은 P4-M0 스파이크다.)

관심 회사(최대 11곳)마다 누가 회사를 보유하고 있고 그 구성이 어떻게 바뀌는지 숫자로 보여 준다. 대상은 5% 대량보유자의 진입·이탈, 최대주주와 특수관계인 지분율의 변화, 주식의 총수다. 숫자마다 출처 공시로 이동할 수 있게 하며, 방문자는 외부 호출이나 작업을 일으키지 않는다.

관련 문서: [Phase 3 기능 기록](2026-12-15-phase3-peer-comparison.md)(형식과 재사용 규칙의 원형), [의사결정 기록](../DECISIONS.md)([ADR-115](../DECISIONS.md)), [요구사항](../REQUIREMENTS.md), [프로젝트 현황](../PROJECT_STATUS.md)

### 문제 정의와 목표

- 문제: 현재 앱은 5% 대량보유(`large_holding`)와 임원·주요주주 소유보고(`insider_ownership`) 공시를 피드·알림 행과 제출인 이름(`flr_nm`)으로만 보여 준다. 지분율·증감·시계열을 보려면 공시를 하나씩 열어야 한다. 공시 테이블은 약 90일 백필과 회사 추가 이후 폴링분만 가지므로 이력 원천이 될 수 없다.
- 사용자 목표: (1) 관심 회사별 최신 지분 구조(최대주주 그룹, 5% 이상 보유자, 주식 수)를 본다. (2) 변동 이력을 표와 추세 차트 1개로 본다. (3) 모든 숫자를 출처 DART 공시로 추적한다. (4) 한 개요 화면에서 최근 변화를 빨리 찾는다. (5) 표를 CSV로 가져간다.
- 결과: 공개 읽기 전용 지분 화면(`/ownership`, `/ownership/{corpCode}`). 워커 전용·원장 기록·소프트 상한 적용 OpenDART DS004/DS002 적재로 채우고 값마다 출처 링크를 둔다.

## 요구사항

### 제품 결정 D1–D11 (사용자 확정 2026-12-16, 모두 권장안)

근거는 [ADR-115](../DECISIONS.md)에도 기록했다.

| ID  | 주제                | 선택                                                                                                                                                                                                                      | 선택 이유 / 검토한 대안                                                                                                                                                       |
| --- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | 대상 회사           | A: 활성 관심 회사만. 관심 회사에서 빼도 데이터는 유지하고 갱신만 멈춘다                                                                                                                                                   | 알림 모델·페르소나와 일치하고 호출 예산이 예측 가능하다(초기 약 176회). 대안: B 임의 상장사 관리자 조회, C 전체 상장사 일괄(초기 약 64,000회, 며칠 소요)                        |
| D2  | 출처                | C: 대량보유 상황보고(`majorstock`), 최대주주 현황(`hyslrSttus`), 최대주주 변동현황(`hyslrChgSttus`), 주식의 총수(`stockTotqySttus`). 임원·주요주주 소유보고, 자기주식, 소액주주는 제외. 스파이크에서 쓸 수 없다고 확인된 출처는 뺀다 | 핵심 질문 셋(5% 보유자 변동, 최대주주 그룹 지분율, 주식 수 분모)을 가볍게 덮는다. 대안: A DS004만, B DS002만, D C + `elestock`·`mrhlSttus`·`tesstkAcqsDspsSttus`(대용량·개인 이름 데이터) |
| D3  | 이력 깊이           | A: 정기보고서는 최근 5개 사업연도의 사업보고서(`reprt_code` 11011), 대량보유는 응답이 주는 전체 이력(대체됨 (2026-12-16, 아래 "D3 조정"): `majorstock`은 약 2년만 준다). 스키마에 보고서 코드를 보관해 반기·분기로 확장할 여지를 둔다                                                         | Phase 3(`FIN_BULK_YEARS`)와 같다. 대안: B 최근 반기·분기 추가, C 2015년 이후, D 3년                                                                                           |
| D4  | 주주 이름           | B: 공백·전각/반각·'(주)'↔'주식회사'만 결정적으로 정규화한다. 다른 이름을 같은 주주로 합치지 않고 원래 이름을 항상 보여 준다                                                                                                 | 형식 차이로 인한 분리만 막고 정체성을 만들어 내지 않는다. 동명이인은 알려진 한계. 대안: A 정확 문자열, C 관리자 별칭 표, D LLM 매칭                                            |
| D5  | 화면                | C(차트 1개 포함): 관심 회사 개요 `/ownership`, 회사별 상세 `/ownership/{corpCode}`(표 + 최대주주 지분율 SVG 추세 차트 1개)                                                                                                  | 개요가 "내 회사들에서 무엇이 바뀌었나"에 답한다. 차트는 P3-M4 SVG 방식을 재사용한다. 대안: A 표만, D 회사 간 비교 화면(비교 가능성이 약하고 범위만 늘어남)                       |
| D6  | 알림 연동           | A: 분류·대량보유 토글·Slack은 바꾸지 않는다. 공시 상세와 알림에서 지분 화면으로 링크만 추가한다                                                                                                                             | 알림 의미는 ADR-033으로 정해졌고 M4/M5에서 검증되었다. 대안: B 공시 상세에 구조화 5% 데이터 표시(`rcept_no` 조인 확인 뒤 후속), C 새 알림 범주·임계값(`CLASSIFIER_VERSION` 상승), D 별도 토글 |
| D7  | 갱신                | B: 매주 갱신, 관리자 '지금 갱신'(큐 등록만), 새 대량보유·정기보고서 공시를 감지하면 다음 주기에 한 번 갱신한다(폴링 트랜잭션에는 훅을 넣지 않음)                                                                             | 새 공시 후 한 스윕 안에 갱신되고 추가 비용이 거의 없으며 Phase 1 영속화를 건드리지 않는다. 대안: A 주 1회 + 수동, C 일간, D 수동만                                              |
| D8  | LLM                 | A: 사용하지 않는다                                                                                                                                                                                                        | 가치는 정확한 숫자이며 GPU 부하·환각 위험이 없다(Phase 3 D11과 같다). 대안: B AI 해설, C Q&A 연동                                                                              |
| D9  | 내보내기            | B: 회사별 CSV(ADR-108 규칙 재사용)                                                                                                                                                                                         | 비용이 낮고 같은 작성기를 쓴다. 대안: A 없음, C XLSX(새 의존성, ADR-008)                                                                                                      |
| D10 | 공개 범위           | A: DART와 같이 모든 주주 이름을 공개 화면에 표시한다                                                                                                                                                                       | DART에 이미 공개된 데이터이고 `flr_nm`도 이미 공개다. 대안: B 개인 이름은 관리자만(개인·기관 구분 분류기가 필요)                                                              |
| D11 | Phase 3 이월 항목   | (a) `/compare/statements` 회사 선택기·폼 중복은 Phase 4 UI 전에 별도의 작은 이슈로 처리, (b) `rcept_no` 스키마 변경(H6)은 보류, (c) 워커 루프 스모크 테스트는 P4-M1에서 공용으로 만든다                                      | (a) 무관한 UX 결정이라 Phase 4 리뷰를 흐리지 않는다. (b) Phase 4는 `fin_*`를 건드리지 않고 마이그레이션 두 개를 묶으면 리뷰 위험이 커진다. (c) 워커 루프 재사용 시점에 맞는다 |

안전 가정(분석가 분류 "가정해도 안전"): 공개 읽기 전용·변경은 관리자 전용·큐 등록만, `ResultDialog`, 인라인 빈 상태(ADR-029), `router.refresh()` 폴링(ADR-072), 한국어 UI·KST, "출처: 금융감독원 DART", 서버 렌더 SVG(차트 라이브러리 없음), TypeScript만(Python 없음), 새 프로덕션 의존성 없음. 서로 다른 출처·기준의 지분율 계열은 하나의 계열로 그리거나 합산하지 않는다(P4-15, 정확성 규칙).

### 범위

- P4-M0 스파이크(호출 상한 있음, 제품 코드 없음): 엔드포인트·파라미터·필드·상태 코드, 이력 깊이, 응답 크기, 정정 동작, G8/G9 확인.
- 선택한 출처(D2)의 워커 전용 OpenDART 클라이언트. 모든 호출은 기존 가드(중단 + 소프트 상한)를 거치고 HTTP 시도마다 `api_call_ledger` 행 1개를 쓴다. 새 원장 목적을 `SOFT_CAP_PURPOSES`(`src/core/opendart/guard.ts`)에 추가한다.
- 출처 정보(`corp_code`, 출처 엔드포인트, `rcept_no`, 기간 키)와 정확한 정수 주식 수·정확한 십진 지분율을 저장하는 새 마이그레이션. 사용자 승인과 개발 DB `pg_dump` 백업이 먼저다(CLAUDE.md).
- 큐 작업, 스케줄러 스윕, 갱신 트리거(D7), 관리자 회사별 "지금 갱신" 라우트(큐 등록만, 202/400/404/409), 중복 제거.
- 읽기 모델과 화면: `/ownership`, `/ownership/{corpCode}`(최대주주 표, 5% 보유자 타임라인, 주식 수 이력, SVG 추세 차트 1개), 출처 링크, 인라인 빈 상태, 내비게이션 항목, `/status` 섹션(집계는 공개, 진단은 관리자 전용).
- 회사별 CSV(D9), 공시 상세·알림에서 지분 화면으로 가는 링크(D6).
- 공용 워커 루프 스모크 테스트(D11c).
- 테스트(단위·통합·E2E, axe 1280/375), 로컬 실제 보고서 대조 평가(P2-25/P3-24 방식), README와 문서.

### 비범위

- 전체 상장사 지분 일괄 적재(D1-C).
- 주가·시가총액·외국인 한도·공매도: OpenDART가 제공하지 않는다(ADR-003).
- 회사 간 지배구조 추론(순환출자, 그룹 지도).
- 다른 이름의 주주를 같은 주주로 합치는 일, 외부 개체 식별(D4-C/D).
- 지분 데이터에 대한 LLM 요약·Q&A(D8).
- Phase 1 알림 분류, `CLASSIFIER_VERSION`, Slack 페이로드, 회사별 대량보유 토글 의미 변경(D6-C/D).
- 방문자가 유발하는 OpenDART 호출·작업·LLM 호출(ADR-005/AC27).
- XLSX 내보내기, 저장된 보기, 지분 임계값 알림.
- 임원·주요주주 소유보고(`elestock`), 자기주식(`tesstkAcqsDspsSttus`), 소액주주(`mrhlSttus`), DS005 구조화 주요사항(G7).
- 관심 회사 한도(11)·관심 회사 의미 변경(ADR-033).
- `fin_*`의 `rcept_no` 스키마 변경(H6, D11-b).
- 공개 페이지 전반의 앱 수준 요청 제한(기존 Q5, 프록시/WAF).
- 임의 회사의 관리자 온디맨드 조회(D1-B 후속 후보).

### D3 조정 (사용자 결정 2026-12-16, [ADR-116](../DECISIONS.md))

- `majorstock`은 약 최근 2년(접수일 2024-12-20 이후)만 준다. D2는 그대로(네 엔드포인트 모두 사용 가능).
- "2년 + 이전은 공시 목록만": `majorstock` 행(수치 포함)은 약 2년 창만큼 저장하고 창이 이동해도 지우지 않고 계속 쌓는다. 2년보다 오래된 5% 보고는 `list.json` D001 메타데이터(접수일, 제출인, 보고서 형식, 출처 링크)만 보이고 수치는 보이지 않는다. 장기 추세는 DS002 `hyslrSttus` 연말 값(5개 사업연도, 11011)이다.

### P4-M0 후 인수 기준 조정

- P4-5: 저장 행은 `majorstock`(보고일 키 `rcept_dt`, 형식 `YYYY-MM-DD`)과 DS002(기간 키)를 구분한다. 숫자·날짜 형식 변이(쉼표, `-`, 앞의 `-` 음수, `NN.NN%`, 각주 표시, 날짜 세 형식)는 정확한 값 또는 NULL이며 0이 되지 않는다([ADR-118](../DECISIONS.md)).
- P4-6: DS004 정정 규칙은 `latest-only`로 확정했다(원본은 빠지고 [기재정정]이 나옴, 정정 쌍 1개 근거). 이미 쌓은 원본 행이 정정본으로 대체되는 방식은 P4-M1에서 정한다. DS002는 최신 `rcept_no`.
- P4-7: 호출 공식 = 회사당 최초 14회(`majorstock` 1 + `hyslrSttus` 3 + `hyslrChgSttus` 5 + `stockTotqySttus` 5), 11곳 154회, 여기에 오래된 5% 보고 메타데이터용 `list.json` D001 쪽 호출을 더한다([ADR-117](../DECISIONS.md)). 모의 통합 테스트가 이 값 이하를 단언한다.
- P4-26: 정상 상태 주간 호출은 회사당 `majorstock` 1회 + 새 정기보고서가 `list.json`에 나타났을 때만 보고서당 3회다.
- P4-11/P4-12: 5% 보유자 타임라인은 2년 창 안의 행은 수치를 보이고, 더 오래된 보고는 접수일·제출인·보고서 형식·출처 링크만 보이며 수치 칸은 "—"로 구분한다. 서로 다른 출처 지분율은 합치지 않는다(P4-15).
- P4-3: `reprt_code` 허용 목록 검증과 HTTP 503(결정적, 표준이 아닌 본문) 처리 픽스처를 추가한다.
- P4-23: 최대 이력 픽스처 기준은 회사당 `majorstock` 최대 40행(삼성전자)이며 쌓기로 시간이 지나면 늘어난다.

### 사용자 시나리오

- S1: 지분 적재가 켜져 있고 중단·소프트 상한이 없을 때, 정기 스윕이 돌면 모든 활성 관심 회사에 설정된 출처·기간의 지분 데이터가 저장되고 `/status`가 출처별 마지막 성공 갱신(KST)을 보인다.
- S2: 저장된 데이터가 있는 관심 회사의 `/ownership/{corpCode}`를 방문자나 관리자가 열면 (1) 기간별 최대주주 그룹(보고된 보유자 행, 합계, 기준일) (2) 최신순 5% 보유자 타임라인 (3) 주식 수 이력 (4) 기간·보고서별 출처 링크를 본다.
- S3: 관심 회사가 여럿일 때 `/ownership`을 열면 회사마다 최신 최대주주 그룹 지분율과 기준일, 최근 기간의 5% 보고 건수가 보인다. 데이터가 없는 회사는 인라인 빈 메시지를 보인다.
- S4: 로그인하지 않은 방문자가 어떤 지분 화면(CSV 포함)을 둘러봐도 작업, `api_call_ledger` 행, `llm_call` 행이 생기지 않는다.
- S5: Phase 1 폴링으로 관심 회사의 새 5% 보고나 정기보고서가 들어오면 다음 스윕이 그 회사에 대해 갱신을 정확히 한 번 등록하고, 완료 뒤 상세 화면에 새 보고가 보인다.
- S6: 소프트 상한이나 DART 중단이 갱신 중간에 걸리면 해제 뒤 수동 조치 없이 재개하고 그 실행에서 이미 끝난 항목은 다시 호출하지 않는다.
- S7: 출처가 어떤 기간에 "데이터 없음"(스파이크로 확인, `013` 예상)을 돌려주거나 회사에 5% 보고가 없으면 칸·구획이 "—" 또는 인라인 빈 메시지를 보인다. 0을 보이지 않고 기존 정상 데이터를 덮어쓰지 않는다.
- S8: 보유자가 [기재정정] 보고서를 내면 갱신 뒤 저장 행과 출처 링크가 스파이크로 정한 정정 규칙을 따른다(DS002 기간은 최신 `rcept_no`, ADR-089 패턴. DS004는 확인된 동작).
- S9: 관리자가 관심 회사의 `/ownership/{corpCode}`에서 "지금 갱신"을 누르면 작업이 등록되고(202) `ResultDialog`가 확인하며 대기 라벨과 `router.refresh()` 폴링이 보이고, 작업이 활성인 동안 다시 누르면 409이며 두 번째 작업은 없다.
- S10: 알 수 없거나 형식이 틀린 `corp_code`, 또는 관심 회사도 아니고 데이터도 없는 회사의 URL은 인라인 메시지로 설명한다(5xx 없음, `ResultDialog` 없음).
- S11: 관심 회사에서 빠진 회사의 페이지를 열면 저장된 데이터가 계속 보이고 "이전 관심 회사"로 표시되며 더 이상 자동 갱신하지 않는다.
- S12: 375px 화면이나 키보드만 쓰는 경우 페이지 수준 가로 스크롤이 없고 모든 컨트롤이 키보드로 동작하며 표와 차트에 접근 가능한 텍스트 대체물이 있다.
- S13: CSV 링크를 내려받으면 Excel에서 한글이 깨지지 않고 값이 화면과 정확히 같다(주식 수는 정확한 정수).
- S14: 대량보유 알림 토글이 켜져 있든 꺼져 있든 5% 공시가 들어오면 알림 동작은 Phase 4 이전과 정확히 같다. 공시 상세와 알림 행에는 지분 화면으로 가는 링크만 새로 생긴다.

### 인수 기준

원 분석의 P4-1…P4-27을 사용자 결정에 맞춰 조정했다. 조정 내용: P4-20은 D6-A(링크만)로 바꾸고 B(공시 상세에 구조화 5% 데이터)·C/D 전제 문구를 뺐으며, P4-28(링크)을 새로 추가했다. P4-7·P4-26은 D1-A·D7-B, P4-16은 D4-B, P4-27은 D9-B에 맞춘다. D2의 최종 출처 집합은 P4-M0 결과에 따라 줄어들 수 있다. 괄호는 연결 시나리오다.

- P4-1: 지분 OpenDART 호출은 모두 기존 가드를 거치고 HTTP 시도마다 `api_call_ledger` 행을 정확히 1개 쓰며, 새 목적이 `SOFT_CAP_PURPOSES`에 있다. 모의 서버 테스트가 각 엔드포인트의 쿼리 문자열(`corp_code`, DS002는 `bsns_year`/`reprt_code`)을 P4-M0에서 확인한 정확한 파라미터 이름으로 단언한다. (S1, S6)
- P4-2: 중단이나 소프트 상한이 활성이면 지분 작업은 HTTP 호출을 0회 하고 지연 상태를 기록한다. 해제되면 스케줄러가 수동 조치 없이 재개하고 그 실행에서 끝난 항목은 다시 요청하지 않는다(시계와 모의를 쓰는 통합 테스트). (S6)
- P4-3: "데이터 없음" 상태(P4-M0에서 확인, `013` 예상)는 (회사, 출처, 기간)의 `no_data`로 저장한다. 실패로 세지 않고 기존 `ok` 데이터를 덮어쓰지 않는다. HTTP 200이지만 JSON이 아니거나 DART 상태가 없는 응답, `000`이지만 `list` 키가 없는 응답은 기존 데이터를 보존하는 실패다(ADR-107/ADR-111 패턴). 경우마다 픽스처 테스트. (S7)
- P4-4: 같은 모의 응답으로 갱신을 다시 실행하면 저장 행 변경이 0이다. (S1)
- P4-5: 주식 수는 정확한 정수, 지분율은 정확한 십진수로 저장한다(float 없음). 쉼표·`-`·빈 문자열·음수 픽스처는 정확한 값 또는 NULL이며 0이 되지 않는다. 저장 행마다 `corp_code`, 출처, `rcept_no`(출처가 제공하는 경우), 기간 또는 보고일 키를 가진다. (S2, S7)
- P4-6: 정정. DS002는 같은 회사·기간·출처에 다른 `rcept_no`가 오면 저장 값과 출처 링크를 바꾼다. DS004는 P4-M0에서 정한 규칙(최신만 유지, 또는 "정정" 라벨과 함께 둘 다 유지)을 원본과 [기재정정] 픽스처로 테스트한다. (S8)
- P4-7: 자동 적재는 D1 대상(활성 관심 회사)만 다룬다. 모의 통합 테스트가 N개 회사의 최초 전체 적재 호출 수를 원장으로 단언하며 계획서에 적은 회사당 호출 공식(P4-M0 실측으로 도출) 이하다. (S1)
- P4-8: 회사당 활성 지분 작업은 최대 1개다(디듀프 키, 동시성 테스트). 관리자 라우트는 작업이 대기·실행 중이면 409 `already_running`을 돌려주고 두 번째 작업을 만들지 않는다. (S9) 대체됨 (2026-12-17, [ADR-123](../DECISIONS.md)): ~~409 `already_active`~~ 재무 갱신 라우트와 같은 기존 코드 `already_running`으로 고쳤다.
- P4-9: 관리자 갱신 라우트는 기존 순서 401 → 403 → 429 → 업무 오류를 지키며 성공은 202 `{jobId}`, 잘못된 `corpCode`는 400, D1 대상이 아닌 회사는 404다. 방문자 HTML·RSC 페이로드에 관리자 컨트롤이 없다(테스트). (S9, S4)
- P4-10: 방문자가 `/ownership`, `/ownership/{corpCode}`, CSV를 보아도 `jobs`, `api_call_ledger`, `llm_call` 행 수가 변하지 않는다(통합 테스트). 기존 ESLint·정적 가드가 새 웹 모듈을 포함한다. (S4)
- P4-11: `/ownership`은 활성 관심 회사를 관심 목록 순서로 모두 보인다. 행마다 최신 최대주주 그룹 지분율, 기준일, 계획서가 정한 기간의 5% 보고 건수를 보이고 데이터 없는 회사는 인라인 빈 메시지를 보이며 각 상세로 링크한다(픽스처 E2E). (S3)
- P4-12: `/ownership/{corpCode}`는 (1) 최대주주 구획: 기간별 보고된 행, 합계 행, 지분율 기준 라벨 (2) 5% 보유자 타임라인: 최신순, 보고마다 보고자 또는 보유자 이름·보고 후 지분율·증감·보고 유형·사유(P4-M0에서 확인한 필드) (3) 주식 수 이력을 렌더한다. 값은 문서화된 포맷 규칙 적용 뒤 픽스처와 정확히 같다(E2E). (S2)
- P4-13: 기간 열과 타임라인 행마다 출처 공시로 링크한다. 저장된 공시면 `/filings/{rceptNo}`, 아니면 `DART_VIEWER_URL_TEMPLATE`의 URL이다. 페이지에 "출처: 금융감독원 DART"를 표시한다. (S2, S8)
- P4-14: 없는 값은 접근 가능한 이름 "데이터 없음"과 함께 "—"로 렌더하며 "0"이 아니다. 데이터가 전혀 없는 회사는 인라인 빈 상태다. 알 수 없거나 형식이 틀린 `corp_code`는 HTTP 200 또는 404의 인라인 메시지이며 5xx가 없다(E2E). (S7, S10)
- P4-15: 서로 다른 출처·기준의 지분율(예: 5% 보고의 "주식등" 지분율과 정기보고서의 보통주 지분율)은 한 계열로 그리거나 합산하지 않고 각각 출처 라벨을 단다. 차트 뷰 모델 단위 테스트와 E2E 라벨 확인. (S2)
- P4-16: 보유자 묶기는 D4-B를 따른다. 허용된 정규화만 다른 두 이름은 묶이고 그 밖에 다른 이름은 결코 합쳐지지 않으며 보고된 원래 이름은 항상 보인다(단위 테스트). (S2)
- P4-17: 추세 차트는 `<title>`/`<desc>`와 인접한 표·텍스트 대체물을 가진 서버 렌더 SVG이며 렌더된 HTML에 `NaN`, `Infinity`, `-0`이 없다(HTML 검사). 차트는 최대주주 그룹 지분율 한 계열이다. (S2, S12)
- P4-18: 두 화면은 1280과 375에서 axe serious/critical 0이고 375에서 페이지 수준 가로 스크롤이 없다. 넓은 표는 포커스 가능하고 라벨이 있는 스크롤 영역에 두고 `<th scope>`를 쓴다. 모든 컨트롤이 키보드로 동작한다(데스크톱·모바일 E2E). (S12)
- P4-19: `/status`는 지분 출처별로 데이터가 있는 회사 수, 마지막 성공 갱신(KST), 현재 실행 상태를 보인다. 항목별 오류 코드는 관리자 전용이며 방문자 HTML·RSC 페이로드 테스트가 있다(ADR-047). (S1, S6)
- P4-20: (D6-A) Phase 1 대량보유 알림 동작은 그대로다. 5% 공시에 대해 토글 켜짐 → 알림, 꺼짐 → 알림 없음을 회귀 테스트가 덮는다. 지분 작업은 `alert` 행 0, `notification_delivery` 행 0을 만든다. (S14)
- P4-21: 로그와 `jobs.last_error`에 API 키도 응답 본문도 없다. 테스트는 센티널 키를 쓴다. (S1)
- P4-22: 새 마이그레이션은 빈 DB와 `0012` 상태의 DB 모두에 적용된다. 문서화된 수동 롤백 SQL을 0004–0012 관례대로 통합 테스트로 검증한다. (S1)
- P4-23: P4-M0 최대 이력(회사 11곳 × 출처별 최대 관측 행 수)으로 만든 픽스처에서 상세 화면 읽기 p95가 200 ms 미만이며 `EXPLAIN`으로 확인한다(ADR-052 관례). 읽기는 `REPEATABLE READ READ ONLY` 스냅샷 한 개 안에서 한다(ADR-099 패턴). (S2)
- P4-24: 로컬 골든 점검(CI 아님): 실제 회사 3곳 이상 × 2개 기간에서 저장된 최대주주 그룹 합계 지분율과 발행 주식 총수가 사업보고서 문서와 정확히 또는 문서의 반올림 이내로 일치한다. 결과는 `docs/research/`에 기록한다. (S2)
- P4-25: 관심 회사에서 빠진 회사도 데이터를 계속 보이고 "이전 관심 회사"로 표시한다. 다음 스윕은 그 회사에 대해 0회 호출한다(원장 단언). (S11)
- P4-26: (D7-B) 관심 회사의 새 관련 공시는 다음 스윕에서 그 회사의 갱신 등록을 정확히 한 번 일으킨다. 새 공시가 없으면 주기 전에는 등록이 없다. 정상 상태의 주간 호출 수는 계획서에 적은 상한 이내다(시계를 쓰는 통합 테스트). (S5)
- P4-27: (D9-B) CSV는 DB만 읽고 UTF-8 BOM으로 시작하며 CRLF를 쓰고 주식 수를 정확한 정수로 쓰며 `= + - @`, 탭, CR로 시작하는 텍스트 셀 앞에 `'`를 붙인다(ADR-108 규칙, 단위 테스트). (S13)
- P4-28: (D6-A, 신규) 공시 상세와 알림 행에서 해당 회사의 `/ownership/{corpCode}`로 가는 링크가 보이고 지분 화면이 있는 관심 회사에 대해서만 나타난다. 링크 추가 외에 알림 분류·전송·읽음 동작은 바뀌지 않는다(E2E와 P4-20 회귀). (S14)

### 예외 상황과 비기능 사항

- 호출 예산(추정, P4-M0가 호출당 이력 깊이를 확정한다): DS004가 `corp_code`당 한 번에 전체 이력을 주고 DS002를 (회사, `bsns_year`, `reprt_code`, 엔드포인트)마다 호출한다고 가정하면 D2-C와 5개 사업연도는 회사당 약 1 + 3×5 = 16회, 11곳 최초 적재 약 176회다. 주간 갱신 `{L, L−1}`은 회사당 약 7회, 약 77회/주다. `DART_DAILY_SOFT_CAP` 10,000 대비 작다. 같은 계획으로 전체 상장사 약 4,025곳을 받으면 약 64,000회라 일일 한도(약 20,000)를 넘는다(그래서 D1-C는 채택하지 않았다). 지분 작업은 음수 우선순위로 폴링이 우선권을 갖는다(`market_sync`, `fin.*`와 같다).
- 응답 크기: ADR-037의 10 MiB 상한 안이어야 한다. 넘는 출처는 상한을 조용히 올리지 않고 줄이거나 뺀다(스파이크가 측정).
- 지분율 의미: 5% 보고의 지분율(주식등, 잠재 주식 포함 가능)과 정기보고서 최대주주 지분율(보통주 또는 주식 종류별)은 다르다. 라벨에 기준을 밝히고 합계 행이 없으면 주식 종류를 합산하지 않는다.
- 보유자 이름: 개인(임원·친족)이 이름으로 나온다. 같은 이름이 다른 사람일 수 있고 같은 기관이 다른 표기를 쓸 수 있다. D4 허용 범위 밖의 병합은 하지 않는다.
- 개인정보·법적: 공개 화면에 개인 보유자 이름이 나온다(DART에 이미 공개, D10-A). 데이터는 무기한 보존한다. G10(상업적 이용 FAQ)은 열려 있고 "출처: 금융감독원 DART"를 유지한다.
- 결산월·시점: 12월 결산이 아닌 회사는 "최신 기간"이 다르다. 신규 상장·상장폐지·스팩·리츠·정기보고서 없는 회사는 구획이 일부이거나 비어 있다.
- 정정·중복: [기재정정], 약식·일반 5% 보고, 공동보유자, 같은 날 같은 보유자의 여러 보고는 결정적 순서(`rcept_no` 내림차순, ADR-016)가 필요하다.
- 동시성: 갱신이 행을 다시 쓰는 동안 화면이 렌더될 수 있으므로 단일 스냅샷 읽기를 쓴다. 관리자는 활성 작업에 409, 스케줄러는 디듀프.
- 빈 상태(인라인, ADR-029): "지분 데이터를 아직 불러오지 않았습니다"(관리자에게는 갱신 안내), "대량보유 보고가 없습니다", 관심 회사 없음, 대상이 아닌 회사.
- 로딩: 화면은 DB에서 서버 렌더한다. 대기 중인 관리자 갱신은 라벨과 5초 `router.refresh()` 폴링(ADR-072).
- 보안: `corp_code` 8자리 검증, 알려진 파라미터 값만 허용, 외부 문자열(보유자 이름·사유)은 텍스트 노드로 렌더, CSV 수식 접두 방어, 새 관리자 라우트는 CSRF·`X-Requested-With`·요청 제한 체인, 매 사이클 보안 리뷰(사용자 규칙).
- 접근성: 증감은 색만이 아니라 부호·라벨로 나타내고 차트에 텍스트 대체물을 둔다.
- 하위 호환: Phase 1–3 동작은 바뀌지 않는다. 업그레이드 순서는 웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작.
- 테스트 한계: QA Chrome 창이 500px로 고정되어 1280/375는 E2E 프로젝트에 의존한다.

## 구현 계획

P4-M0 스파이크는 끝났다. P4-M1 이후의 solution-planner 계획은 아직 없다. 아래는 분석가가 제안하고 사용자 결정으로 확정한 마일스톤이며 P4-M0 결과 뒤 조정한다. 보안 리뷰는 매 사이클 수행한다(사용자 규칙). 새 마이그레이션이 있으므로 사용자 승인과 `pg_dump` 백업이 필요하다.

### 마일스톤

| 마일스톤 | 내용                                                                                                                                                                                                             | 인수 기준                                  | 플래그                                    | 상태 |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------- | ---- |
| P4-M0    | 스파이크(제품 코드 없음, OpenDART 호출 100회 이내, 예상 약 75회). 스크립트는 `scripts/spikes/`, 결과는 `docs/research/`와 새 ADR. 호출 공식 확정·D2/D3 조정                                                          | (스파이크 질문 목록)                       | 보안 필요, DB 불필요, QA 불필요           | 완료(병합 대기, 이슈 #105) |
| P4-M1    | 적재: 마이그레이션(지분 테이블, 롤백 SQL), D2 출처 클라이언트, 원장 목적, 작업(중단·소프트 상한 재개, 예산), 주기 갱신·이벤트 감지(D7), 관리자 갱신 라우트, `/status` 섹션, 공용 워커 루프 스모크 테스트(D11-c)    | P4-1~P4-9, P4-19~P4-22, P4-25, P4-26       | 보안 필요, DB 필요, QA 필요(`/status`)    | 완료·병합(이슈 #111, feature `963984d` → develop `64552c1` PR #112 → main `911db05` PR #113) |
| P4-M2    | 읽기 모델과 화면: `/ownership`, `/ownership/{corpCode}`, 표, 출처, 빈 상태, 내비게이션, 접근성, 성능                                                                                                              | P4-10~P4-16, P4-18, P4-23 (+ 이월 P4-9·P4-25)  | 보안 필요, DB 필요(읽기 쿼리 검토), QA 필요             | 완료·병합(이슈 #114, feature `e94cd71` → develop `100d3a9` PR #115 → main `a3c13f2` PR #116) |
| P4-M3    | 차트, CSV, 공시·알림 링크(D6-A), 실제 보고서 대조 평가, 하드닝, README·문서                                                                                                                                         | P4-17, P4-20, P4-24, P4-27, P4-28          | 보안 필요, DB 필요(읽기 쿼리·술어), QA 필요 | 구현·검증 완료(이슈 #117, 병합 전) |

별도 이슈(Phase 4 UI 전, D11-a): `/compare/statements`의 회사 선택기와 단위·기준 폼 중복 제거(작은 프런트엔드 이슈). 이슈 #108(브랜치 `feature/108-statements-selector`)로 구현·검증을 마쳤고 병합됐다(feature `a60003d` → develop `380577f` PR #109 → main `773cbf8` PR #110. 대체됨 (2026-12-17): ~~병합 후 기록 대기~~ 기록 완료)([Phase 3 기록](2026-12-15-phase3-peer-comparison.md)의 "/compare/statements 회사 선택기·폼 통합 (#108)", [ADR-119](../DECISIONS.md)).

### P4-M0 스파이크 질문과 호출 예산

호출 예산 상한 100회, 예상 약 75회. 분석가 제안 분배: DS004 2개 엔드포인트 × 8개 회사 = 16(D2-C에서 `elestock`을 뺐으므로 `majorstock`만이면 줄어든다), DS002 3–5개 엔드포인트 × 4개 회사 × 2개 사업연도 약 24–40, 반기·분기 탐침 약 10, 데이터 없음 탐침 약 4, G8 `list.json` 탐침 약 5.

- G9: `majorstock`, `hyslrSttus`, `hyslrChgSttus`, `stockTotqySttus`의 정확한 엔드포인트 이름·파라미터·응답 필드·상태 코드. "데이터 없음"이 `013`인가.
- DS004 이력 깊이: `corp_code` 한 번 호출이 전체 이력을 주는가, 페이지 나누기가 있는가, 응답 크기(대형주)가 10 MiB 상한에 비해 얼마인가.
- DS004 행의 `rcept_no`가 `filing.rcept_no`와 일치하는가(출처 링크와 후속 D6-B 전제). 제3자 5% 보고가 발행사 `corp_code` 아래 오는가(G5/ADR-018과 일치하는가).
- [기재정정]·약식 보고가 어떻게 나타나는가(두 행 또는 최신만), 공동보유자 표현.
- DS002: 특수관계인 행, 합계("계") 행, 주식 종류, `stlm_dt`, 숫자 문자열 형식(쉼표, `-`, 빈 문자열), 11012/11013/11014 가용성.
- 같은 회사·같은 날짜의 5% 보고와 `hyslrSttus` 지분율 기준 차이(P4-15 라벨의 근거).
- 같은 보유자의 보고서 간 이름 변이(D4 규모 확인).
- G8: 최대주주 변동이 `list.json`에 거래소공시(`pblntf_ty=I`)로 나타나는가(D6-C를 채택하지 않았으므로 정보용).
- 경계 회사: 금융지주, 신규 상장, 외화 보고, 상장폐지.
- 재사용 가능성: 기존 `searchCompanies`·관심 회사 쿼리와 `/filings/{rceptNo}` 존재 확인을 새 인덱스 없이 출처 링크에 쓸 수 있는가(탐색·계획 단계).

### P4-M1 구현 계획 (이슈 #111, 2026-12-17)

solution-planner 계획을 사용자 승인(마이그레이션 `0013`)과 결정 5건으로 확정했다. 플래그: 보안 리뷰 필요, DB 리뷰 필요, QA 필요(`/status`). 개발 DB 백업과 마이그레이션 적용은 사용자 승인 뒤 메인 세션이 했다.

- 사용자·메인 세션 결정: D001 조회 시작일 `bgn_de=20150101` 고정, `hyslr` 연도 간격 {L, L−2, L−4}와 검증은 P4-M3 골든 평가로 연기, 409 코드 `already_running`(P4-8 문구 수정), DS002에만 비표준 503을 재시도하지 않는 `dart_db_error`로 분류([ADR-118](../DECISIONS.md)), `OWNERSHIP_ENABLED` 기본 `true`. 근거는 [ADR-120](../DECISIONS.md) ~ [ADR-123](../DECISIONS.md).
- 설계 요약: 새 원장 목적 `ownership`(소프트 상한 대상), 큐 `ownership.refresh`(dart 레인, 회사당 활성 작업 1개), 순수 계획기와 DB 항목 상태로 재개, 테이블 7개(create-only), 스케줄러 스윕(D7-B), 관리자 갱신 라우트, `/status` 지분 섹션, 공용 워커 루프 스모크 테스트(D11-c). 구조는 [아키텍처](../ARCHITECTURE.md), 스키마는 [데이터 모델](../DATA_MODEL.md).
- 소유: 백엔드(`src/core/ownership/*`, `src/core/opendart/*`, `src/db/schema/ownership.ts`, `drizzle/0013_*`, 워커·라우트·`src/server/*`·`eslint.config.mjs`), 프런트엔드(`src/components/OwnershipStatus.tsx`, `src/app/status/page.tsx`), 테스트 엔지니어(`tests/**`).

### P4-M2 구현 계획 (이슈 #114, 2026-12-17)

solution-planner 계획과 메인 세션 결정 6건으로 확정했다. 사용자 승인이 필요한 항목(마이그레이션, 새 의존성, API 변경)은 없다. 플래그: 보안 리뷰 필요, DB 리뷰 필요(스키마 변경은 없지만 새 다중 테이블 읽기 쿼리와 P4-23 증거), QA 필요(공개 화면 2개, 내비게이션, 관리자 버튼).

- 메인 세션 결정:
  1. 5% 보고 건수 기간: 최근 365일(KST, 오늘 포함, `rcept_dt > 오늘 − 365일`)의 대체되지 않은 `majorstock` 행. 라벨 "최근 1년 5% 보고", 열 "최근 5% 보고일" 추가. 건수는 `majorstock` 상태가 `ok`·`no_data`일 때만 숫자(0 포함)이고 아니면 `—`.
  2. 최대주주 그룹 지분율: 최신 `ok` `hyslr` 보고(11011)의 보고된 `계`(합계) 행만 쓴다. 보통주 합계가 하나면 그것, 아니면 합계 행이 하나일 때 그것(주식 종류 표기), 아니면 `—`와 화면에 보이는 사유("합계 행 없음" / "합계 행이 여러 개"). 보유자 행을 합산하지 않는다(ADR-121, 스파이크의 합계 불일치 4/40).
  3. 잘못된 `corpCode`: HTTP 200과 인라인 안내(`invalid`·`unknown`·`not_watched_no_data`), `notFound()`·5xx 없음(ADR-096 패턴).
  4. `hyslr`: 저장된 모든 보고를 쌓아서 보고된 기초·기말 그대로 보인다. `?year=` 파라미터 없음. 파생 연말 계열 없음(ADR-122의 `bsis_*` = 전기 말 가정은 P4-M3까지 미검증).
  5. "최대주주 변동 내역"(`hyslr_chg`)을 포함한다(회사당 5회 호출로 받은 데이터를 화면에 보이기 위해).
  6. 내비게이션 라벨 "지분 현황"(공개, "재무 비교" 다음).
- 설계: 읽기는 DB만 읽고 페이지마다 `REPEATABLE READ READ ONLY` 스냅샷 하나(ADR-099). 관리자 진단 열(`last_error_class`, `last_dart_status`, `consecutive_failures`), `raw`, `content_sha256`은 아예 조회하지 않는다. 숫자는 문자열·`bigint`로만 다루고 `Number()`를 쓰지 않는다. 새 API·스키마·마이그레이션은 없고 관리자 버튼은 기존 `POST /api/admin/ownership/refresh`를 쓴다. 구조는 [아키텍처](../ARCHITECTURE.md), 결정은 [ADR-124](../DECISIONS.md).
- 소유: 백엔드(`src/server/queries/ownership.ts`, `src/lib/ownership-view.ts`, `src/lib/ownership-format.ts` — P3 선례대로 `src/lib` 뷰 모델은 백엔드), 프런트엔드(`src/app/ownership/**`, `src/components/ownership/*`, `src/components/NavLinks.tsx`), 테스트 엔지니어(`tests/**`). 순서: 백엔드 → 프런트엔드 → 테스트 → QA → 리뷰 3종 → 문서.

### P4-M3 구현 계획 (이슈 #117, 2026-12-17)

solution-planner 계획과 결정 9건으로 확정했다. 사용자 승인이 필요했던 항목은 골든 평가의 OpenDART 호출 예산·회사·기간(결정 2)과 링크 범위(결정 5)였고 모두 승인받았다. 마이그레이션·새 의존성은 없다. 플래그: 보안 리뷰 필요(공개 CSV 라우트, 사용자 규칙), DB 리뷰 필요(알림·공시 쿼리 술어와 `EXPLAIN`), QA 필요(차트, CSV 링크, 알림·공시 링크).

- 결정(1–7은 계획 권장안, 2·5는 사용자 승인 · 8·9는 stride FAIL·라벨 발견 뒤 사용자 결정):
  1. 골든 적재 대상: 실제 `ownership.refresh` 경로로 평가 DB `dart_api_eval`에 적재한다(개발 DB 접근 없음).
  2. (사용자 승인) 회사 삼성전자 `00126380`·LG화학 `00356361`·신한지주 `00382199`·LG씨엔에스 `00139834` × FY2025·FY2023, `hyslr` 연도 간격 점검 포함. 예상 77회, 누적 상한 100회, 원장 우선, `--phase=plan` 건식 실행 먼저.
  3. 차트: 저장된 보고의 기말 값만, x는 연도 비례(공백이 보임) — [ADR-125](../DECISIONS.md).
  4. CSV: 긴 형식 13열, `GET /api/ownership/export?corpCode=`, 형식 오류 400, 내보낼 데이터 없음 404 — [ADR-126](../DECISIONS.md).
  5. (사용자 승인) 링크 범위: 활성 관심 회사와 데이터가 있는 이전 관심 회사(상세 화면 `ok`와 같은 조건), 공시·알림 종류 무관 — [ADR-127](../DECISIONS.md).
  6. 보통주 라벨 변형: 골든 평가가 `의결권 있는 보통주` 합계 행을 보이지 않으면 바꾸지 않는다(보였으므로 결정 9로 이어짐).
  7. 퍼센트 인코딩 500은 수용하고 미룬다.
  8. (사용자, 2026-12-17, stride FAIL 뒤) `hyslr`을 연도 L…L−4 모두 받는다. 계획기만 변경, 마이그레이션 없음. 최초 적재 14 → 16 + D001 페이지, 항목 15 → 17 — [ADR-128](../DECISIONS.md), ADR-117·ADR-122 갱신.
  9. (사용자, 2026-12-17) 주식 종류 정규화 확장: `의결권있는보통주` = 보통주, `의결권없는우선주` = 우선주(NFKC·공백 제거 뒤). ADR-124 갱신.
- 설계 요약: 구조는 [아키텍처](../ARCHITECTURE.md), 계약은 [API](../API.md), 호출 공식은 [데이터 모델](../DATA_MODEL.md), 평가는 [연구 기록](../research/2026-12-17-p4-m3-own-golden.md).
- 소유: 백엔드(`src/server/**`, `src/lib/ownership.ts`, `ownership-view.ts`, `ownership-csv.ts`, `src/app/api/ownership/export/route.ts`, `src/core/ownership/plan.ts`, `scripts/eval/own-golden*.ts`, `package.json`의 `eval:own`, README), 프런트엔드(`src/lib/ownership-chart.ts`, `src/components/ownership/OwnershipTrendChart.tsx`, `MajorHolderSection.tsx`, `src/app/ownership/[corpCode]/page.tsx`, `AlertList.tsx`, `FilingDetail.tsx`), 테스트 엔지니어(`tests/**`, 블라인드 정답 파일), 문서 관리자(`docs/**`). 순서: 백엔드 B1(제품) → 프런트엔드 → 백엔드 B2(평가 도구) → 테스트 → 골든 실행 → 결정 8·9 → 비교 → QA → 리뷰 → 문서.

### 위험과 스파이크가 해소할 것

- DS004가 전체 이력을 주지 않거나 응답이 상한을 넘으면 D2/D3 실행 가능성이 바뀐다.
- DS004 행에 `rcept_no`가 없으면 P4-13 출처 링크가 약해진다.
- DS002 합계 행·주식 종류 형태 때문에 "최대주주 그룹 지분율"이 모호해질 수 있다(P4-11, P4-24에 영향).
- 출처 간 지분율 기준 불일치는 라벨 없이는 혼란을 준다(P4-15).
- DS004 정정 의미가 미상이다(P4-6).

## 구현 내역

### P4-M0 스파이크 (이슈 #105, 2026-12-16)

제품 코드, 마이그레이션, DB 쓰기는 없다. 변경 파일: `scripts/spikes/s8-ownership.ts`(스파이크 스크립트: 호출 예산 가드, 캐시, 원장 `attempts.jsonl`), `package.json`(`spike:ownership` 스크립트), 문서. 실행 결과: OpenDART 68/100회, 개발 DB는 읽기 전용으로만 접근. 상세는 [P4-M0 스파이크 결과](../research/2026-12-16-p4-m0-spike.md), 집계 JSON은 [p4-m0-spike-summary.json](../research/data/p4-m0-spike-summary.json).

해소한 스파이크 질문(요약):

- G9: 네 엔드포인트 이름·파라미터가 가설대로 맞다. "데이터 없음"은 HTTP 200 + `013`(존재하지 않는 `corp_code`도 `013`). 잘못된 `reprt_code`는 결정적 HTTP 503.
- DS004 이력: 약 2년 창, 페이지 나누기 없음, 최대 15 KB. 행마다 고유 `rcept_no`, 발행사 `corp_code` 기준, 보유자 코드로는 조회 불가.
- `rcept_no` 연결: `list.json` D001과 창 안 48/48 일치, 제3자 보고도 발행사 아래(134/134). `filing` 조인은 개발 DB가 비어 측정하지 못했다.
- 정정·약식: `latest-only`(쌍 1개), 일반 72·약식 11, 공동보유자 필드 없음.
- DS002: 합계 행 `계`, `relate` 라벨 변이, `stock_knd` 줄바꿈 변이, 한 호출이 연초·연말을 덮음(28/28), 11012/11013/11014 가용, 깊이 12년 이상.
- 기준 차이: 4쌍, 중앙값 3.46%p. 이름 변이: D4 범위로 충분. G8: 최대주주 변동 신고 9건 중 3건이 `change_on`과 맞음(정보용).
- `searchCompanies` 등 재사용 가능성은 스파이크 범위에서 다루지 않았다(P4-M1 계획).

### P4-M1 구현 내역 (이슈 #111, 2026-12-17)

변경은 커밋 전 스테이징 상태다(63개 파일 중심). 마이그레이션·적용 기록은 [데이터 모델](../DATA_MODEL.md)의 0013 행, 규칙은 [ADR-120](../DECISIONS.md) ~ [ADR-123](../DECISIONS.md).

- 마이그레이션: `drizzle/0013_p4_ownership.sql`(+ 스냅숏, 저널 `when` `1797431388197`). 테이블 7개(`own_source_state`, `own_major_holding`, `own_filing_meta`, `own_period_report`, `own_holder`, `own_holder_change`, `own_share_total`), create-only, FK·보조 인덱스 없음. 개발 DB `dart_api`는 사용자 승인 뒤 `pg_dump` 백업(사용자 로컬 백업 폴더의 `dart_api-pre0013.dump`, SHA256을 같은 폴더의 `SHA256SUMS`에 추가)을 하고 2026-12-17에 적용했다(마이그레이션 14개, `own_*` 7개).
- OpenDART 클라이언트: `getMajorStock`, `getMajorHolders`, `getMajorHolderChanges`, `getStockTotals`(10 MiB 상한), `reprt_code` 허용 목록을 호출 전에 검증(`TypeError`), DS002 세 엔드포인트의 비표준 503은 `DartHttpError(retryable:false, errorClass:'dart_db_error')`. 원장 목적 `ownership`을 `DART_CALL_PURPOSES`·`SOFT_CAP_PURPOSES`에 추가. `fetchAllListPages`는 접수번호가 문자열이 아니라 버려진 항목 수 `droppedNoRceptNo`를 돌려준다(다른 호출자는 읽지 않음).
- 워커 전용 모듈 `src/core/ownership/`: `parse`(정확 파싱, 0 대체 없음), `rows`(검증·정규화·`raw`·해시, `hadUnreadableOwnRow`), `plan`(순수 계획기), `persist`(`IS DISTINCT FROM` 업서트, 대체 표시·복구, 트리거·스윕 쿼리), `run-state`(`ownership_run`, 원자적 쓰기), `refresh`, `sweep`. `src/lib/ownership.ts`(동형 상수·라벨·스키마). ESLint 웹 금지 5곳에 `core/ownership` 추가.
- 큐·스케줄러: `ownership.refresh`(`src/core/jobs/queues.ts`, 핸들러는 항상 등록), 스케줄러 스윕은 중단·소프트 상한 게이트 안에서 `OWNERSHIP_ENABLED`일 때만 자동 등록하고, 보류된 수동 요청은 설정과 무관하게 다시 등록한다. env `OWNERSHIP_ENABLED`(기본 true), `OWNERSHIP_REFRESH_DAYS`(기본 7).
- 관리자 라우트: `POST /api/admin/ownership/refresh`(202/400/404/409), [API 명세](../API.md).
- `/status`: `StatusDTO.ownership`(작업 대기·실행 수, 마지막 실행, 출처 5개, 관리자 전용 항목 실패 최대 50건. 방문자는 `failures: null`이고 쿼리를 실행하지 않음). 프런트엔드 `OwnershipStatus.tsx`가 "지분 데이터 적재" 섹션을 그린다(보류 안내는 사유별 문구, 모르는 오류 코드는 한 번만 표시, 관리자 버튼은 P4-M2). 실행 결과 배지 문구는 메인 세션이 `보류 (자동 재개 예정)`로 바꿨다.
- 오류 라벨: `POLL_ERROR_LABELS`는 키 집합이 단위 테스트로 고정되어 있어 건드리지 않고 `OWNERSHIP_ERROR_LABELS`·`ownershipErrorLabel`(폴 라벨로 대체)을 추가했다.
- 문서·설정: `.env.example`, README(큐 설명, 관리자 API 표, 0013 업그레이드 절), [데이터 모델](../DATA_MODEL.md) 롤백 블록.
- 테스트: 단위(`tests/unit/ownership/*`, `tests/unit/lib/ownership-run-value.test.ts`, `tests/unit/components/ownership-status-render.test.ts`, `tests/unit/server/ownership-boundary-lint.test.ts`), 통합(`tests/integration/ownership/*`, `opendart/ownership-client`, `queries/status-ownership`, `worker/scheduler-ownership`·`worker-loop-smoke`, `db/migration-0013`), E2E(`status.spec.ts`의 P4-M1 11개 × 데스크톱·모바일). 기존 고정 값 테스트(라우트 27개, `SOFT_CAP_PURPOSES`, 핸들러 레지스트리 키, 마이그레이션 14개 이력, 롤백 순서)는 의도를 유지한 채 갱신했다. 테스트를 약화·삭제·건너뛴 것은 없다. 메인 세션이 시간 초과(타이밍) 불안정 때문에 `a11y.spec.ts`의 전체 화면 행렬 테스트에 `test.setTimeout(90_000)`만 추가했고 단언은 그대로다.

### P4-M2 구현 내역 (이슈 #114, 2026-12-17)

변경은 커밋 전 스테이징 상태다(27개 파일). 스키마·마이그레이션·새 API·새 의존성은 없다. 결정은 [ADR-124](../DECISIONS.md).

- 읽기 모델 `src/server/queries/ownership.ts`: `getOwnershipOverview(db?)`, `getOwnershipDetail(corpCode, db?)`. 각각 `REPEATABLE READ READ ONLY` 트랜잭션 한 개(또는 주입된 `db`). 모든 조회는 `corp_code` PK 접두, `filing` PK, `jobs` 디듀프 인덱스다.
  - 목록: 활성 회원(`effective_from, id`), 데이터가 있는 이전 관심 회사(최대 50, `OWNERSHIP_FORMER_LIMIT`), 회사별 최신 `ok` `hyslr` 머리(`DISTINCT ON`)와 그 합계 행(`unnest` 조인), 5% 집계(최근 365일 건수·최근 보고일), 출처 상태, 대기 작업.
  - 상세: 회사·관심 여부, 출처별 상태와 기간 머리, 대기 작업, 보유자·변동·주식 수 행, `majorstock` 행(`LIMIT 301`)과 통계, D001 메타데이터 행(`LIMIT 301`, `own_major_holding`에 있는 `rcept_no`는 대체 여부와 관계없이 `NOT EXISTS`로 제외해 대체된 원본이 되살아나지 않게 함).
  - 출처 링크: 저장된 공시면 `/filings/{rceptNo}`, 아니면 `DART_VIEWER_URL_TEMPLATE`(외부, `rel="noopener noreferrer"`).
- 뷰 모델 `src/lib/ownership-view.ts`: DTO·뷰 타입, 문구 상수(`OWNERSHIP_COPY`), `pickGroupTotal`(합산 없음), `isCommonStockKind`(NFKC·공백 제거 뒤 `보통주`/`보통주식`), `groupHolders`(D4-B, 저장된 `repror_key`, 비어 있으면 `holderNameKey`로 보정), 구획 상태(`not_loaded`·`no_data`·`failed`·`ok`), 타임라인 합치기(수치 행 + 메타데이터 행, `rcept_dt`·`rcept_no` 내림차순, 300건 상한과 안내), `buildOwnershipOverviewView`·`buildOwnershipDetailView`. 서식 `src/lib/ownership-format.ts`: 정확한 주식 수(BigInt)·지분율(보고된 소수 자릿수 유지)·증감·날짜, `-0` 없음, 잘못된 값은 빈 칸(`NaN` 없음).
- 지분율 기준 라벨(P4-15): `RATE_LABEL_MAJOR`(최대주주 구획), `RATE_LABEL_LARGE`(5% 구획), 범용 `RATE_BASIS_NOTE`. 코드 리뷰 LOW 1을 메인 세션이 고쳤다: 보유자 표에 `RATE_LABEL_HOLDERS`, 변동 내역 표에 `RATE_LABEL_CHANGE` 캡션을 달고 `RATE_BASIS_NOTE`를 "지분율은 출처마다 기준 시점과 산정 기준이 달라 서로 비교하거나 합산하지 않습니다."로 일반화했다("두 지분율" 표현 제거).
- 화면: `src/app/ownership/page.tsx`(목록: 관심 회사 표, "이전 관심 회사" 표, 빈 상태, 갱신 중 배지), `src/app/ownership/[corpCode]/page.tsx`(머리, 최대주주 현황 구획, 5% 대량보유 보고 구획, 주식 수 이력 구획, 인라인 안내 3종). 컴포넌트 `src/components/ownership/`: `OwnershipOverviewTable`, `MajorHolderSection`, `LargeHoldingSection`, `ShareTotalSection`, `cells`(`ValueCell`·`SourceLink`·`TableRegion`·`GroupRateCell`), 클라이언트 `OwnershipRefreshButton`(관리자·활성 회사만, 스칼라 props만)과 `OwnershipPoller`(대기 중일 때만 5초 `router.refresh`, ADR-072). `NavLinks`에 "지분 현황" 추가.
- 수정 1회차(QA 낮음 2건, 프런트엔드): L2 그룹 지분율을 고를 수 없을 때 `—` 옆에 사유를 화면에도 보인다(`aria-hidden`, 스크린리더는 sr-only 사유 한 번), L3 375px에서 이름·라벨 칸이 한 글자씩 줄바꿈되지 않도록 `break-keep` + 최소 폭.
- 테스트: 단위 `tests/unit/lib/ownership-{view,format}.test.ts`, `tests/unit/server/ownership-static.test.ts`, `tests/unit/components/ownership-render.test.ts`; 통합 `tests/integration/queries/ownership-{read,no-side-effects,perf}.test.ts`, 시드 `tests/support/ownership-seed.ts`; E2E `tests/e2e/ownership.spec.ts`(`tests/e2e/support/ownership-data.ts`), `tests/e2e/support/matrix.ts`·`a11y.spec.ts`·`key-leak.spec.ts`·`xss.spec.ts` 확장. 기존 단언은 약화·삭제하지 않았고 `a11y.spec.ts`의 기존 행렬 시간 제한(90초)은 올리지 않았다(지분 화면은 별도 describe).

### P4-M3 구현 내역 (이슈 #117, 2026-12-17)

변경은 커밋 전 스테이징 상태다. 스키마·마이그레이션·새 의존성은 없다. 결정은 [ADR-125](../DECISIONS.md) ~ [ADR-128](../DECISIONS.md).

- 차트(P4-17): 순수 빌더 `src/lib/ownership-chart.ts`(BigInt 고정소수점, `Number(`·`Math.*` 없음, x는 연도 비례, 틈에서 선 끊김, 눈금 최대 → 최소 → 0, 상태 `ok | no_points`)와 서버 컴포넌트 `src/components/ownership/OwnershipTrendChart.tsx`(`<figure>`, `<svg role="img" aria-labelledby>`, `<title>`/`<desc>`/`<figcaption>`, 계열 `<g>` 하나, `style=` 없음). `MajorHolderSection`의 요약 표 바로 뒤에 `section.state === 'ok'`일 때만 놓는다. 뷰 모델 `src/lib/ownership-view.ts`에 `OwnershipMajorSectionView.trend: OwnershipTrendPoint[]`, `OWNERSHIP_TREND_COPY`, `ownershipTrendPointText`가 추가됐고, 화면과 CSV가 공유하는 `okPeriodReports`·`ownershipTimelineEntries`·`ownershipMetaRowLabel`이 내보내졌다(동작 변화 없음).
- CSV(P4-27): `src/lib/ownership-csv.ts`(머리글·구획 상수, `ownershipCsvRecords`, `buildOwnershipCsv`, `ownershipCsvFilename`; `compare-csv`의 `CSV_BOM`·`CSV_EOL`·`csvLine` 재사용)와 공개 라우트 `src/app/api/ownership/export/route.ts`. 상세 화면 머리의 "CSV 내려받기" 링크는 `hasOwnershipCsvRecords`(= 라우트의 200 조건)일 때만 보인다. 계약은 [API](../API.md).
- 링크(P4-28): `AlertDTO.ownershipHref`·`FilingDetailDTO.ownershipHref`, SQL 술어 `ownershipAvailableSql`(`src/server/queries/ownership.ts`, 알림·공시 행 쿼리에 인라인, 문장 수 불변), `src/lib/ownership.ts`의 `ownershipHref`·`ownershipExportHref`, `AlertList`의 "지분 현황" 링크, `FilingDetail`의 "지분 현황" 행.
- 결정 8·9(백엔드): `src/core/ownership/plan.ts`의 `targetOwnershipItems`가 `hyslr`을 L…L−4 모두 내고(`isHolderYear` 제거), `isCommonStockKind` 확장과 `isPreferredStockKind` 추가. `refresh.ts`·`sweep.ts`는 항목·연도를 `targetOwnershipItems`에서 받으므로 코드 변경이 없다. `src/core/jobs/queues.ts`는 주석만(항목 최대 15 → 17, 임대 10분과 하트비트는 그대로).
- 평가 도구(P4-24): `scripts/eval/own-golden.ts`(단계 7개), `scripts/eval/own-golden-lib.ts`(순수), `package.json`의 `eval:own`. 골든 실행 중 추출기의 헤딩 매칭(`ownSectionKindOf`)을 고쳤다(`그` 변형, 번호 + 제목 합쳐진 문단). 데이터: `docs/research/data/p4-m3-own-golden-{truth,results,stride}.json`.
- README: 공개 라우트 설명과 지분 화면 불릿에 CSV·링크를 더했고 연도 설명을 갱신했다(백엔드 편집).
- 수정(코드 리뷰·DB 리뷰 LOW): CSV 300건 자르기 안내 줄, `ownershipAvailableSql`의 `corpPresentExpr` 선택 인자(`c.corp_code IS NOT NULL`). 프런트 수정 1회차: CSV 링크를 라우트 200 조건과 일치시킴.
- 테스트: 단위 `tests/unit/lib/ownership-{chart,csv}.test.ts`·`ownership-view.test.ts`, `tests/unit/eval/own-golden-lib.test.ts`, `tests/unit/ownership/plan.test.ts`, 정적 가드 `tests/unit/server/{ownership-static,no-outbound-static}.test.ts`, `tests/unit/tooling/eval-not-in-ci.test.ts`(호출처 3개), 렌더 `ownership-render.test.ts`; 통합 `tests/integration/ownership/{alert-regression,export-route}.test.ts`, `tests/integration/queries/ownership-link.test.ts`, `refresh`·`resume`·`sweep`·`worker-loop-smoke`·`alert-dto-pin`·`filing-detail` 수정; E2E `tests/e2e/ownership.spec.ts`의 P4-17·P4-27·P4-28 블록과 `support/matrix.ts`(지분 상세(추세 차트) 행렬 행)·`key-leak`·`xss` 확장. 결정 8로 항목·호출 수 고정값(15 → 17, 14 → 16, 13 → 15 등)을 갱신했고 어떤 단언도 약화·삭제하지 않았다.
- 골든 실행: 77/100회, 게이트 28/28 PASS, stride FAIL(1/4 회사 통과). 결정 8·9로 이어졌다. [연구 기록](../research/2026-12-17-p4-m3-own-golden.md).

## 검증 이력

### 1회차 (P4-M0, 2026-12-16)

- 실호출 중 HTTP 503으로 한 번 중단되어 스크립트를 수정했고(반복되는 같은 5xx는 실패로 캐시, `percent` 숫자 분류 추가) 재실행했다. 수정 뒤 `typecheck`, `lint`, `format:check`를 통과했다.
- 검토 1회차: code-reviewer `No blocking findings`(LOW 6건), security-reviewer `No security blockers`(LOW 1건).
  - 주요 LOW: `relate` 라벨을 손으로 묶은 점(코드 허용 목록으로 해결), 반복 오류 판정이 다른 종류의 실패와 섞이는 점(같은 종류만 매칭하도록 수정), 연구 문서의 부정확한 서술과 sha256 누락, ADR-117 "28/28" 근거가 한 해에만 있는 행을 다루지 않는 점, 문서 간 불일치(D11-a 중복, G8 상태).
- 수정 1회차(fix cycle 1): 스크립트 수정(`relate` 허용 목록, 같은 종류 반복 오류 판정, `chain`의 `prevOnly`/`curOnly` 지표), 0회 재분석(`attempts.jsonl` 68줄 그대로), `typecheck`·`lint`·`format:check` 통과. 새 `curated-summary.json` sha256 앞 16자리 `c303b8deb68ae0ca`로 커밋 JSON을 재생성(`docsNote`만 추가)하고 문서 지적 4·5·6을 반영했다.
- 최종 재검토(2회차): code `No blocking findings`(LOW 2: HTML 5xx 반복 시 text 규칙이 다시 멈추는 회귀, 연구 문서 필드 문장 → 메인 세션이 리뷰 권고대로 수정), security `No security blockers`(발견 없음). 수정 뒤 오프라인 재확인은 test-engineer가 수행

### 2회차 (P4-M1 최초 검증, 2026-12-17, 이슈 #111)

- 테스트(test-engineer 1차): `Sufficient automated evidence`. `typecheck`·`lint`·`format:check`·`build`·`build:worker` 통과, 단위 3081, 통합 3242(첫 실행 1 실패는 핸들러 레지스트리 키 고정 값을 갱신하지 않은 테스트 결함, 수정 뒤 통과), E2E 데스크톱 558·모바일 558·무키 6 통과. 프로덕션 결함 없음.
- QA(qa-engineer 1차): `BLOCKED`. 뷰포트(1280·375 px) 시나리오만 브라우저 창 크기를 바꿀 수 없어 확인하지 못했고 나머지는 모두 통과. 기능·공개 범위(ADR-047)·키보드·라우트·콘솔 검사에서 결함 없음. LOW 2건: 모르는 오류 코드가 관리자 실패 칸에 두 번 표시됨, 보류 안내가 소프트 상한에도 "해제 후 자동 재개"라고 말함.
- 코드 리뷰 1회차: `No blocking findings`(중간 3, 낮음 2). 메인 세션이 모두 고치기로 했다: (1) 읽지 못한 자기 회사 행이 있는데 대체 표시가 찍힐 수 있음(P4-6), (2) 보류된 수동 요청이 다시 등록되지 않는데 화면은 자동 재개라고 말함(P4-2), (3) 연도 L DS002의 `no_data`가 공시 트리거를 소진해 한 해 자료가 빠질 수 있음(P4-26), (4) D001 뒤 페이지 `013`이 앞 페이지 항목을 버림(P4-3), (5) 라우트 머리 주석이 코드와 반대.
- 보안 리뷰 1회차: `No security blockers`(발견 없음). DB 리뷰 1회차: `No DB blockers`(낮음 2: 스윕이 회사마다 상태를 걸러내는 O(n²)와 트리거 쿼리 회사별 실행, 스윕 anti-join 계획을 실제 규모에서 확인하지 못함).

### 3회차 (수정 1회차, 2026-12-17)

- 프런트엔드 수정: QA LOW 2건. 모르는 코드는 한 번만, 보류 안내는 중단 사유별로 재개 조건을 말한다(halt: 해제되면, `soft_cap`: 다음 날 KST, `aborted`·없음: 다음 실행 때).
- 백엔드 수정: 코드 리뷰 #1~#5와 DB LOW 1의 값싼 부분(상태를 `Map`으로 묶음). `pendingManual` 도입(마이그레이션 없음), 연도 L `no_data` 느린 재확인, D001 빈 목록 규칙(`items.length === 0`일 때만 `no_data`, 완전성에 상태 `000` 요구). DB LOW 2는 코드 변경 없이 개발 DB 적용 뒤 `EXPLAIN` 확인으로 넘겼다.
- 테스트(test-engineer 2·3차): 둘 다 `Sufficient automated evidence`. 단위 3126(+32), 통합 3285(전체 실행 통과), E2E `status`·`a11y`·`responsive` 172 통과. 중간에 `a11y.spec.ts:71`(전체 화면 행렬)이 30초 한계 부근에서 두 번 시간 초과(데스크톱·모바일 각 1회, 단독 실행은 29.6초로 통과). 이 변경과 무관한 타이밍 불안정이며 메인 세션이 그 테스트에 `test.setTimeout(90_000)`만 추가했다(단언 불변). 코드 리뷰 2회차가 정당하다고 확인했다. 새 회귀 테스트가 수정 전 코드에서 실패하는지는 확인하지 않았다(변이 검사 없음).
- 테스트(test-engineer 4차, 수정 2회차 뒤): `Sufficient automated evidence`. 단위 3126, 통합 3300(첫 전체 실행의 `schema-constraints.test.ts` 훅 시간 초과 1건은 부하로 인한 환경 문제, 단독·전체 재실행 통과), E2E 데스크톱 559·모바일과 무키 565.
- 최종(3회차) 재검토: code `No blocking findings`(LOW 2: `.env.example` 문구, 문서 수치 → 메인 세션이 반영), security `No security blockers`(발견 없음), DB `No DB blockers`(LOW 1: 0013 적용 기록이 0008 행에 잘못 들어감 → 0013 행으로 옮김).
- QA(qa-engineer 2차): `PASS`. 뷰포트(1280·375 px, 방문자·관리자)를 Playwright로 확인했고 수정한 문구와 기존 `/status` 섹션 회귀, 콘솔·네트워크 오류 0건. 남은 LOW: 실행 결과 배지 문구가 모든 사유에 "해제 후 자동 재개"라 안내와 어긋남 → 메인 세션이 배지를 `보류 (자동 재개 예정)`로 바꾸고 테스트를 갱신했다.
- 코드 리뷰 2회차: `No blocking findings`(발견 없음, 1회차 5건과 DB LOW 1 모두 해결 확인). 보안 리뷰 2회차: `No security blockers`(발견 없음). DB 리뷰 2회차: `No DB blockers`(낮음 2).

### 4회차 (수정 2회차, 2026-12-17)

- DB 리뷰 2회차 낮음 2건을 백엔드가 고쳤다: (1) `writeOwnershipRun`의 읽기-수정-쓰기에서 서로 다른 회사의 `pendingManual`이 동시에 쓰이면 한쪽이 사라질 수 있음 → 한 트랜잭션에서 `FOR UPDATE`로 잠그고(행이 없으면 `INSERT … ON CONFLICT DO NOTHING` 뒤 다시 잠금) 쓴다. (2) `fetchAllListPages`가 `rcept_no` 없는 항목을 조용히 버려 D001 대체 표시가 그 항목이 있는 응답에서도 돌 수 있음 → `droppedNoRceptNo`를 세어 0일 때만 표시한다.
- 백엔드 자체 확인: `typecheck`·`lint`·`format:check`·`build`·`build:worker` 통과, 관련 단위 182, 통합 249(+ 다른 `fetchAllListPages` 호출자 `ingestion`·`master`·`reports` 379) 통과.
- 최종 테스트와 최종 재검토(수정 2회차 변경분): 아래 4회차 테스트(단위 3126, 통합 3300, E2E 1124)와 3회차 리뷰(code·security·DB 모두 통과)로 기록 완료.
- 개발 DB: 2026-12-17 백업·적용 완료. 스윕 `EXPLAIN`(DB LOW 2)은 개발 DB에서 확인했으나 관심 회사 0곳·작업 3건이라 의미 있는 계획이 아니다 → 이월.

### 5회차 (P4-M2, 2026-12-17, 이슈 #114)

- 테스트(test-engineer 1차): `Sufficient automated evidence`. `typecheck`·`lint`·`format:check`·`build` 통과, 단위 3252, 통합 3354, E2E 전체 1192(데스크톱·모바일·무키 전 스펙 21개를 다섯 묶음으로 나눠 실행). 성능(P4-23): 상세 p95 약 20 ms, 무거운 회사(대량보유 400건) 약 24 ms, 목록 약 11 ms(한도 200 ms). 작성 중 실패는 모두 테스트 결함이었고 고쳤다(관리자 양성 대조군의 경로 문자열은 클라이언트 청크에 있어 HTML·RSC가 아니라 `ownership-refresh`·`지금 갱신`·`OwnershipRefreshButton` 참조로 확인, 영역 로케이터의 부분 일치 등). 프로덕션 결함은 없었다.
- QA(qa-engineer): `PASS`. 시나리오 20개(목록 순서·열·빈 행·이전 관심 회사, 상세 세 구획, 두 지분율 라벨, 출처 링크, 잘못된 코드 8종, 방문자·관리자 가시성, 갱신 흐름 202·409·404, 내비게이션, 키보드, 1280·375 px, XSS, 콘솔·네트워크 오류 0). BLOCKER·HIGH·MEDIUM 없음, 낮음 3건:
  - L1(기존 동작, 이월): `/ownership/%E0%A4%A`처럼 깨진 퍼센트 인코딩 경로는 Next.js가 페이지 실행 전에 HTTP 500을 낸다. 기존 `/filings/…`·`/qa/…`에서도 같다. 이 변경이 만든 것이 아니다.
  - L2: 그룹 지분율을 고를 수 없을 때 사유가 sr-only뿐이라 시각 사용자에게 `—`만 보임 → 프런트엔드가 고쳤다.
  - L3: 375 px에서 첫 열 칸이 한 글자씩 줄바꿈됨 → 프런트엔드가 고쳤다.
- 수정 1회차 뒤 테스트(test-engineer 2차): `Sufficient automated evidence`. 단위 3257(+5), `ownership`·`a11y`·`responsive`·`xss` E2E 데스크톱 54·모바일 54 통과. 통합은 컴포넌트만 바뀌어 다시 실행하지 않았다. 새 테스트가 수정 전 코드에서 실패하는지는 확인하지 않았다(생산 파일이 추적되지 않아 되돌릴 수 없음).
- 코드 리뷰(code-reviewer): `No blocking findings`. 낮음 2건. (1) 변동 내역 표의 지분율 열에 기준 라벨이 없고 보유자 표 캡션이 합계·기말 전용 라벨을 재사용함 → 메인 세션이 `RATE_LABEL_HOLDERS`·`RATE_LABEL_CHANGE` 캡션과 일반화한 `RATE_BASIS_NOTE`로 고쳤고 단위 3257, 빌드, 지분 E2E 64개가 통과했다. (2) 목록에서 그룹 지분율을 고를 수 없는 경우의 보이는 사유가 단위 테스트로만 덮임(E2E 시드에 해당 회사 없음) → 목록 행 수를 고정한 기존 E2E를 바꾸지 않기로 하고 단위 커버리지로 수용.
- 보안 리뷰(security-reviewer): `No security blockers`, 발견 없음. 경로 매개변수(`isCorpCode`를 쿼리 전에 검사), 제3자 문자열(전부 텍스트 노드, `dangerouslySetInnerHTML` 없음), 외부 링크(`encodeURIComponent`, `rel`), 관리자 진단 열 미조회·방문자 가시성(ADR-047), 관리자 갱신 경로의 CSRF 체인, 인라인 스타일 없음(CSP), 공개 저장소 스캔(비밀·개인 정보·로컬 경로 없음)을 확인했다.
- DB 리뷰(db-reviewer): `No DB blockers`, 발견 없음. 쓰기 없음, 한 스냅샷, 모든 조회가 PK 접두·`filing` PK·`jobs` 부분 인덱스를 쓴다. 상세 p95 28 ms, 목록 13 ms로 직접 재확인했다. 관찰(차단 아님): 작은 `own_*` 표(목록 쿼리 2·4·6)는 자연 계획에서 순차 스캔을 고르고 `enable_seqscan=off`에서는 PK 인덱스를 쓴다. 성능 테스트는 후자만 단언한다. 실제 규모(활성 11곳 + 이전 최대 50곳)에서는 무시할 수준이며 `own_holder`가 10^5~10^6 행에 이르면 다시 확인한다.
- 최종 재검토(수정 1회차와 메인 세션 리뷰 수정 델타, 2회차): code `No blocking findings`(LOW 1: 문서 문구 4곳 → 메인 세션 반영: 라벨 대응 순서, `RATE_BASIS_NOTE` 인용, 아키텍처 도표의 상세 화면 폴러, README 문구), security `No security blockers`(발견 없음).

### 6회차 (P4-M3, 2026-12-17, 이슈 #117)

- 테스트(test-engineer 1~3차): `Sufficient automated evidence`. 최종: `typecheck`·`lint`·`format:check`·`build` 통과, 단위 3452, 통합 3422, E2E 데스크톱 619 · 모바일 619 · 무키 6. 작성 중 실패는 테스트 결함이었고 고쳤다(`ownership-link.test.ts`의 `cnt` strict-null 타입 오류 등). 통합 1차 실행에서 `getStatus: 시장 구분 일괄 갱신` 안의 테스트 1개가 부하 상태에서 한 번 실패했고(실행 438초, 환경 불안정으로 분류) 같은 스위트가 두 번 더 3422/3422로 통과했다. 오류 문구를 잡지 못해 원인을 확정하지는 못했다. 재발하면 `npm run test:integration -- -t "getStatus"`로 따로 돌려 문구를 잡는다 → "불안정 테스트"는 [테스트 전략](../TESTING.md).
- QA(qa-engineer): `PASS`. 차트(배치·한 계열·연도 비례·틈·단일 점·점 없음), CSV(링크 가시성·내려받기·수식 중화·방문자/관리자 동일 본문), 링크(알림 행·공시 상세, 자격 있는 회사만, 읽음 표시 없음), 1280·375 px 배치, 키보드, 오류 0을 확인했다. BLOCKER·HIGH·MEDIUM 없음, 낮음 5건:
  - L1: CSV 비고 `-` 한 글자가 `'-`로 나온다(ADR-108 규칙, 안전한 쪽) → 수용.
  - L2: 저장하지 않은 연도 사이를 선이 잇는다(계획대로) → 결정 8 뒤 드묾, 수용.
  - L3: 375 px에서 차트 라벨이 약 9.5 px → 수용.
  - L4: 차트 폭 약 576 px 왼쪽 정렬, y 영역이 0%에서 시작해 값이 위쪽에 모임 → 수용.
  - L5(기존 동작, 이월): 관리자가 공시 페이지를 열면 알림이 읽음 처리되고, 한 번도 관심 회사였던 적 없는 회사의 알림 행에 "이전 관심 회사" 배지가 붙는다.
  - 깨진 퍼센트 인코딩의 내보내기 요청은 깨끗한 400이고 페이지 경로의 기존 500은 그대로다(결정 7).
- 코드 리뷰(code-reviewer, 1차): `No blocking findings`. 낮음 2건: (1) CSV가 300건 상한에서 조용히 잘림 → 5% 구획 끝에 안내 줄을 추가했다. (2) 배포 직후(격년 시절 상태 15개) 스케줄 계획 회귀 테스트 부재 → `plan.test.ts`에 추가했다(`hyslr|L−1`·`hyslr|L−3`만 `initial`).
- 보안 리뷰(security-reviewer, 1차): `No security blockers`. 공개 CSV 라우트의 연결 순서(동일 출처 검사 → 입력 검사 → 읽기), 방문자·관리자 동일 본문, 진단 문자열 없음, 쓰기·외부 호출 없음, ADR-108 수식 방어를 확인했다. 실행하지 않고 정적으로 검토한 부분은 통합 테스트다.
- DB 리뷰(db-reviewer, 1차): `No DB blockers`. 낮음 2건: (1) 알림·공시 쿼리의 `corp` EXISTS 탐사 → `c.corp_code IS NOT NULL`로 고쳤다(결과 동일, 12개 회사 상태 패리티 테스트 추가). (2) `DATA_MODEL.md`의 호출 공식이 낡음 → 이번 문서 갱신에서 `16 + P`·L…L−4·17항목으로 고쳤다. 평가 DB 접근은 `evalDbUrls`로 `dart_api_eval`에만 가능함을 확인했다.
- 최종 재검토: 코드·보안·DB 리뷰 수정 델타(CSV 안내 줄, `ownershipAvailableSql` 선택 인자, 프런트 CSV 링크 조건, 결정 8·9)의 2회차 델타 리뷰: code `No blocking findings`(발견 없음, 1회차 LOW 2건 해결 확인), DB `No DB blockers`(발견 없음, `corp` EXISTS 제거와 결과 동일성 확인). 커밋 직전 보안 검사 결과는 PR 본문 `### 보안 검사`에 기록.

### 인수 기준 상태 (P4-M3, 2026-12-17 기준)

| 인수 기준 | 상태 | 근거 |
| --------- | ---- | ---- |
| P4-17 추세 차트(`<title>`/`<desc>`, 표 대체물, `NaN`/`Infinity`/`-0` 없음, 한 계열) | 충족 | `ownership-chart.test.ts`(29), 렌더 테스트, E2E P4-17 7개, QA C1~C9, [ADR-125](../DECISIONS.md) |
| P4-20 대량보유 알림 회귀(토글 켜짐 → 알림, 꺼짐 → 없음, 지분 작업은 알림·전송 행 0) | 충족 | `alert-regression.test.ts`, E2E(알림 행 링크가 읽음을 바꾸지 않음), [ADR-127](../DECISIONS.md) |
| P4-24 골든 평가(≥ 3곳 × 2기간, 호출 상한 안, 결과 기록, CI 아님) | 충족 | 28/28 PASS, 4/4 회사, 77/100회, [연구 기록](../research/2026-12-17-p4-m3-own-golden.md). 신한지주 PASS는 결정 9에 의존. stride는 FAIL이며 결정 8로 대응 |
| P4-27 CSV(DB만, BOM, CRLF, 정확한 정수, 수식 방어) | 충족 | `ownership-csv.test.ts`(37+), `export-route.test.ts`, E2E, QA D1~D4, 보안 리뷰, [ADR-126](../DECISIONS.md) |
| P4-28 공시 상세·알림 행 링크(자격 있는 회사만, 동작 불변) | 충족 | `ownership-link.test.ts`(12개 회사 상태 패리티), E2E, QA L1~L4, [ADR-127](../DECISIONS.md) |
| P4-7·P4-26 호출 공식 | 갱신 | 최초 적재 `16 + P`(결정 8), 정상 상태 공식 불변. `refresh`·`resume`·`sweep` 테스트의 고정값 갱신 |

**Phase 4 완료**: 인수 기준 P4-1~P4-28이 P4-M0~M3에서 모두 충족됐다(P4-9·P4-25는 P4-M2에서 종결). 남은 항목은 아래 "후속 작업"의 수용·이월 항목이다.

### 인수 기준 상태 (P4-M2, 2026-12-17 기준)

| 인수 기준 | 상태 | 근거 |
| --------- | ---- | ---- |
| P4-9 방문자 HTML·RSC에 관리자 컨트롤·오류 코드 없음 | 충족(P4-M1 이월 종결) | `ownership.spec.ts`의 P4-9 블록(방문자 HTML·`RSC: 1`에서 필요 문자열 없음, 관리자 양성 대조군), QA 시나리오 11, 보안 리뷰. 진단 열은 쿼리에서 조회하지 않음 |
| P4-10 방문자 조회가 `jobs`·`api_call_ledger`·`llm_call` 행을 만들지 않음 | 충족 | `ownership-no-side-effects.test.ts`(전 테이블 행 수 불변, `fetch` 0), E2E, 정적 가드 |
| P4-11 목록: 관심 순서, 지분율, 기준일, 5% 건수, 빈 행, 링크 | 충족 | `ownership-read.test.ts`, `ownership.spec.ts`, QA 시나리오 1·2·4 |
| P4-12 상세 세 구획 값 정확 | 충족 | 단위·E2E 정확 문자열(2^53 초과 값 포함), QA 시나리오 5~7 |
| P4-13 출처 링크·"출처: 금융감독원 DART" | 충족 | 통합·E2E, QA 시나리오 8 |
| P4-14 `—`+"데이터 없음", 빈 상태, 잘못된 코드 5xx 없음 | 충족(기존 프레임워크 한계 1건) | 단위·E2E·QA 시나리오 10. 깨진 퍼센트 인코딩 경로의 500은 Next.js 기존 동작이라 이월 |
| P4-15 지분율 기준 라벨 분리 | 충족 | 라벨 상수·합산 없음 단위 테스트, E2E, 코드 리뷰 LOW 1 반영 |
| P4-16 D4-B 보유자 묶기 | 충족 | `ownership-view.test.ts` |
| P4-18 axe·가로 스크롤·`th scope`·키보드 | 충족 | `a11y`·`responsive` E2E(1280·375, 방문자·관리자), QA 시나리오 14~16 |
| P4-23 상세 읽기 p95 < 200 ms, EXPLAIN | 충족 | 상세 약 20 ms(무거운 회사 약 24 ms), 목록 약 11 ms. EXPLAIN은 `enable_seqscan=off`에서 PK 인덱스 사용 단언(자연 계획은 작은 표에서 순차 스캔 가능, DB 리뷰가 수용) |
| P4-25 이전 관심 회사 라벨, 데이터 계속 표시 | 충족(P4-M1 이월 종결) | 읽기 모델·E2E·QA 시나리오 3(목록의 "이전 관심 회사" 표와 상세 머리 배지, 갱신 버튼 없음) |
| 내비게이션 "지분 현황" | 충족 | E2E `aria-current`, QA 시나리오 13 |

### 인수 기준 상태 (P4-M1, 2026-12-17 기준)

| 인수 기준 | 상태 | 근거 |
| --------- | ---- | ---- |
| P4-1 가드·원장 1행·소프트 상한·쿼리 파라미터 | 충족 | `ownership-client.test.ts`(48), `refresh.test.ts` |
| P4-2 중단·소프트 상한 시 0회 호출, 해제 후 재개, 수동 요청 포함 | 충족 | `resume.test.ts`, `scheduler-ownership.test.ts`, 코드 리뷰 2회차 |
| P4-3 `013` → `no_data`, 실패 시 기존 데이터 보존 | 충족 | `refresh.test.ts`, 단위 파서 |
| P4-4 재실행 변경 0 | 충족 | `refresh.test.ts`(`xmin` 불변) |
| P4-5 정확 정수·소수, 0 대체 없음 | 충족 | `parse.test.ts`(84), `rows.test.ts`, `migration-0013.test.ts` |
| P4-6 정정(DS002 교체, `majorstock`·D001 최신본 표시) | 충족 | [ADR-120](../DECISIONS.md), `refresh.test.ts` |
| P4-7 호출 수 ≤ 공식 | 충족 | `sweep.test.ts`(회사 3곳 46행, 11곳 165 ≤ 154 + 11) |
| P4-8 회사당 활성 작업 1개, 409 | 충족 (`already_running`으로 문구 수정) | `route.test.ts`(병렬 8개 → 202 1·409 7) |
| P4-9 라우트 순서·응답, 방문자 페이로드 | 부분 충족 | 라우트 부분은 `route.test.ts`·E2E. 방문자 HTML·RSC에 관리자 컨트롤이 없음을 확인하는 부분은 컨트롤이 P4-M2에서 생기므로 P4-M2로 이월 |
| P4-19 `/status` 섹션, 관리자 전용 실패 | 충족 | `status-ownership.test.ts`, E2E, QA 2차 |
| P4-20 알림·전송 행 없음 | 충족 | `refresh.test.ts`, `worker-loop-smoke.test.ts` |
| P4-21 로그·오류에 키 없음 | 충족 | 보안 리뷰, 센티널 검사 테스트 |
| P4-22 마이그레이션·롤백 | 충족 | `migration-0013.test.ts`(12), `migration-rollback.test.ts`, DB 리뷰 |
| P4-25 이전 관심 회사 데이터 보존 | 부분 충족 | 데이터 보존·처리 제외는 충족. "이전 관심 회사" 라벨은 화면이 없어 P4-M2로 이월 |
| P4-26 새 공시 감지(D7-B), 회사당 1회 등록 | 충족 | `sweep.test.ts`, `plan.test.ts` |
| D11-c 공용 워커 루프 스모크 | 충족 | `worker-loop-smoke.test.ts` |


## 커밋

- 이슈 #105 P4-M0 스파이크(브랜치 `feature/105-p4m0-ownership-spike`): feature `75f777f` → develop 스쿼시 `0f594b6`(PR #106, `Refs #105`) → 릴리스 PR #107로 main `8b51da1`(`Closes #105`). 대체됨 (2026-12-16): ~~병합 후 기록~~ 기록 완료.
- 이슈 #111 P4-M1 지분 적재(브랜치 `feature/111-p4m1-ownership-ingest`): feature `963984d` → develop 스쿼시 `64552c1`(PR #112, `Refs #111`) → main `911db05`(PR #113, `Closes #111`). 대체됨 (2026-12-17): ~~병합 후 기록~~ 기록 완료.
- 이슈 #114 P4-M2 읽기 모델과 화면(브랜치 `feature/114-p4m2-ownership-screens`): feature `e94cd71` → develop 스쿼시 `100d3a9`(PR #115, `Refs #114`) → main `a3c13f2`(PR #116, `Closes #114`). 대체됨 (2026-12-17): ~~병합 후 기록~~ 기록 완료.
- 이슈 #117 P4-M3 차트·CSV·링크·골든 평가(브랜치 `feature/117-p4m3-ownership-finish`): feature `a5be9ce` → develop 스쿼시 `cff6284`(PR #118, `Refs #117`) → main `29b5b7e`(PR #119, `Closes #117`). 대체됨 (2026-12-17): ~~병합 후 기록~~ 기록 완료. 2회차 델타 최종 재검토: code `No blocking findings`, DB `No DB blockers`(위 "최종 재검토" 줄), 푸시 전 보안 검사 `No security blockers`.
- 이슈 #108 D11-a `/compare/statements` 선택기·폼 통합(브랜치 `feature/108-statements-selector`): feature `a60003d` → develop 스쿼시 `380577f`(PR #109, `Refs #108`) → main `773cbf8`(PR #110, `Closes #108`). 대체됨 (2026-12-17): ~~병합 후 기록~~ 기록 완료. 상세는 Phase 3 기록 참고.
- 이슈 #102 Phase 4 계획 문서(브랜치 `feature/102-phase4-plan`): feature `b77a01c` → develop 스쿼시 `5b7aec0`(PR #103) → main 병합 커밋 `43b67b0`(PR #104).

## 후속 작업

- 해결됨 (2026-12-17, 이슈 #120, 병합 전): Phase 4 이월 3건을 #120에서 닫았다. ① 깨진 퍼센트 인코딩 경로의 500(P4-M2 QA L1, #117 결정 7) → 프록시 400([ADR-129](../DECISIONS.md), 프로덕션 빌드 E2E로 확인). ② 한 번도 관심 회사가 아닌 회사의 "이전 관심 회사" 배지(#117 QA L5) → 구성원 이력이 있고 현재 관심 회사가 아닐 때만([ADR-130](../DECISIONS.md)). ③ 차트 #117 QA L3(375px 글자 약 9.5px)·L4(1280px 폭 576px 상한) → 375px 약 11.9px, 1280px 폭 672px·글자 15.1px(L4의 y축 0% 기준은 수용 유지). 상세는 [#120 기능 기록](2026-12-17-local-docker-deploy.md).

- 대체됨 (2026-12-16): ~~다음: `/compare/statements` 회사 선택기·폼 중복 제거 소형 이슈(D11-a)를 먼저 하고~~ D11-a는 이슈 #108로 구현·검증 완료(병합 후 기록 대기).
- 대체됨 (2026-12-17): ~~다음: P4-M1 계획~~ P4-M1(이슈 #111)은 구현·검증을 마쳤고 병합 후 기록 대기다.
- 대체됨 (2026-12-17): ~~다음: P4-M2 읽기 모델과 화면. 이월 항목: P4-9의 방문자 페이로드 확인과 P4-25 "이전 관심 회사" 라벨은 P4-M2에서 한다.~~ P4-M2(이슈 #114)로 구현·검증을 마쳤고 두 이월 항목은 닫혔다(병합 전).
- 대체됨 (2026-12-17): ~~다음: P4-M3(…)~~ P4-M3(이슈 #117)로 구현·검증을 마쳤고 Phase 4가 완료됐다(병합 전). P4-M2에서 이월(상태 갱신은 아래 "P4-M3 이월"): (1) 깨진 퍼센트 인코딩 경로(`/ownership/%E0%A4%A`)의 HTTP 500은 기존 Next.js 동작이라 전역 처리(선택)로 따로 다룬다(`/filings`·`/qa`도 동일). (2) 목록의 그룹 지분율 사유 표시는 단위 테스트로만 덮여 있다(E2E 시드에 해당 회사 없음, 코드 리뷰 LOW 2 수용). (3) `own_holder`가 10^5~10^6 행에 이르거나 `filing` 표가 매우 커지면 목록 쿼리의 자연 계획과 상세의 `LEFT JOIN filing`(전 `filing`을 읽는 병합·해시 조인, 104k행에서 p95 약 20 ms)을 `rcept_no = ANY(...)` 선필터나 중첩 루프로 바꾸는 것을 검토한다(DB 리뷰 관찰, 차단 아님). (4) 새 회귀 테스트가 수정 전 코드에서 실패하는지는 확인하지 않았다.
- 대체됨 (2026-12-17, [ADR-128](../DECISIONS.md)): ~~P4-M3: `hyslr` 연도 간격 {L, L−2, L−4}의 해 사이 0 아닌 보유자 검증~~ 검증했고 FAIL이어서 결정 8로 5개 연도를 모두 받는다.
- P4-M3 이월·수용(2026-12-17):
  - Phase 4 이후 일정은 문서에 없다(아래 "미해결 질문").
  - 병합·배포 뒤 첫 정기 스윕에서 기존 관심 회사의 `hyslr|L−1`·`hyslr|L−3`이 `initial`로 나타나 회사당 2회가 일회성으로 늘어난다. 개발 DB 스윕을 한 번 관찰해 원장으로 확인한다.
  - 결정 8 이후의 연도별 `hyslr` 적재를 실제 회사로 재검증하지 않았다(호출 예산 소진). 새 계획기는 테스트로만 덮는다.
  - 평가 DB `dart_api_eval`은 필요하면 `pnpm eval:own --phase=drop`으로 지운다.
  - 수용한 QA 낮음: L1(`'-` 비고), L2(미수집 연도를 잇는 선), L3(375 px 라벨 크기), L4(차트 폭·0% 기준 y 영역). 이월 L5: 관리자의 공시 페이지 열람 시 읽음 처리, 한 번도 관심 회사가 아니었던 회사의 알림 행 "이전 관심 회사" 배지.
  - 수용: 깨진 퍼센트 인코딩 경로의 500(결정 7). `getStatus: 시장 구분 일괄 갱신` 통합 테스트의 부하 시 불안정 1건(재현 안 됨).
  - 새 회귀 테스트가 수정 전 코드에서 실패하는지(변이 검사)는 확인하지 않았다(수용).
  - 추출기(`ownSectionKindOf`)는 실제 문서 8개로만 검증했다. 다른 회사 보고서 제목 변형은 새 평가 때 다시 확인한다.
- 개발 DB에 관심 회사 데이터가 생기면 스윕 anti-join(`listOwnershipSweepCorps`)과 `readOwnershipTriggers`를 `EXPLAIN`(ANALYZE 없이)으로 다시 확인한다. 회사가 수백 곳이 되면 트리거 읽기를 배치로 바꾼다(DB 리뷰 낮음).
- 수용한 위험: `majorstock`은 5% 공시 뒤 즉시가 아니라 이벤트 감지 또는 주간 갱신으로 반영된다(지연). D001은 주기적으로 다시 받지 않으므로 오래된 5% 보고의 정정은 수동 갱신으로만 따라온다. 관심 목록에서 빠진 회사의 `pendingManual` 표시는 다시 추가되거나 수동·`noop` 실행이 지울 때까지 남지만 무해하다. DART 아닌 오류가 이어지면 표시가 남아 15분 쿨다운마다 재시도한다. `unstorable_response`는 NUL 정리 때문에 종단 간 테스트로 유발할 수 없다(매핑만 테스트). `a11y.spec.ts:71`은 기본 30초 한계 부근에서 불안정했고 90초로 늘렸다.
- 개발 DB에 `filing`·관심 회사 데이터가 생기면 캐시로 `rcept_no` 조인과 관심 회사 규모를 0회 호출로 재측정한다.
- 후속 실행으로 `majorstock` 창이 이동 창인지 확인한다.
- P4-M1에서 `fin.fetch_full`과 새 지분 작업을 함께 덮는 워커 루프 스모크 테스트를 만든다(D11-c).
- 보류: `rcept_no` 스키마 변경(H6, D11-b), 임의 회사 관리자 온디맨드 조회(D1-B), 공시 상세의 구조화 5% 데이터(D6-B, P4-M0에서 `rcept_no` 조인이 확인되면 재검토).

## 미해결 질문

- 해소됨(P4-M0, 2026-12-16): DS004 이력 깊이(약 2년)·정정 규칙(`latest-only`), DS002 합계·특수관계인 행 형태, 응답 크기, "데이터 없음" 코드(`013`), 지분율 기준 차이, G8/G9, D2 최종 집합(4개 모두), 호출 공식(회사당 14회).
- 열림: `filing.rcept_no` 조인과 관심 회사 규모(개발 DB가 비어 있음), 2년 창이 이동 창인지 고정 시작점인지, 정정 규칙 근거가 쌍 1개뿐이라는 점, 기준 차이 표본 4쌍.
- 대체됨 (2026-12-17, [ADR-120](../DECISIONS.md), [ADR-122](../DECISIONS.md)): ~~오래된 5% 보고 메타데이터의 저장 형태와 정정 대체 방식~~ `own_filing_meta`(수치 없음, `bgn_de=20150101`)와 `superseded_at` 표시로 정했다.
- 열림(P4-M1 뒤): 개발 DB 스윕 `EXPLAIN`은 관심 회사 데이터가 생긴 뒤 다시 확인. 해결됨(2026-12-17): `.env.example`의 `OWNERSHIP_ENABLED=false` 설명에 보류된 수동 요청 재등록 예외를 적었다. `hyslr` 간격 검증은 P4-M3.
- 해결됨 (2026-12-17, 이슈 #114, [ADR-124](../DECISIONS.md)): ~~5% 보고 건수 창(P4-11)의 기간 정의~~ 최근 365일(KST, 오늘 포함)로 정했다.
- 해결됨(2026-12-17): P4-M2 최종 재검토 통과(위 검증 이력).
- 해결됨 (2026-12-17, [ADR-128](../DECISIONS.md)): `hyslr` 연도 간격 가정 검증(P4-M3) — FAIL, 5개 연도 수집으로 결정.
- 대체됨 (2026-12-17): ~~열림(P4-M3 뒤): Phase 4 이후 다음 작업(이월 항목 묶음, 배포 항목 등)의 순서와 범위는 사용자 결정이 필요하다. 2회차 델타 최종 재검토 결과와 커밋·PR 해시(병합 후 기록).~~ 이슈 #117 해시와 2회차 결과는 위에 기록했고, 이월 항목과 배포는 이슈 #120([기능 기록](2026-12-17-local-docker-deploy.md))이 맡았다.
- 열림: 결정 8 이후 `hyslr` 5개 연도 적재의 실제 회사 재검증(L−1/L−3 원장 행)과 스윕 `EXPLAIN`은 #120 병합 뒤 운영 작업(D3, 관심 회사 3~5곳, 첫날 호출 상한 300회)으로 진행 예정이며 아직 하지 않았다.
