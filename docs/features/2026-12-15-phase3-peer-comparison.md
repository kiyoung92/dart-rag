# Phase 3 회사 간 재무 비교

최종 수정: 2026-12-16

## 개요

상태: 진행 중 (이슈 #78 "Phase 3: 회사 간 재무 비교". 2026-12-15 사용자가 product-analyst 권장안 12개를 모두 채택해 제품 결정 D1–D12가 확정되었다. P3-M0 스파이크(이슈 #81)는 병합을 마쳤다(develop `626fade` PR #82, main `bffa2b9` 릴리스 PR #83). P3-M1 주요계정 일괄 적재(이슈 #84)는 병합을 마쳤다(develop `5df517e` PR #85, main `b62f867` 릴리스 PR #86, 개발 DB 마이그레이션 `0011` 적용). P3-M2 비교 읽기 모델과 UI(이슈 #87)는 병합을 마쳤다(feature `dc0b278` → develop 스쿼시 `d2ecb28` PR #88 → 릴리스 PR #89로 main `5cdc556`). P3-M3 전체 재무제표 조회(이슈 #90, 브랜치 `feature/90-p3m3-full-statements`)는 병합을 마쳤다(feature `dc07b9c` → develop 스쿼시 `732d045` PR #91 → 릴리스 PR #92로 main `ffb1186`, 2026-12-16). 병합 후 개발 DB `0012` 적용과 U12 실호출 재측정도 마쳤다([재측정 문서](../research/2026-12-16-p3-m3-full-statement-remeasure.md), 이슈 #93). 다음은 P3-M4 계획이었다. 대체됨 (2026-12-16): ~~다음은 P3-M4 계획이다~~ P3-M4(이슈 #96, 브랜치 `feature/96-p3m4-export-chart-eval`)는 병합을 마쳤다(feature `9ade1f3` → develop 스쿼시 `34c89fb` PR #97 → 릴리스 PR #98로 main `77d3bcb`, 2026-12-16). **Phase 3(P3-M0~M4) 구현이 완료되었다.** 이월 정리는 이슈 #99(브랜치 `feature/99-p3-carryover`)에서 진행했다(아래 "Phase 3 이월 정리 (#99)").)

앱을 실행하는 누구나 상장사 두 곳을 골라 최근 회계연도의 주요계정과 몇 가지 파생 비율을 나란히 본다. 모든 숫자는 출처 DART 공시로 추적할 수 있다. 관심 회사에 대해서는 전체 재무제표도 볼 수 있다.

관련 문서: [Phase 2 기능 기록](2026-12-10-phase2-report-qa.md), [의사결정 기록](../DECISIONS.md)([ADR-086](../DECISIONS.md), [ADR-028](../DECISIONS.md), 스파이크 결과 [ADR-087](../DECISIONS.md)~[ADR-090](../DECISIONS.md)), [P3-M0 스파이크 결과](../research/2026-12-15-p3-m0-spike.md), [요구사항](../REQUIREMENTS.md)

### 문제 정의와 목표

- 문제: Phase 1–2는 무엇이 공시되었는지와 보고서 한 건에 대한 질문 답변을 제공한다. 두 회사의 매출·마진·부채를 비교하려면 여전히 사업보고서 두 건을 열고 숫자를 손으로 옮겨야 한다. IR 성향 사용자는 재현 가능하고 출처가 있으며 수작업 전사가 필요 없는 "경쟁사 대비 우리 위치" 화면이 필요하다.
- 사용자 목표: (1) 두 회사의 핵심 숫자를 같은 기준과 같은 단위로 몇 초 안에 본다. (2) 연도별 추이(YoY)를 본다. (3) 각 숫자의 출처 공시를 열어 신뢰를 확인한다. (4) 주요계정으로 부족하면 전체 재무제표로 내려간다. (5) 표를 발표 자료나 스프레드시트로 가져간다(CSV).

## 요구사항

### 제품 결정 D1–D12 (사용자 확정 2026-12-15)

사용자가 12개 권장안을 모두 채택했다. 근거는 [ADR-086](../DECISIONS.md)에도 기록했다.

| ID  | 주제               | 선택                                                                                                                                                                                                | 선택 이유 / 검토한 대안                                                                                                                                       |
| --- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | 기간·보고서 유형   | A: 사업보고서(`reprt_code` 11011)만, 최근 5개 회계연도(초기 약 205회 호출). 스키마는 `reprt_code`를 유지해 분기는 설정으로 나중에 켠다                                                              | 연간 수치가 가장 비교 가능하고 첫 릴리스에 깔끔하다. 대안: B 분기 8개 추가(누적·분기 구분과 4분기 산출 복잡도), C 2015년 이후 전부(약 410회), D 3년                |
| D2  | 지표               | B: 원 주요계정 + 코드로 계산한 비율(영업이익률, 순이익률, 부채비율, 유동비율, 자기자본비율, ROE(기말 자본 기준)) + 매출액·영업이익·당기순이익 YoY, UI에 산식 표시                                      | 결정적이고 테스트 가능하다. 대안: A 원 계정만, C OpenDART 재무지표 API(존재·범위 미확인, P3-M0 교차 검증용으로만), D 사용자 정의 산식                          |
| D3  | 연결/별도          | A+B: 회사별로 연결 우선, 없으면 별도로 대체하고 배지와 "기준이 다름" 안내를 표시. 추가로 엄격 기준 토글 제공(URL 상태)                                                                              | 자회사가 없는 중소 상장사가 많아 A가 빈 비교를 막고 토글이 동일 기준 비교를 강제한다. 대안: C 연결만                                                          |
| D4  | 계정 정규화·Python | A+B, Python 없음: 비교는 `fnlttMultiAcnt`가 반환하는 고정 주요계정 집합을 계정명·재무제표 구분으로 TS enum에 매핑, 전체 재무제표는 `fnlttSinglAcntAll`의 표준 `account_id`로 TS 매핑 표를 써서 정렬 | 두 번째 런타임·워커·CI·의존성을 피한다. 대안: C Python 퍼지/ML 매핑, D LLM 매핑. P3-M0에서 비표준 행 비중이 크면 재검토하며 그 경우 새 ADR이 필요하다          |
| D5  | 일괄 적재 범위     | A: 전체 상장사(ADR-028 유지, 기간당 약 41회). "상장"의 기본 정의는 `corp.stock_code IS NOT NULL`이며 스파이크로 확정                                                                                 | 호출 비용이 사소하고 임의의 쌍을 비교할 수 있다. 대안: B 관심 회사만+필요 시, C 전체 최신 연도만                                                              |
| D6  | 갱신 일정          | A: 주 1회 당해·직전 회계연도 갱신(약 82회/주) + 관리자 "지금 갱신"(큐 등록만)                                                                                                                       | 단순하고 정정을 일주일 안에 반영한다. 대안: B 공시 시즌 일간, C 이벤트 기반(나중에 추가 가능), D 수동                                                          |
| D7  | 전체 재무제표      | B: 관심 회사는 전체 재무제표를 자동 선적재(약 55–110회), 그 외 회사는 관리자 버튼으로 조회. 방문자는 외부 호출을 일으키지 않는다                                                                     | 관심 회사는 항상 전체 재무제표가 있고 신뢰 경계가 유지된다. 대안: A 관리자 버튼만, C 방문자 트리거(ADR-005/AC27 위반, 새 ADR 필요), D 연기                      |
| D8  | 비교 UI            | B: 표 + 선택 지표 추세 인라인 SVG 차트 1개(새 의존성 없음, 표가 접근 가능한 대체물). 기본 단위 억원, 단위 선택기 제공                                                                                | 의존성 없이 시각적 설득력을 얻는다. 대안: A 표만, C 차트 라이브러리(ADR-008 승인 필요)                                                                        |
| D9  | 비교 대상          | A: 데이터가 적재된 상장사 두 곳이면 무엇이든. 관심 회사는 빠른 선택 칩으로 제공                                                                                                                     | ADR-028과 일치한다. 대안: B 한 곳 이상 관심 회사, C 둘 다 관심 회사                                                                                           |
| D10 | 내보내기           | B: CSV(UTF-8 BOM, 수식 주입 이스케이프, 원 단위 원화 그대로)                                                                                                                                        | IR 사용자가 표를 발표 자료·스프레드시트로 옮기고 비용이 낮다. 대안: A 없음, C CSV+XLSX(새 의존성)                                                             |
| D11 | LLM 사용           | A: 사용하지 않음                                                                                                                                                                                    | Phase 3의 가치는 정확한 숫자이며 LLM은 환각 위험과 GPU 부하만 늘린다. 대안: B AI 해설, C 보고서 간 질문                                                       |
| D12 | 저장된 비교        | A: 없음. URL이 곧 공유 가능한 상태                                                                                                                                                                  | 새 테이블·관리자 라우트가 필요 없다. 대안: B 워크스페이스별 저장 쌍                                                                                           |

안전 가정(분석가 분류 "가정해도 안전"): 비교 페이지는 Phase 1·2와 같이 공개 읽기 전용이며 모든 변경은 관리자 전용·큐 등록만이다(ADR-005/012/047/073). UI는 한국어이고 동작 결과는 `ResultDialog`, 빈 상태는 인라인(ADR-029), 대기 갱신은 `router.refresh()` 폴링(ADR-072). 흑자전환/적자전환/적자지속은 한국 재무 보고 관행을 따른다. 기간별 출처 링크와 "출처: 금융감독원 DART"를 표시한다.

### 범위

- 워커 전용 주요계정 일괄 적재: `fnlttMultiAcnt`(호출당 `corp_code` 최대 100개), ADR-028 준수. 모든 호출은 기존 가드(중단 + 소프트 상한)를 거치고 시도마다 `api_call_ledger` 행 1개를 쓴다. `SOFT_CAP_PURPOSES`(`src/core/opendart/guard.ts`)에 새 원장 목적을 추가한다.
- 출처 정보(`rcept_no`, 회계연도, 보고서 코드, 연결/별도, 통화, 기간 일자)를 가진 정규화된 주요계정 저장. 새 마이그레이션이 필요하며 스키마 마이그레이션은 사용자 승인이 필요하다(CLAUDE.md).
- 정기 갱신 + 관리자 "지금 갱신"(큐 등록만, ADR-005), 중복 제거.
- 저장된 값에서 TypeScript로 결정적으로 계산한 파생 비율과 UI의 산식 표시(D2).
- 비교 페이지(제안 `/compare?a={corp_code}&b={corp_code}`): 기존 회사 검색을 재사용하는 두 선택기(AC1), 비교 표, YoY, 단위 선택기, 기준 라벨, 누락 데이터 명시, 출처 링크.
- `fnlttSinglAcntAll`로 전체 재무제표 조회(ADR-007/028, D7). 가능하면 표준 `account_id`로 행 정렬.
- `/status` 적재 현황 구획. 배치별 진단은 관리자 전용(ADR-047 패턴).
- 선택: 인라인 SVG 추세 차트(D8), CSV 내보내기(D10).
- 테스트(단위·통합·E2E, axe 1280/375), README 절, 문서, 로컬 골든값 점검(P2-25와 같은 방식).

### 비범위

- Python 워커, ML·퍼지 계정 매핑(P3-M0가 필요함을 보이면 새 ADR로).
- 비교를 위한 LLM 사용(AI 해설, 자연어 비교 질문, LLM 계정 매핑).
- 세 곳 이상 비교, 업종 평균, 동종 그룹 순위, 스크리너.
- 주가, 시가총액, 밸류에이션 배수(PER/PBR): OpenDART가 제공하지 않는다(ADR-003).
- DS005 구조화 공시 데이터(G7), Phase 4 지분 데이터.
- 방문자가 유발하는 OpenDART 호출(ADR-005/AC27 위반).
- 저장된 비교, 비교 이력, 재무 변경 알림, Slack.
- XLSX 내보내기(새 프로덕션 의존성, ADR-008).
- Phase 1/2 동작, 관심 회사 한도, `EXTRACTOR_VERSION` 변경.
- 통화 환산(환율).
- 공개 페이지 전반의 요청 제한(기존 이월 Q5).

### 사용자 시나리오

- S1: 일괄 적재가 켜져 있고 중단·소프트 상한이 없을 때, 정기 갱신이 돌면 설정된 각 기간에 데이터가 있는 모든 상장사의 주요계정이 저장되고 `/status`가 적재 현황과 마지막 성공 갱신 시각을 보인다.
- S2: 두 회사 모두 적재되어 있을 때, 방문자 또는 관리자가 `/compare`에서 A와 B를 고르면, 설정된 회계연도의 고정 주요계정 표(승인된 비율 포함)가 선택 단위로 두 회사 모두에 대해 YoY와 기간별 출처 링크와 함께 표시된다.
- S3: 비교를 열어 둔 사용자가 URL을 복사해 새 탭에서 열면 같은 두 회사·단위·기준이 표시된다.
- S4: 로그인하지 않은 방문자가 비교를 둘러볼 때 작업, OpenDART 호출, LLM 호출이 생성되지 않는다.
- S5: 회사 A는 연결, 회사 B는 별도 재무제표만 공시할 때, 각 회사 열에 기준(연결/별도)이 표시되고 기준이 다르다는 안내가 나온다.
- S6: 한 회사에 계정(예: 금융업의 매출액)이나 연도(최근 상장)가 없을 때, 해당 칸은 접근 가능한 "데이터 없음" 라벨이 있는 "—"이며 0이 아니다.
- S7: 비율의 분모가 0 또는 음수(예: 자본잠식)일 때, 칸은 사유와 함께 "—"를 보이며 Infinity, NaN, 오해를 부르는 백분율은 없다.
- S8: 회사가 이전 값을 바꾸는 [기재정정] 보고서를 내면, 다음 갱신 후 저장 값과 출처 링크가 최신 `rcept_no`를 가리킨다.
- S9: 일일 소프트 상한이나 DART 중단이 적재 중간에 걸리면, 해제된 뒤 수동 조치 없이 미완료 배치부터 재개하고 그 실행에서 이미 끝난 배치는 다시 호출하지 않는다.
- S10: URL에 알 수 없는 `corp_code`, 같은 회사 두 번, 데이터 없는 회사가 있으면 인라인 메시지로 문제를 설명한다(500·ResultDialog 없음, ADR-029).
- S11: 관리자가 전체 재무제표가 적재되지 않은 비교를 보고(D7이 관리자 조회를 허용) 조회 동작을 누르면, 작업이 큐에 등록되고(202) ResultDialog가 확인하며 대기 상태가 표시되고, 작업이 끝나면 전체 재무제표 보기에서 두 회사의 재무제표가 표준 계정끼리 정렬되어 보인다.
- S12: 내보내기가 켜져 있을 때 CSV를 내려받으면 Excel에서 한글이 깨지지 않고 화면에 보이는 값과 정확히 같은 값을 담는다.
- S13: 375px 화면이나 키보드만 쓰는 경우, `/compare`는 페이지 수준 가로 스크롤이 없고 모든 컨트롤이 키보드로 동작하며 표를 스크린 리더로 읽을 수 있다.

### 인수 기준

(연결 시나리오는 괄호 안)

- P3-1: 일괄 적재기는 `fnlttMultiAcnt`를 쉼표로 구분한 `corp_code` 최대 100개와 `bsns_year`, `reprt_code`로 호출한다. 모의 서버 테스트가 쿼리 문자열을 단언한다. HTTP 시도마다 새 목적의 `api_call_ledger` 행이 정확히 1개 쓰이고 그 목적이 `SOFT_CAP_PURPOSES`에 있다. (S1, S9)
- P3-2: 상장사 N개의 모의 모집단에서 한 기간 실행은 재시도를 제외하고 정확히 `ceil(N/100)`회 성공 호출한다. 같은 응답으로 다시 실행하면 값 행 변경이 0이다. (S1)
- P3-3: 소프트 상한이나 중단이 활성이면 적재기는 더 이상 HTTP 호출을 하지 않고 지연 상태를 기록한다. 해제되면 스케줄러가 수동 조치 없이 재개하고 그 실행에서 끝난 배치는 다시 호출하지 않는다(시계와 모의를 쓰는 통합 테스트). 추가(P3-M0, [ADR-087](../DECISIONS.md)): HTTP 200이지만 JSON이 아니거나 DART 상태가 없는 응답(실측 `text/html` 오류 페이지)은 `no_data`가 아닌 실패이며, 같은 배치를 50개씩 둘로 나누어 다시 요청하고 시도마다 원장 행을 쓴다(모의 서버가 같은 응답을 재현). (S9)
- P3-4: "데이터 없음"을 뜻하는 배치 응답(상태 코드 `013`, 스파이크로 확인)은 해당 배치·기간의 데이터 없음으로 기록한다. 실패로 세지 않으며 다음 배치는 계속 실행된다. 같은 배치에서 일부 회사만 데이터가 있으면 응답은 `000`이고 데이터 없는 회사는 행이 없다(오류 아님). `021`(101곳 이상)은 설정 오류로 분류하며 HTML-200은 P3-3처럼 실패다. (S1, S6)
- P3-5: 금액은 정확한 정수(bigint 또는 numeric, float 금지)로 저장한다. 쉼표, `-`, 빈 문자열, 음수를 담은 픽스처 문자열은 정확한 정수 또는 NULL로 해석되며 0으로 해석되지 않는다(실측 형식: 쉼표 포함 숫자, 숫자만, 대시 한 글자, `-`로 시작하는 음수, 빈 문자열은 없음). 저장 행마다 `corp_code`, `bsns_year`, `reprt_code`, 기준(`fs_div`), 계정 키(`sj_div`+`account_nm`), 통화, `rcept_no`, 기간 일자(`thstrm_dt`)를 가진다. (S1, S6)
- P3-6: 같은 회사·기간·기준의 이후 응답이 다른 `rcept_no`를 담으면 저장 값과 표시 출처 링크가 새 `rcept_no`로 바뀐다(원본과 [기재정정] 픽스처). (S8)
- P3-7: 회사 2개와 설정된 연도의 픽스처에서 `/compare?a=&b=`는 고정 순서의 고정 계정 행과 회사별 회계연도당 1열을 보인다. 값은 문서화된 단위 환산과 반올림 규칙 적용 후 픽스처와 같다(E2E). (S2)
- P3-8: 모든 파생 비율은 문서화된 산식에 대한 단위 테스트가 있다. 분모 0, 또는 ROE와 부채비율에서 자본이 음수이면 사유와 함께 "—"를 보인다. 렌더된 페이지의 HTML 검사에서 NaN, Infinity, -0이 발견되지 않는다. (S7)
- P3-9: YoY는 두 값이 모두 양수이면 백분율을 보인다. 부호가 바뀌면 백분율 대신 흑자전환, 적자전환, 적자지속 라벨을 보인다. 전년 값이 없으면 "—"(부호의 모든 조합에 대한 단위 테스트). (S2, S7)
- P3-10: 각 회사 열에 기준 라벨(연결/별도)이 있다. D3의 대체 규칙이 적용되면 기준이 다르다는 안내가 눈에 띄게 표시된다. 기준 토글을 제공하면 그 상태가 URL에 나타난다. (S5, S3)
- P3-11: 없는 계정이나 기간은 접근 가능한 이름 "데이터 없음"이 있는 "—"로 렌더되며 "0"이 아니다. 데이터가 전혀 없는 회사는 인라인 빈 상태로 렌더된다(매출액이 없는 픽스처의 E2E). (S6)
- P3-12: 어느 회사든 통화가 KRW가 아니면 각 열이 통화를 표시하고 회사 간 차이·비율 열은 안내와 함께 "—"를 보인다. 같은 회사의 YoY는 계속 계산한다(USD 픽스처). (S2, S6)
- P3-13: 선택기는 기존 회사 검색을 재사용한다. 두 선택기는 같은 회사를 고를 수 없다. `/compare?a=&b=&unit=`를 새로고침하면 같은 상태가 복원된다. 알 수 없거나 형식이 틀린 `corp_code`는 인라인 메시지를 렌더하고 5xx를 내지 않는다(E2E). (S3, S10)
- P3-14: 방문자가 `/compare`(활성이면 내보내기 포함)를 보아도 작업, `api_call_ledger`, `llm_call` 행 수가 변하지 않는다(통합 테스트). 기존 ESLint/정적 가드가 새 웹 모듈을 포함해 웹 프로세스가 OpenDART를 호출하지 못하게 한다. (S4)
- P3-15: 전체 재무제표 조회와 "지금 갱신" 관리자 라우트는 기존 순서대로 401 → 403 → 429 → 업무 오류를 검사한다. 성공은 202 `{jobId}`를 반환한다. 이미 대기 중이거나 실행 중인 조회는 409를 반환하고 두 번째 작업을 만들지 않는다(동시성 테스트). 방문자의 HTML과 RSC 페이로드에는 관리자 컨트롤이 없다. (S11, S4)
- P3-16: 전체 재무제표 보기는 재무제표 유형별로 행을 묶고 보고된 계정명을 보이며, 두 회사가 같은 표준 `account_id`를 가진 행만 정렬한다. 표준 계정 id가 없는 행은 회사별 비정렬로 나열한다(픽스처 테스트). (S11)
- P3-17: 각 기간 열은 출처 공시로 연결한다. 해당 공시가 저장되어 있으면 기존 `/filings/{rceptNo}`, 아니면 `DART_VIEWER_URL_TEMPLATE`의 DART 뷰어 URL이다. 페이지에 "출처: 금융감독원 DART"를 표시한다. (S2, S8)
- P3-18: `/status`는 적재된 기간마다 데이터가 있는 회사 수, 마지막 성공 갱신(KST), 현재 실행 상태를 보인다. 배치별 오류 코드는 관리자 전용이며 방문자 HTML과 RSC 페이로드를 검사하는 테스트가 있다(ADR-047). (S1, S9)
- P3-19: 스케줄러는 D6에 따라 중복 제거 키로 갱신을 등록하므로 일괄 적재 작업은 최대 1개만 활성이다(통합 테스트). (S1, S8)
- P3-20: (D10 = B) CSV 라우트는 DB만 읽는다. 출력은 UTF-8 BOM으로 시작하고 화면 값을 원 단위 원화로 담는다. `=`, `+`, `-`, `@`, 탭, CR로 시작하는 텍스트 셀은 `'`를 앞에 붙이고 숫자 셀은 일반 숫자로 유지한다(단위 테스트). (S12)
- P3-21: `/compare`(와 전체 재무제표 보기)는 1280과 375에서 axe serious/critical이 0이고 375에서 페이지 수준 가로 스크롤이 없다. 넓은 표는 포커스 가능하고 라벨이 있는 영역 안에서 스크롤한다. 머리글은 `<th scope>`를 쓴다. 차트가 있으면 표나 텍스트 대체물이 있다. (S13)
- P3-22: 전체 모집단 픽스처(상장사 약 4,023개 × 설정 기간 × 기준 2개 × 주요계정 집합)에서 비교 읽기 쿼리의 p95가 200 ms 미만이며 `EXPLAIN`으로 확인한다(ADR-052와 같은 관례). (S2)
- P3-23: D1-A의 최초 적재 1회는 성공 호출 최대 `ceil(N/100) × 5`회(N=4,023에서 약 205회)이며 모의 통합 테스트에서 원장으로 측정한다. 로그와 `jobs.last_error`에 키나 응답 본문이 없다. (S1)
- P3-24: 로컬 골든 점검(CI 아님, P2-25와 동일): 실제 회사 3곳 이상 × 회계연도 2개에서 저장된 주요계정 값이 각 사업보고서의 수치와 정확히 또는 문서화된 반올림 이내로 일치한다. 결과는 `docs/research/`에 기록한다. (S2)
- P3-25: 새 마이그레이션은 빈 DB와 `0010` 상태의 DB 모두에 적용된다. 문서화된 수동 롤백 SQL을 0004–0010 관례대로 통합 테스트로 검증한다. (S1)

### 예외 상황과 비기능 사항

- API 예산: 상장사 N≈4,023(S1 스파이크의 비공백 `stock_code` 수)에서 기간당 약 41회. 연간 5개 기간 약 205회, 2개 연도 주간 갱신 약 82회/주, 분기 데이터 추가 시 분기당 약 41회. `DART_DAILY_SOFT_CAP` 10,000에 비하면 작다. 전체 재무제표는 회사·기간·기준당 정확히 1회(`fs_div` CFS/OFS를 각각 호출, 한 호출은 약 57–115 KB, 120–230행)이며 관심 회사 11곳 × 5년 × 기준 1–2개 약 55–110회. 스파이크 측정: N=4,025, 41배치, 5개 연도 205회, p50 지연 기준 약 137초(추정). 폴링이 우선순위를 유지해야 하므로 일괄 작업은 음수 우선순위(`market_sync`의 -10처럼)를 쓴다.
- 응답 크기: ADR-037이 JSON 응답을 10 MiB로 제한한다. 측정: 100개 회사 한 응답은 약 1 MB(p50 996 KB, 최대 1.24 MB, 상한의 11.8%)이므로 배치 100을 유지한다. 초과하면 상한을 조용히 올리지 말고 배치 크기를 줄인다.
- 금융업(은행·보험·증권)은 매출액이 없는 경우가 많고 `영업이익` 대신 `영업이익(손실)`이 있다(신한지주, 삼성화재해상보험, 미래에셋증권 확인). 요구: 0이 아니라 누락("—")으로 표시하고 두 영업이익 이름을 같은 지표로 묶는 규칙을 정한다.
- 12월 결산이 아닌 회사: 2025 응답에서 50곳이 12월 31일이 아닌 기간 종료일을 가진다(3·6·8·9·11월). 열마다 기간 종료일을 표시한다(필드 `thstrm_dt`, BS는 `YYYY.MM.DD 현재`, IS는 `YYYY.MM.DD ~ YYYY.MM.DD`). 2026 사업연도 요청이 3월 결산 회사 1곳의 행을 반환했다(`013` 아님).
- 분기 보고서(선택 시): 3분기 응답에서 `IS` 행에만 누적 필드 `thstrm_add_amount`가 있고 `thstrm_amount`는 3개월 값으로 추정한다(776행 모두 누적 값과 다르다, 단 `thstrm_dt`는 누적 기간 `2025.01.01 ~ 2025.09.30`을 표시한다, `BS`에는 없음). 4분기는 단독 보고되지 않는다. 그래서 MVP에서 분기를 쓰지 않는다(D1).
- 신규 상장·상장폐지, 코넥스, 스팩, 리츠는 데이터가 일부이거나 없을 수 있다. 실측: `stock_code`가 있는 4,025곳 중 2025 데이터가 있는 곳은 2,715곳이다(실패한 배치 29의 100곳을 뺀 실측 분모 3,925곳 기준 69.2%, 요청 기준 67.5%). "상장" 정의는 [ADR-088](../DECISIONS.md)로 확정했다. KRW가 아닌 회사 21곳(USD, CNY, JPY)이 있다.
- 정정([기재정정])은 값을 바꾼다. 최신 버전과 `rcept_no`를 유지하며 이력은 만들지 않는다([ADR-089](../DECISIONS.md)). 실측: API가 최신 정정본의 `rcept_no`만 반환한다.
- 동시성: 사용자가 보는 동안 갱신이 행을 다시 쓸 수 있다. 읽기는 페이지 렌더당 일관된 스냅샷이어야 한다(ADR-051 패턴). 일괄 작업은 중복 제거되고 관리자 조회는 이미 활성이면 409를 반환한다.
- 숫자 표시: 억원 환산은 소수 첫째 자리까지 반올림(제안), 정확한 원 단위는 CSV에 있다. 음수는 부호로 표시하며 색에만 의존하지 않는다(접근성).
- 보안: 새 공개 읽기 표면(쿼리 파라미터를 받는 GET 페이지). `corp_code`는 8자리 숫자로 검증하고 알려진 단위·기준 값만 허용한다. 모든 값은 텍스트 노드로 렌더한다. CSV 수식 주입 이스케이프. 웹에서 새 외부 호출 경로 없음. 새 관리자 라우트는 기존 CSRF/`X-Requested-With`/요청 제한 체인을 거친다. 매 사이클 보안 리뷰(사용자 규칙).
- 데이터 보존: 저장 값은 무기한 유지한다. 원본 응답 저장(`fin_raw_statement`, ADR-007)은 100개 배치당 약 1 MB, 연도당 약 41 MB(5개 연도 약 200 MB, 추정)이므로 보존 정책은 P3-M1 계획에서 정한다.
- 하위 호환: Phase 1/2 동작은 바뀌지 않는다. 업그레이드 순서는 웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작. 원장 목적에는 DB CHECK가 없어(ADR-019) DDL이 필요 없다.
- 법적(G10, 열림): 재무 데이터를 저장·표시하는 것은 검토한 약관이 금지하지 않는다. 상업적 이용 FAQ는 사용자 확인이 남아 있다. "출처: 금융감독원 DART"를 유지한다.
- 빈 상태(인라인, ADR-029): 재무 데이터를 아직 불러오지 않음("재무 데이터를 아직 불러오지 않았습니다", 관리자에게는 갱신 안내), 데이터 없는 회사, 두 번째 회사 미선택.
- 로딩 상태: `/compare`는 DB에서 서버 렌더되므로 클라이언트 스피너가 필요 없다. 대기 중인 전체 재무제표 조회는 대기 라벨을 보이고 `router.refresh()` 폴링으로 갱신한다(ADR-072 패턴).

## 구현 계획

계획 단계다. solution-planner 계획은 아직 없다. 분석가가 제안한 마일스톤은 아래와 같고 P3-M0 스파이크 결과 후 확정한다. 보안 리뷰는 매 사이클 수행한다(사용자 규칙). 새 마이그레이션이 있으므로 DB 리뷰와 사용자 승인이 필요하다. 사용자에게 보이는 변경(`/compare`, `/status`)이 있으므로 QA가 필요하다.

### 마일스톤

| 마일스톤 | 내용                                                                                                                                                                       | 상태 |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| P3-M0    | 스파이크(제품 코드 없음). 아래 체크리스트의 모든 [SPIKE] 항목. OpenDART 호출 예산 ≤150회(실제 99회). 결과는 [스파이크 문서](../research/2026-12-15-p3-m0-spike.md)와 ADR-087~090 | 완료 (병합됨, 이슈 #81) |
| P3-M1    | 주요계정 일괄 적재. 마이그레이션(`fin_*` 테이블), `fin.bulk_load` 작업(배치, 상한·중단 시 재개, 정정 처리), 새 원장 목적, 스케줄러 갱신과 관리자 갱신 라우트, `/status` 현황 | 완료 (병합됨, 이슈 #84, PR #85·#86) |
| P3-M2    | 비교 읽기 모델과 UI. 비율·YoY 엔진, `/compare` 페이지, 선택기, URL 상태, 단위, 기준, 누락 데이터, 출처 링크, axe 1280/375, 전체 모집단 데이터 성능 점검                      | 완료 (병합됨, 이슈 #87, PR #88·#89) |
| P3-M3    | 전체 재무제표 조회. `fin.fetch_full` 작업, D7의 트리거(관심 회사 자동 선적재 + 관리자 버튼), `account_id` 정렬 보기, 원본 저장(ADR-007의 `fin_raw_statement`)                | 완료 (병합됨, 이슈 #90, PR #91·#92) |
| P3-M4    | 내보내기·차트·평가·하드닝. CSV와 SVG 차트(D8, D10), 실제 보고서 대비 골든값 평가, 새 표면 보안 리뷰, README와 문서                                                         | 완료·병합 (이슈 #96, PR #97·#98) |

### P3-M1 구현 계획 (이슈 #84, 2026-12-15)

- 플래그: `보안 리뷰`: 필요(사용자 규칙으로 매 사이클). `DB 리뷰`: 필요(마이그레이션 `0011`). `QA`: 필요(`/status` 화면과 관리자 버튼).
- 사용자 결정(모두 권장안): 마이그레이션 `0011` 승인, 원본 응답 저장 없음([ADR-094](../DECISIONS.md)), 회계연도 창 `L` = KST 연도 − 1 / 첫 적재 `L…L−4` / 주간 갱신 `{L, L−1}`([ADR-091](../DECISIONS.md)), 관리자 갱신 버튼을 P3-M1에 포함([ADR-095](../DECISIONS.md)).
- 계획 기본값: `thstrm`만 저장, 알 수 없는 계정은 개수만 세고 버림, 금액 `bigint`([ADR-093](../DECISIONS.md)), 최소 분할 25([ADR-092](../DECISIONS.md)), `FIN_BULK_ENABLED` 기본 true, 423·감사 행 없음, 큐 `fin.bulk_load`.
- 소유: backend-developer(스키마·마이그레이션·`src/core/financials/*`·클라이언트·큐·스케줄러·라우트·`/status` 쿼리), frontend-developer(`FinBulkStatus`, `/status` 섹션, `AdminStatusActions` 버튼).

### P3-M2 구현 계획 (이슈 #87, 2026-12-15)

- 플래그: `보안 리뷰`: 필요(사용자 규칙으로 매 사이클, 새 공개 JSON 라우트). `DB 리뷰`: 필요(읽기 쿼리·검색 필터, 마이그레이션 없음). `QA`: 필요(`/compare` 화면).
- 사용자 결정 U1–U6(모두 권장안):
  - U1: 당기순이익은 `net_income`만 쓴다(`net_income_secondary`는 실측 22,952쌍 100% 동일하므로 무시).
  - U2: 영업이익은 `operating_income_loss`를 먼저 쓰고 해당 행에 금액이 없으면 `operating_income`을 쓴다. 원문 계정 `영업이익(손실)`을 쓴 회사·연도는 각주로 알린다.
  - U3: 핵심 21행 고정 순서(손익 3, 재무상태 9, 증감률 3, 비율 6).
  - U4: 억원은 소수 첫째 자리까지, 0에서 먼 쪽으로 반올림(half away from zero), `-0` 없음. 증감률(YoY) %는 이전·당기 값이 모두 양수일 때만 표시한다.
  - U5: 기준(`basis`)은 `auto`(회사·연도 열마다 연결 우선, 없으면 별도) 또는 엄격 `cfs`/`ofs` 토글이다.
  - U6: "차이 (A − B)" 열은 가장 최근 연도에만 둔다. 레이아웃은 연도 우선(year-major)이고 내비게이션 라벨은 "재무 비교"다.
- 마이그레이션 없음, 보조 인덱스 없음, 새 의존성 없음([ADR-102](../DECISIONS.md)).
- 소유: backend-developer(`src/lib/compare-query.ts`, `compare-format.ts`, `compare-metrics.ts`, `src/server/queries/compare.ts`, `src/server/contracts.ts` 재노출, `src/core/master/search.ts`의 `requireFinancials`, 공개 검색 라우트), frontend-developer(`src/app/compare/page.tsx`, `src/components/compare/*`, `CompanySearch` 선택 props, `NavLinks`), test-engineer(테스트·시드·행렬), documentation-manager(README 라우트 행 포함 문서).
- 결정 기록: [ADR-096](../DECISIONS.md)~[ADR-102](../DECISIONS.md).

### P3-M3 구현 계획 (이슈 #90, 2026-12-16)

- 플래그: `보안 리뷰`: 필요(새 관리자 변경 라우트, 외부 출처 데이터의 저장·공개 렌더링, 원본 저장, 사용자 규칙으로 매 사이클). `DB 리뷰`: 필요(마이그레이션 `0012`, jsonb upsert, 스윕 쿼리, 롤백 SQL). `QA`: 필요(`/compare/statements`, 관리자 버튼과 폴링, `/compare` 링크).
- 사용자 결정 U1–U12(모두 권장안):

| ID  | 주제 | 선택 |
| --- | ---- | ---- |
| U1  | 마이그레이션 | `0012` 승인(create-only), 개발 DB는 `pg_dump` 뒤 적용 |
| U2  | 원본 저장 | `fin_raw_statement`에 파싱한 응답 jsonb를 `rcept_no`별로 무기한 보존, 화면·라우트에는 노출하지 않음 |
| U3  | 저장 모양 | `(회사, 연도, 보고서, 기준)`당 스냅숏 한 행에 행 배열 jsonb(금액은 십진 문자열) |
| U4  | 범위 | 최근 5개 회계연도 × 보고서 11011 × CFS·OFS 모두 |
| U5  | 트리거·주기 | 스케줄러 스윕만(관심 회사 추가 트랜잭션 훅 없음), `{L, L−1}` 주 1회, 그 밖은 1회, 실패 쿨다운 15분 → 1시간 → 6시간 → 24시간, 제거해도 데이터 유지 |
| U6  | 관리자 조회 | 회사별 버튼(그 회사의 5년 창 전체, 최대 10회), 423·감사 행 없음 |
| U7  | 보기 위치 | 새 페이지 `/compare/statements`, `/compare`에서 링크 |
| U8  | 자본변동표 | 저장하되 표시하지 않음 |
| U9  | IS·CIS | 한 탭으로 합쳐 정렬 |
| U10 | `/status` | 변경 없음 |
| U11 | 표시 규칙 | 값만(차이 열·비율 없음), 회사별 통화·단위 라벨, 같은 단위·기준 선택기, 기본 연도는 데이터가 있는 최근 연도 |
| U12 | 병합 후 실호출 | 비표준 `account_id` 비중 재측정과 스모크 테스트용 약 20회 승인. 2026-12-16 14회 실행 완료([재측정 문서](../research/2026-12-16-p3-m3-full-statement-remeasure.md)) |

- 계획 기본값: 새 원장 목적 `fin_full`(`SOFT_CAP_PURPOSES`), `FIN_FULL_ENABLED` 기본 true(자동 등록만 끔, 핸들러는 항상 등록), 큐 우선순위 −10, 디듀프 키 `fin.fetch_full:<corpCode>`, 오류 계약 400/404/409/202.
- 소유: backend-developer(클라이언트·스키마·마이그레이션·`src/core/financials/full-*`·`fetch-full.ts`·큐·핸들러·스케줄러·라우트·`src/lib/full-statement-*`·`src/lib/fin-full.ts`·`src/server/queries/full-statements.ts`·README·`DATA_MODEL.md` 롤백 블록), frontend-developer(`/compare/statements` 페이지, `FullStatementTable`, `FullStatementFetchButton`, `FullStatementPoller`, `/compare` 링크), test-engineer(테스트·픽스처·행렬).
- 결정 기록: [ADR-103](../DECISIONS.md)~[ADR-107](../DECISIONS.md).

### P3-M4 구현 계획 (이슈 #96, 2026-12-16)

- 플래그: `보안 리뷰`: 필요(새 공개 파일 다운로드 라우트의 CSV 수식 주입·`Content-Disposition`·캐시, 차트의 외부 회사 이름 렌더링, 개발 DB를 읽고 OpenDART를 제한 호출하는 로컬 평가 경로, 사용자 규칙으로 매 사이클). `DB 리뷰`: 필요하나 가볍게(스키마·마이그레이션 없음. H3가 기존 스냅숏이 덮어써지는 조건을 바꾸고, H7이 읽기 쿼리를 바꾸며, 평가가 개발 DB에 읽기 전용 연결을 추가). `QA`: 필요(차트, 지표 폼, CSV 링크·다운로드, H7 안내).
- 사용자 결정 1–11(2026-12-16, 모두 권장안 승인):

| ID | 주제 | 선택 |
| -- | ---- | ---- |
| 1 | CSV 배치 | 긴 형식(값 하나가 한 줄, 12열) |
| 2 | CSV 값 | 금액은 보고 통화의 정확한 정수, 비율은 화면과 같은 소수 첫째 자리, 전환·빈 셀은 값 비움 + 비고 |
| 3 | CSV 범위 | `/compare`만 |
| 4 | 파일 이름 | ASCII `compare-{a}[-{b}]-{basis}.csv` |
| 5 | 공개 라우트 요청 제한(Q5) | 앱에 두지 않고 프록시/WAF에 맡김([ADR-100](../DECISIONS.md)) |
| 6 | 차트 지표 | 18개(금액 12 + 비율 6), 기본 매출액, 통화가 섞이면 금액 차트 없음 |
| 7 | P3-24 정답 출처 | 실제 사업보고서 `document.xml`(상한 10회, 예상 8회) + 0회 크로스체크 |
| 8 | 평가의 개발 DB 접근 | 개발 DB `dart_api`를 읽기 전용 트랜잭션으로 읽음(새 가드) |
| 9 | 골든 회사 | 삼성전자·현대해상·써니전자·코오롱티슈진 × 2024·2025 |
| 10 | 하드닝 범위 | H1, H3, H7(안내만), H17, H19 포함, 나머지 보류 |
| 11 | H8 | 조용한 기본값 유지(수용) |

- 설계: [ADR-108](../DECISIONS.md)(CSV), [ADR-109](../DECISIONS.md)(차트), [ADR-110](../DECISIONS.md)(골든 평가), [ADR-111](../DECISIONS.md)(H3), [ADR-112](../DECISIONS.md)(H7·H19), [ADR-113](../DECISIONS.md)(하드닝 범위). 마이그레이션 없음, 새 의존성 없음.
- 소유 구분: 백엔드(`compare-query`·`compare-metrics`·`compare-csv`·내보내기 라우트·`client.ts`·`full-statements`·`full-statement-view`·`scripts/eval/fin-golden*`·`package.json`·`README.md`), 프런트엔드(`compare-chart`·`CompareChart`·`CompareOptions`·`CompareSelector`·`/compare` 페이지), 테스트 엔지니어(테스트·시드·가드 갱신, 블라인드 라벨링은 DB 접근 없는 별도 호출).

### P3-M0 스파이크 체크리스트 ([SPIKE] 항목, 호출 ≤150회)

- [x] `fnlttMultiAcnt`: 엔드포인트 이름과 파라미터(`corp_code` 쉼표 목록 ≤100, `bsns_year`, `reprt_code`), 한 응답이 연결과 별도를 모두 담는지. → 가설 그대로 동작, 한 응답에 CFS·OFS 모두(2,715곳 중 CFS·OFS 2,141, CFS만 13, OFS만 561). 101곳은 `021`. HTML-200 결정적 실패 1건 발견. [1절](../research/2026-12-15-p3-m0-spike.md#1-fnlttmultiacnt-요청과-응답-형태)
- [x] 응답 필드: 계정명, 재무제표 구분, 당기/전기/전전기 금액, 누적 금액 필드, 기간 일자, 통화, `rcept_no`, 정렬. → 모두 확인(`account_id` 없음, 연간에는 누적 필드 없음, 3분기 `IS`에만 `thstrm_add_amount`). [1절](../research/2026-12-15-p3-m0-spike.md#1-fnlttmultiacnt-요청과-응답-형태)
- [x] 반환되는 주요계정의 정확한 목록. → 64개 항목(CFS 32 + OFS 32), `ord` 포함. [2절](../research/2026-12-15-p3-m0-spike.md#2-주요계정-목록)
- [x] 상장사 4,023곳에 대한 2020–2025 범위 커버리지와 "데이터 없음"을 뜻하는 상태 코드(013?). → 상태 코드 `013`. 2025 전체 모집단 4,025곳 중 2,715곳(실측 분모 3,925곳 기준 69.2%, 배치 29의 100곳은 미측정), 2020–2024는 표본 배치 4개 63.8~67.5%(표본 편향 주의). [3절](../research/2026-12-15-p3-m0-spike.md#3-커버리지), [4절](../research/2026-12-15-p3-m0-spike.md#4-상태-코드)
- [x] 금융업, KRW 외 통화, 12월 결산이 아닌 회사의 동작. → 금융업은 매출액 대부분 없음·`영업이익(손실)`, 비KRW 21곳, 비12월 결산 50곳. [5절](../research/2026-12-15-p3-m0-spike.md#5-금융업krw-외-통화12월-결산이-아닌-회사)
- [x] 응답 크기 대 10 MiB 상한, 호출 지연과 전체 소요 시간. → 최대 1.24 MB(11.8%), 전체 적재 추정 약 137초. [6절](../research/2026-12-15-p3-m0-spike.md#6-응답-크기와-지연)
- [x] `fnlttSinglAcntAll`: 필수 기준 파라미터, `account_id` 형식, 비표준 계정 비중, 포함되는 재무제표 유형. → `fs_div` 파라미터(미지정 호출은 시도 안 함), 주요 재무제표 비표준 10.8% < 20%로 D4 확정, 유형 BS·IS·CIS·CF·SCE. [7절](../research/2026-12-15-p3-m0-spike.md#7-fnlttsinglacntall), [ADR-090](../DECISIONS.md)
- [x] 다중 회사 재무지표(비율) API 존재 여부와 범위 연도(D2 교차 검증용). → `fnlttCmpnyIndx`/`fnlttSinglIndx` 존재, 2025 `000`, 2022 `013`. 교차 검증 전용. [8절](../research/2026-12-15-p3-m0-spike.md#8-다중-회사-재무지표-api), [ADR-090](../DECISIONS.md)
- [x] 이 응답에서 [기재정정] 보고서가 `rcept_no`를 바꾸는지. → 최신 정정본의 `rcept_no`를 반환(LG화학 2024, 2022). [9절](../research/2026-12-15-p3-m0-spike.md#9-기재정정과-rcept_no), [ADR-089](../DECISIONS.md)
- [ ] G3 할당량 초기화 시각(미검증, 이 규모에서는 영향이 작음). → 이번 범위 밖이라 측정하지 않음(미검증 유지).

### 열린 기술 질문

- 해결: "상장"의 정의 → `stock_code IS NOT NULL` 전체(4,025곳)를 요청하고 선택기는 데이터 있는 회사만 제공한다([ADR-088](../DECISIONS.md)).
- 해결: 정정 이력 → 최신 `rcept_no`와 값만 유지한다([ADR-089](../DECISIONS.md)).
- 해결(P3-M1): `당기순이익(손실)` 두 행은 `ord` 순서대로 `net_income`/`net_income_secondary`로 저장한다([ADR-093](../DECISIONS.md)). 원본 응답은 P3-M1에서 저장하지 않는다([ADR-094](../DECISIONS.md)). HTML-200 배치는 분할 재시도로 우회한다([ADR-092](../DECISIONS.md)).
- 해결(P3-M2): `영업이익`/`영업이익(손실)` 지표 묶기 → `operating_income_loss`를 먼저 쓰고 금액이 없으면 `operating_income`을 쓰며 각주를 단다([ADR-097](../DECISIONS.md)).
- 해결(P3-M3): 원본 응답 보존 → `fin_raw_statement`에 `rcept_no`별 jsonb로 무기한 저장, 화면 노출 없음([ADR-103](../DECISIONS.md)). 전체 재무제표의 비표준 `account_id` 비중 재측정(U12, 2026-12-16)은 집계 6.9%로 [ADR-090](../DECISIONS.md) 기준 20% 미만이다(사용자 결정: 기준은 주요 재무제표 집계 비중, 회사별 최대 21.3%는 기록만, [연구 문서](../research/2026-12-16-p3-m3-full-statement-remeasure.md)).
- 열림: HTML-200 배치 실패의 원인.

## 구현 내역

### P3-M4 내보내기·차트·골든 평가·하드닝 (이슈 #96)

- 공개 API: `GET /api/compare/export?a=&b=&basis=`(`src/app/api/compare/export/route.ts`). `runRoute` → `assertSameOrigin` → `parseCompareQuery` → `getCompare` → `buildCompareTable` → `buildCompareCsv`. 200 CSV(BOM, CRLF, 12열), 400 `invalid_input`(코드 형식, 같은 회사, 표 없음), 403 교차 출처. 상세는 [API.md](../API.md), [ADR-108](../DECISIONS.md). 라우트 파일 수 25 → 26.
- URL 상태·뷰 모델: `src/lib/compare-query.ts`(`metric` 18개 + 기본 `revenue`, 직렬화 순서 `a, b, unit, basis, metric`, `compareExportHref`, `COMPARE_EXPORT_PATH`), `src/lib/compare-metrics.ts`(값 셀 `exact`·`measure` 추가, H19 `non_krw` 문구). 화면·CSV·차트가 같은 `Result`를 쓴다.
- CSV: `src/lib/compare-csv.ts`(순수·동형, `escapeCsvText`·`csvField`·`csvLine`·`buildCompareCsv`·`compareCsvFilename`, `Number(` 없음). 수식 접두 `= + - @` 탭 CR, 숫자 셀은 정규식을 만족할 때만 접두 없이.
- 차트: `src/lib/compare-chart.ts`(`buildCompareChart`, BigInt 고정소수 좌표, 상태 `ok`/`currency_mixed`/`no_values`), `src/components/compare/CompareChart.tsx`(서버 컴포넌트, `<figure>`·SVG `<title>`/`<desc>`·범례·JS 없는 GET 지표 폼, `style=` 없음), `CompareOptions`(기본이 아닌 `metric` 숨은 입력), `CompareSelector`(`metric` 속성), `/compare` 페이지(표 구역 머리글의 "CSV 내려받기 (정확한 금액)" 링크, 표 뒤 차트 구역). `/compare/statements` 페이지는 바뀌지 않았다(일반 안내 반복문이 `fraction_rejected`를 그린다).
- 골든 평가: `scripts/eval/fin-golden.ts`·`fin-golden-lib.ts`, package 스크립트 `eval:fin`, 정답 파일 `docs/research/data/p3-m4-fin-golden-truth.json`(블라인드, sha256 `437f8e37…fe4f4`), 결과 `docs/research/data/p3-m4-fin-golden-results.json`, 기록 [연구 문서](../research/2026-12-16-p3-m4-fin-golden.md). 개발 DB 읽기 전용 가드 `finGoldenReadUrl`(수정 1회차에서 쿼리 매개변수 허용 목록으로 강화하고 `eval-db.ts`의 `evalDbUrls`에도 적용). 추출에서 `isUnitStatement`를 추가했다(한 칸짜리 표 행의 `(단위 : …)` 인식).
- 하드닝: H3(`client.ts`: `fnlttSinglAcntAll` `list` 필수 → `000` + 키 없음은 `DartInvalidResponseError`, `fetch-full.ts` 주석 갱신), H7(`full-statements.ts`가 `rejected_count` 선택, `FullStatementSnapshotDTO.rejectedCount`, 안내 코드 `fraction_rejected`와 상수 `FULL_STATEMENT_FRACTION_REJECTED_MESSAGE`), H17(`retrieval-plan.test.ts`), H19, H1(`tests/e2e/support/years.ts` 등).
- 문서: `README.md`(공개 라우트 설명, "Admin API" 표의 `GET /api/compare/export` 행, 스크립트 표의 `pnpm eval:fin`, "Financial-data golden evaluation (local, not CI)" 절), `docs/` 갱신(API, ARCHITECTURE, DATA_MODEL, TESTING, DECISIONS, PROJECT_CONTEXT, PROJECT_STATUS, 이 기록, 연구 문서).
- 데이터 변경: 없음(마이그레이션 없음). 개발 DB `dart_api`는 읽기만 했다. 평가용 DB `dart_api_eval`은 로컬에서 만들어 8행의 호출 원장만 남았다.

### P3-M3 전체 재무제표 조회 (이슈 #90)

- 마이그레이션 `drizzle/0012_p3_fin_full_statement.sql`(저널 `when` = `1797342458399`): 새 테이블 `fin_full_statement`(스냅숏 한 행, 행 배열 jsonb)와 `fin_raw_statement`(`rcept_no`별 원본 jsonb)만 만든다(create-only, FK·보조 인덱스 없음). 상세는 [DATA_MODEL.md](../DATA_MODEL.md), 결정은 [ADR-103](../DECISIONS.md). 개발 DB `dart_api`에는 아직 적용하지 않았다(테스트 DB `dart_api_test`에만 적용).
- OpenDART 클라이언트: `getFullStatement`(`fnlttSinglAcntAll.json`, 파라미터 사전 검증, 013 → `no_data`, HTML-200 `DartUnparseableResponseError`, 응답 크기 상한 10 MiB), 새 원장 목적 `fin_full`(`SOFT_CAP_PURPOSES`에 포함, 원장 `corp_code` 기록).
- 워커 전용 모듈 `src/core/financials/`: `full-rows.ts`(정규화, 금액 십진 문자열, 거부 행·비표준 행 개수), `full-plan.ts`(대상 항목 계획, 쿨다운), `full-persist.ts`(스냅숏·원본 upsert, 실패 기록, 스윕 대상 조회), `fetch-full.ts`(`runFinFetchFull`: 항목 10개, 양보, 소프트 상한·중단 시 정상 종료, 항목 실패 후 계속). 공유 코드·라벨은 `src/lib/fin-full.ts`.
- 큐 `fin.fetch_full`(dart 레인, `maxAttempts` 1, 임대 10분, 우선순위 −10, 디듀프 키 `fin.fetch_full:<corpCode>`), 핸들러 항상 등록, 스케줄러 `enqueueDueFinFullFetches`(중단·소프트 상한 게이트 안, `FIN_FULL_ENABLED`). 환경 변수(워커): `FIN_FULL_ENABLED`(기본 true). 윈도우는 `FIN_BULK_YEARS`·`FIN_BULK_REFRESH_DAYS`를 그대로 쓴다.
- API: `POST /api/admin/financials/full-statements`(202/400/404/409, [API.md](../API.md), [ADR-105](../DECISIONS.md)). 라우트 파일 수 24 → 25.
- 읽기 모델: `src/lib/full-statement-query.ts`(URL), `src/lib/full-statement-view.ts`(순수 정렬·포맷·뷰 모델), `src/server/queries/full-statements.ts`(`getFullStatements`, `REPEATABLE READ READ ONLY`, 관리자 전용 열은 방문자에게 SQL에서 NULL). `src/server/contracts.ts`에 메시지 상수 3개와 타입 재노출.
- 화면: 공개 페이지 `/compare/statements`(`src/app/compare/statements/page.tsx`), `src/components/compare/{FullStatementTable,FullStatementFetchButton,FullStatementPoller}.tsx`, `/compare`의 "전체 재무제표 보기" 링크. 정렬·표시 규칙은 [ADR-106](../DECISIONS.md), 항목 실패 분류는 [ADR-107](../DECISIONS.md).
- 대체됨 (2026-12-16, 이슈 #108, [ADR-119](../DECISIONS.md)): ~~프런트엔드 편차(수용): `/compare/statements`에는 회사 선택기가 없다~~ 해결됨. 이전 문구: `/compare/statements`에는 회사 선택기가 없다(`CompareSelector`가 `/compare`로만 이동하고 프런트엔드 소유 범위 밖). 단위·기준 폼은 `CompareOptions`를 재사용하지 못해 페이지 안에 같은 모양의 로컬 GET 폼을 두었다(중복).
- 문서: `README.md`(관리자 API 행, 워커 설명, 작업 절차, `0012` 업그레이드, 롤백 순서 `0012 →`), `.env.example`(`FIN_FULL_ENABLED`, 5개 연도 보기 주석), `docs/DATA_MODEL.md`(전체 재무제표 절, `rollback-0012` 블록).
- 수정 1회차(리뷰 반영, 아래 검증 이력): `fetch-full.ts`가 `000`이지만 모든 행이 거부된 응답을 `all_rows_rejected` 항목 실패로 처리하고(기존 스냅숏 보존), 저장 시 데이터 예외(22P05·22P02·22021)를 `unstorable_response` 항목 실패로 분류하며, 관심 회사 여부에 따라 안내 문구를 나누고, README·`.env.example`에 5개 연도 보기를 문서화했다.

### P3-M2 비교 읽기 모델과 UI (이슈 #87)

마이그레이션·새 의존성·쓰기 경로 없음. 값 변환은 모두 `BigInt`이며 RSC 경계를 넘는 것은 문자열·불리언·`null`뿐이다.

- `src/lib/compare-query.ts`(새): `parseCompareQuery`(`a`, `b`, `unit` `eok|mil|won`, `basis` `auto|cfs|ofs`), `serializeCompareQuery`, `compareHref`. 잘못된 `a`/`b`는 문제 목록(`invalid_format`(원문 20자 절삭), `same_company`)으로 돌려주고 던지지 않는다. 알 수 없는 `unit`/`basis`는 기본값으로 조용히 돌아간다.
- `src/lib/compare-format.ts`(새): 정확한 BigInt 변환·반올림·포맷(`formatAmount`, `percentTenths`, `formatPeriodEnd` 등).
- `src/lib/compare-metrics.ts`(새): DTO 타입, `COMPARE_ACCOUNT_KEYS`(13), `COMPARE_ROWS`(21, 고정 순서), `COMPARE_FORMULAS`, `buildCompareTable`(열·행·안내·각주·산식 뷰 모델). 비율 6개, YoY 3개, 차이 열, 기준·통화 처리 규칙은 [ARCHITECTURE.md](../ARCHITECTURE.md)의 "재무 비교" 절과 [ADR-097](../DECISIONS.md)~[ADR-099](../DECISIONS.md).
- `src/server/queries/compare.ts`(새): `getCompare(query, db?)`. `REPEATABLE READ READ ONLY` 트랜잭션 안에서 SELECT 4개(연도 창, 회사, 사실값, 빠른 선택)만 실행한다([ADR-099](../DECISIONS.md)).
- `src/server/contracts.ts`: compare DTO·뷰·쿼리 타입 재노출(lib은 server를 임포트하지 않는다).
- `src/core/master/search.ts`: `searchCompanies`의 4번째 인자 `options: { requireFinancials?: boolean }`. 켜면 `reprt_code='11011'`인 `fin_key_account` 행이 있는 회사만 남기는 `EXISTS`를 더한다. 기본 동작은 변하지 않아 관리자 검색은 그대로다.
- `src/app/api/compare/companies/search/route.ts`(새): 공개 `GET /api/compare/companies/search`([API.md](../API.md), [ADR-100](../DECISIONS.md)).
- 화면: `src/app/compare/page.tsx`, `src/components/compare/CompareSelector.tsx`(클라이언트), `CompareOptions.tsx`(JS 없이 동작하는 GET 폼), `CompareTable.tsx`(서버 컴포넌트, 라벨 있는 가로 스크롤 영역), `CompanySearch.tsx`에 선택 props(`endpoint`, `excludeCorpCode`, `emptyHint`, `placeholder`, `initialQuery`, 기본값은 기존 관리자 동작), `NavLinks.tsx`의 "재무 비교".
- 문서·테스트: `README.md` 공개 라우트 행, 새 테스트 파일은 [TESTING.md](../TESTING.md)의 "현재 테스트 파일 (P3-M2)".

제품 규칙(구현된 대로):

| 항목 | 규칙 |
| --- | --- |
| 당기순이익 | `net_income`만 사용 |
| 영업이익 | 행에 금액이 있으면 `operating_income_loss`, 아니면 `operating_income`(둘 다 없을 때만 손실 행). 손실 행을 쓴 회사·연도는 각주 "※ {회사} {연도들}: 원문 계정 '영업이익(손실)' 사용" |
| 핵심 행 | 21행: 손익(매출액·영업이익·당기순이익), 재무상태 9, 증감률 3, 비율 6(영업이익률·순이익률·부채비율·유동비율·자기자본비율·ROE(기말 자본)) |
| 금액 표시 | `eok` 소수 첫째 자리, `mil` 정수, `won` 정확값. 0에서 먼 쪽으로 반올림, `-0` 없음, 음수는 ASCII `-` |
| YoY | 이전·당기 모두 양수일 때만 %. 영업이익·당기순이익은 부호 변화에 따라 흑자전환/적자전환/적자지속. 0이 끼거나 매출액 부호 변화는 "비교 불가". 통화·기준이 바뀌면 "—" |
| 비율 분모 | 0이면 "분모 0". 부채비율·ROE에서 자본이 음수이면 "자본잠식". 다른 비율에서 음수 분모는 "분모 음수". 분자·분모 결측은 "데이터 없음" |
| 기준(`basis`) | `auto`는 회사·연도 열마다 연결 우선·별도 대체와 배지, 열이 섞이면 경고 안내. `cfs`/`ofs`는 엄격 토글이며 없는 열은 "—"와 안내 |
| 차이 열 | "차이 (A − B)"는 가장 최근 연도의 두 회사 열 뒤에만 둔다. 금액은 정확한 원 단위 차이를 단위로 변환, 비율은 반올림 전 값의 차이를 `%p`로 한 번만 반올림. YoY 행은 해당 없음. 결측·기준 다름·통화 다름이면 "—" |
| 통화 | 열마다 비KRW 배지와 "억 USD" 같은 단위 라벨. 가장 최근 연도의 A 또는 B 열이 비KRW이면 차이 열을 막는다([ADR-101](../DECISIONS.md)). 같은 회사의 YoY는 통화가 바뀌지 않은 구간에서 계산한다 |
| 출처 | 열마다 "보기" 링크. 저장된 공시는 `/filings/{rceptNo}`, 아니면 DART 뷰어(새 창, `rel="noopener noreferrer"`). 페이지에 "출처: 금융감독원 DART" |

화면 규칙: 두 선택기는 서로의 회사를 결과에서 제외하고, 선택 시 `router.push`로 URL을 바꾼다(정규화 리다이렉트 없음). 옵션 폼은 JS 없이 GET으로 `unit`/`basis`를 URL에 싣는다(기본값이 URL에 남을 수 있으며 파서는 허용). 잘못된 입력은 HTTP 200과 슬롯별 인라인 안내로 보인다. `select_second`는 오류가 아니라 안내 수준이다. `no_years`일 때만 관리자에게 `/status` 링크 안내가 나온다.

### P3-M1 주요계정 일괄 적재 (이슈 #84)

- 마이그레이션 `drizzle/0011_p3_fin_key_account.sql`: 새 테이블 `fin_key_account`(값)·`fin_load_period`(기간별 상태)만 생성한다(create-only, FK·보조 인덱스 없음). 상세는 [DATA_MODEL.md](../DATA_MODEL.md), 결정은 [ADR-093](../DECISIONS.md). 개발 DB 적용은 2026-12-15 `pg_dump` 백업(`dart_api-pre0011.dump`, 저장소 밖) 뒤에 완료했다.
- OpenDART 클라이언트: `getMultiAccounts`(`fnlttMultiAcnt.json`, 1~100개 8자리 `corp_code`, 파라미터 사전 검증, 013 → `no_data`), `DartUnparseableResponseError`, 새 원장 목적 `fin_bulk`(`SOFT_CAP_PURPOSES`에 포함).
- 워커 전용 모듈 `src/core/financials/`: `accounts.ts`(33개 키와 매핑), `parse.ts`(금액 `bigint`, 기간 날짜), `plan.ts`(`planFinPeriods`), `persist.ts`(upsert·stale delete·기간 상태), `bulk-load.ts`(`runFinBulkLoad`, 분할 재시도, 커서 재개, 5배치마다 양보). 공유 코드·라벨은 `src/lib/fin-bulk.ts`. ESLint 경계 `core/financials`를 웹 코드에서 막는다.
- 큐 `fin.bulk_load`(dart 레인, `maxAttempts` 1, 임대 10분, 우선순위 −10, 디듀프 키 `fin.bulk_load`), payload `{ reason, requestedAt? }`. 스케줄러 `enqueueDueFinBulkLoad`는 중단·소프트 상한 게이트 안에서 시장 동기화 뒤에 실행한다.
- 환경 변수(워커): `FIN_BULK_ENABLED`(기본 true), `FIN_BULK_YEARS`(기본 5, 1–10), `FIN_BULK_REFRESH_DAYS`(기본 7, 1–365).
- API: `POST /api/admin/financials/refresh`([API.md](../API.md), [ADR-095](../DECISIONS.md)). `StatusDTO.finBulk` 추가.
- 화면: `/status`에 "재무 데이터 적재 (주요계정)" 섹션(`FinBulkStatus`, 시장 구분 갱신 뒤·Slack 전), 관리자 전용 실패 배치 목록, 관리자 버튼 "재무 데이터 지금 갱신".
- 문서: `README.md`(스케줄러·관리자 API·운영 절차·`0011` 업그레이드), `docs/DATA_MODEL.md`(재무 주요계정, `rollback-0011` 블록).
- 일괄 적재 계획 구성과 상세 규칙은 [ADR-091](../DECISIONS.md)~[ADR-095](../DECISIONS.md).

### P3-M0 스파이크 (이슈 #81)

P3-M0 스파이크(이슈 #81, 브랜치 `feature/81-p3m0-spike`)가 추가한 파일:

- `scripts/spikes/s7-fin.ts`와 `package.json`의 `spike:fin` 항목: 단계형 스파이크 스크립트(시도 원장 기반 누적 예산 150회, 결정적 캐시로 재실행 무비용, 중단 코드 정지, 운영 `parseCorpCodeZip` 재사용). 제품 코드·DB·스키마는 바꾸지 않았다.
- [스파이크 결과](../research/2026-12-15-p3-m0-spike.md)와 집계 JSON `docs/research/data/p3-m0-spike-summary.json`.
- [ADR-087](../DECISIONS.md)~[ADR-090](../DECISIONS.md).
- API·데이터 변경 없음. 인수 기준 P3-3·P3-4·P3-5의 문구만 스파이크 값으로 보완했다.

## 검증 이력

### P3-M4 내보내기·차트·골든 평가·하드닝 (이슈 #96, 2026-12-16)

#### 1회차

- 백엔드(B1+B2): `pnpm typecheck`(`src`·`scripts` 통과, 테스트 픽스처 2건만 의도된 실패), `pnpm lint`, `pnpm format:check` 통과. 단위 2354 통과 + 의도적으로 깨진 7건. `pnpm eval:fin --phase=crosscheck` 0회 호출로 92/92.
- 프런트엔드: `pnpm lint`·`format:check` 통과, `pnpm build`는 테스트 픽스처 2건으로 일시 실패(테스트 제외 복사본에서는 통과).
- test-engineer: 의도적으로 깨진 고정 단언을 새 의도값으로 갱신했다(약화·삭제·건너뛰기 없음). 판정 `Sufficient automated evidence`. `pnpm typecheck`·`lint`·`format:check`·`build` 통과, 단위 2803(92개 파일), 통합 3023(120개 파일), E2E 전체 1134(불안정·건너뜀 0). 작성 중 실패는 모두 테스트 결함(listbox 범위, `aria-labelledby` 이름, 한글 자동 완성·ArrowDown, strict 모드 매칭, BOM 제거, `%p` 접미사 등). H1 시드 시계를 1년 늦춘 `compare.spec.ts` 63개 통과.
- P3-24 골든 평가: `fetch` 8회(상한 10), `extract`(첫 실행에서 단위 문장 0건 결함 → `isUnitStatement` 수정 후 재실행 0회), 블라인드 라벨링(48항목, 46 present·2 absent), `compare` 46/46 PASS·`n/a` 2·차이 0, `crosscheck` 92/92. 게이트 통과([연구 문서](../research/2026-12-16-p3-m4-fin-golden.md)).
- qa-engineer: `PASS`(권고 `Ready for acceptance`). 시나리오 C1–C14(차트), X1–X10(CSV), H7 안내, R1–R7(회귀)가 모두 통과, 콘솔 오류 0, 결함 없음. 관찰(LOW): y 눈금 중복 제거가 0 근처 라벨을 숨길 수 있고, 옵션 폼 URL이 정규형이 아니다. 한계: 창 500px 고정(375는 에뮬레이션, 1280 미관찰), 파일 저장·엑셀 열기 미실시.
- code-reviewer: `No blocking findings`. LOW 2: H7 문구가 `rejected_count`의 모든 사유를 담지 못함, README가 `fetch`의 개발 DB 읽기를 빠뜨림. 보안·DB 에스컬레이션 3건 전달.
- security-reviewer: `No security blockers`. LOW 1: `finGoldenReadUrl`이 `options`만 막고 `host`·`port` 등 쿼리 매개변수로 URL을 덮어쓰는 우회를 못 막음(읽기 전용 다중 방어 때문에 영향 작음). CSV 접두 문자는 P3-24 규칙으로 충분하다고 판단(전각 문자·선행 LF 불필요). 새 의존성 없음.
- db-reviewer: `No DB blockers`. LOW 3: 위 URL 우회, H7 문구, `DATA_MODEL.md`의 H3·`rejected_count` 공개 기술 누락. H3 동작(기존 스냅숏 보존)과 H7 안전성, 읽기 전용 평가 접근을 확인했다.

#### 수정 1회차 (LOW 4건, OpenDART 호출 0회)

- 평가 DB URL 가드(`finGoldenReadUrl`, `evalDbUrls`): `sslmode`·`application_name` 외 쿼리 매개변수 거부. 단위 테스트 +29(`fin-golden-lib` 거부 13·허용 3·마스킹 1, `eval-db-guard` 거부 13·허용 3·마스킹 1).
- H7 문구를 "저장하지 않은 금액·행이 있습니다(예: 소수 단위 주당이익). 해당 값은 표에 없거나 '—'로 표시됩니다 (USD)."로 바꿨다(끝 마침표 포함). 테스트 고정 단언 갱신 + 버려진 행 사례 추가.
- README 평가 가드 문구에 `fetch`(대상 조회)를 추가, `fetch-full.ts` 주석에 H3 규칙을 반영했다.
- 재검증: `typecheck`·`lint`·`format:check`·`build` 통과, 단위 2838, 통합 3023, 영향 스펙 `compare-statements compare a11y responsive xss key-leak`의 데스크톱·모바일 240개 통과. 판정 `Sufficient automated evidence`.
- 최종 델타(수정 1회차) 재검토: security `No security blockers`(발견 없음, 1차 LOW 해소 확인), code `No blocking findings`(발견 없음, 테스트 약화 없음).

### P3-M3 전체 재무제표 조회 (이슈 #90, 2026-12-16)

OpenDART 실호출 없음(모의 `fetch`만). 개발 DB `dart_api`는 건드리지 않았다(마이그레이션 `0012`도 미적용, SELECT도 하지 않음). 통합·E2E·브라우저 QA는 테스트 DB `dart_api_test`와 일회용 DB(`dart_api_m0012_test`, `dart_api_mrb_test`)만 썼다.

#### 1회차 (구현 직후 → 테스트 → QA → 리뷰)

| 검증 | 결과 |
| --- | --- |
| 백엔드·프런트엔드 자체 확인 | `pnpm typecheck`/`lint`/`format:check` 통과(프런트엔드는 `pnpm build`도 통과). 백엔드의 `pnpm test`는 1건 실패(예상): `no-outbound-static` 라우트 수 24 → 25 |
| 테스트(test-engineer) | `Sufficient automated evidence`. `typecheck`/`lint`/`format:check` 통과. 단위 2356(85개 파일), 통합 2968(119개 파일), E2E 992(데스크톱·모바일·`no-encryption-key`, 3개 묶음 308 + 232 + 452). 작성 중 만난 실패는 모두 테스트 결함이었고 단언을 약화하지 않았다. 설계상 깨지는 기존 고정(라우트 수, `fin_full` 소프트 상한 목록, 등록 목록, 마이그레이션 이력 12 → 13행, 롤백 체인 0012 → 0004)은 새 의도값으로 갱신했다 |
| QA(qa-engineer) | `PASS`, 시나리오 25개(Q1~Q25: `/compare` 링크, 빈 입력, 탭, 연도·기본 연도, 옵션 URL 유지, 정렬, 빈 칸, 음수, 통화 차이, 기준 혼합, 엄격 기준, 출처 링크, 상태별 안내, 관리자 오류 라벨, 관리자 버튼 202·대화상자·초점, 완료 후 폴링 갱신, 409, 방문자 관리 표면 없음, 잘못된 입력, XSS, 375/1280, 키보드·접근성, 콘솔·네트워크, 뒤로 가기). 결함 없음. 창이 500px로 고정되어 375/1280은 `srcdoc` iframe으로 측정(1280은 수치만) |
| code-reviewer | `No blocking findings`. LOW 4건: F1(`000`이지만 모든 행이 거부되면 기존 스냅숏을 `no_data`로 덮어씀, DB-1과 같은 원인. `013` → `no_data`는 계획대로), F2(저장 중 DB 데이터 예외가 같은 호출을 15분마다 반복), F3(화면은 5개 연도만 보이는데 워커는 `FIN_BULK_YEARS`만큼 받음), F4(안내가 관심 회사가 아닌 회사에도 "자동으로 불러옵니다"로 보임, QA N2와 같음) |
| security-reviewer | `No security blockers`. 발견 사항 없음. 가정으로 남긴 것: OpenDART JSON이 `crtfc_key`를 되돌려 주지 않는다는 점은 실트래픽으로 확인하지 못했다 |
| db-reviewer | `No DB blockers`. MEDIUM 1건(`000`이지만 모든 행이 거부되면 기존 `ok` 스냅숏을 `no_data`로 덮어씀), LOW 1건(원본 jsonb 증가, 조치 없음) |

#### 수정 1회차

- DB-1 / CR-F1: `000` + 빈 `list`만 `no_data`로 두고, 행이 있으나 저장 가능한 행이 없거나 `rcept_no`를 정할 수 없으면 `all_rows_rejected` 항목 실패로 기록한다(기존 `status`·`rows`·`rcept_no`·`fetched_at` 보존, 원본은 저장하지 않음).
- CR-F2: `saveFullOk`의 22P05·22P02·22021을 `unstorable_response` 항목 실패로 분류하고 작업은 다음 항목으로 계속한다. 관리자 라벨 2개를 추가했다.
- CR-F4 / QA N2: 안내는 관심 회사이면 "관심 회사는 자동으로 불러옵니다", 아니면 "관심 회사로 추가하면 자동으로 불러옵니다"로 나눴다.
- CR-F3: 문서만 수정(README·`.env.example`에 화면은 항상 5개 연도임을 명시).
- 테스트: `fetch-full.test.ts` +4(모두 거부 → 실패, 기존 `ok` 보존, 빈 목록 → `no_data`, `\u0000` 응답 → `unstorable_response`와 기존 `ok` 보존), `full-statement-view.test.ts` +1, 새 `fin-full-labels.test.ts` 4개, E2E 안내 문구 3곳 갱신과 관심 회사 케이스 1개. 결함 1회차 핀 2곳(단위 힌트, 통합 모두 거부)은 의도한 새 동작으로 바꿨다.

#### 2회차 (재검증)

| 검증 | 결과 |
| --- | --- |
| 테스트(test-engineer) | `Sufficient automated evidence`. `typecheck`/`lint`/`format:check` 통과. 단위 2361(86개 파일), 통합 2972(119개 파일), E2E 994(3개 묶음 310 + 312 + 452, 중복 실행된 `llm-settings` 80개를 빼면 20개 파일 고유 994개). 알림 E2E 교착 불안정은 이번에는 나타나지 않았다 |
| QA(qa-engineer) | `PASS`, 시나리오 12개(R1~R12: 관심 회사 안내 두 문구, 관리자 오류 라벨 두 종류, `ok` + 실패 분류에서 값 유지, 방문자에게 새 라벨 없음, 탭·캡션 회귀, 202 버튼·초점·대기, 완료 후 폴링, 375/500px 레이아웃, 콘솔·네트워크). 결함 없음 |
| code-reviewer | `No blocking findings`. 1회차 F1~F4 해소 확인. 신규 메모: `22P02`를 넓게 잡음, 관심 회사 힌트가 상장폐지된 관심 회사나 `FIN_FULL_ENABLED=false`에서도 "자동으로 불러옵니다"로 보임(회귀 아님) |
| security-reviewer | `No security blockers`. 새 실패 분류 둘의 재시도·호출 예산은 쿨다운(15분 → 24시간)과 `fin_full` 소프트 상한으로 제한됨 |
| db-reviewer | `No DB blockers`. DB-1 해소 확인. LOW 1(`000`이지만 `list` 키 없는 응답이 `[]`로 파싱되어 `no_data` 덮어쓰기 가능), LOW 2(행이 아닌 필드의 `\u0000`도 항목 전체를 `unstorable_response`로 실패시킴)는 수용·이월 |

push 직전 security-reviewer 최종 검사 결과는 PR 본문의 `### 보안 검사`에 기록한다.

#### 성능과 측정

- 테스트(`full-statements-perf.test.ts`): 회사 200곳 × 5년 × 기준 2개 = 스냅숏 2,000개(행 230개짜리 jsonb)를 시드하고 실제 SQL의 `EXPLAIN`을 확인했다. `fin_full_statement`와 `fin_key_account`에 `Seq Scan` 없음, `fin_full_statement`의 인덱스는 `fin_full_statement_pk` 하나뿐, `getFullStatements` p95 약 11.9 ms(한도 200 ms, `P95_LIMIT_MS`를 명시해 전달).
- 개발 DB `EXPLAIN ANALYZE`와 `fin_raw_statement` 실제 크기 측정(2026-12-16, 10곳 적재 뒤): `fin_full_statement` 160 kB, `fin_raw_statement` 216 kB, 읽기 모델 쿼리 실행 0.08~0.61 ms(`fin_full_statement_pk` 사용). 행이 14개뿐이라 확장성은 보여주지 않는다.

### P3-M2 비교 읽기 모델과 UI (이슈 #87, 2026-12-15)

OpenDART 실호출 없음. 개발 DB `dart_api`는 읽기 전용 스모크와 `EXPLAIN ANALYZE` 측정에만 사용했고 쓰지 않았다. 브라우저 QA와 E2E는 테스트 DB `dart_api_test`만 썼다.

#### 1회차 (구현 직후 → 테스트)

| 검증 | 결과 |
| --- | --- |
| 백엔드 자체 확인 | `pnpm typecheck`/`lint`/`format:check` 통과. `pnpm test`는 2건 실패(예상): README 라우트 표 행 누락, `no-outbound-static` 라우트 수·관리자 가드 단언(공개 라우트 허용 목록이 필요) |
| 테스트(test-engineer) | `FAIL`. 신규 결함 3건(모두 프런트엔드 소유)과 문서 고정 1건. D1: "두 번째 회사를 선택하세요" 안내가 오류 라벨로 표시됨. D2: 표 영역이 위치 기준(containing block)이 아니어서 `sr-only` 스팬이 문서 가로 폭을 키움(375px에서 566px 초과, 1280px에서 `unit=won` 287px 초과). D3: 출처 링크의 `aria-label`이 보이는 글 "보기"를 포함하지 않아 axe `label-content-name-mismatch`(serious). F4: README "관리자 API" 표에 `GET /api/compare/companies/search` 행 없음 |
| 그 밖 | 통합 2755 통과(111개 파일), 단위 2195 중 2194 통과(README 고정 1건 실패) |

#### 수정 1회차

- D1: `slotProblem`이 `info` 수준을 그대로 전달하고 `CompareSelector`의 수준 타입에 `'info'`를 허용했다.
- D2: 표 영역 래퍼에 `relative`를 더했다(`sr-only`가 영역 안에 갇힘).
- D3: 출처 링크의 `aria-label`을 없애고 보이는 글 "보기"로 시작하는 접근 가능한 이름 "보기: {회사} {연도} 사업보고서 출처"(새 창이면 "(새 창)")로 바꿨다. 저장된 공시 링크에는 `aria-label` 속성이 없다.
- F4: `README.md` 표에 공개 라우트 행을 추가했다.
- 테스트: P3-17 E2E에 접근 가능한 이름이 "보기"로 시작하는지, 저장된 공시 링크에 `aria-label`이 없는지 단언을 추가했다(약화 없음).

#### 2회차 (재검증)

| 검증 | 결과 |
| --- | --- |
| 테스트(test-engineer) | `Sufficient automated evidence`. `typecheck`/`lint`/`format:check` 통과. 단위 2195(80개 파일), 통합 2755(111개 파일), E2E 918(데스크톱·모바일·`no-encryption-key`, 3개 묶음 234 + 278 + 406) 통과. 알림 E2E 교착 불안정은 이번에는 나타나지 않았다. D1~D3, F4 재현 없음 |
| QA(qa-engineer) | `PASS`, 시나리오 23개(내비게이션, 빈 상태, 키보드 검색, 안내 수준, 슬롯 제외, 바꾸기·지우기·칩·새로고침, 표 구조, 값·반올림, 단위, 기준 전환·혼합, 결측, 비율 사유, YoY 전환, USD, 비12월 결산, 출처 링크, 잘못된 입력, 375/1280 레이아웃, 키보드·포커스, 접근성 구조, 관리자 대 방문자, 부작용 없음). 결함 없음. 브라우저 창이 500px로 고정되어 상호작용은 500px에서 했고 375/1280은 같은 출처 `srcdoc` iframe으로 측정했다 |
| code-reviewer | `No blocking findings`. LOW 4건(F1 안내·각주가 회사명 기준이라 동명 회사가 합쳐짐, F2 `measureBlocks`의 기본 한도가 호출처와 어긋날 수 있음, F3 다른 슬롯에서 제외된 회사만 검색되면 "재무 데이터가 있는 회사만 검색됩니다" 안내가 오해를 부름, F4 통화 안내 문구가 더 좁게 구현된 차이 열 규칙과 다름) |
| security-reviewer | `No security blockers`. F1 LOW: 공개 검색 라우트에 요청 제한 없음(수용된 이월 Q5, 프록시/WAF 권장) |
| db-reviewer | `No DB blockers`. F1 LOW: 1~2자 검색은 `corp` 순차 스캔. F2 LOW: 한 `(회사, 연도, fs_div)` 묶음에 `rcept_no`가 섞이면 출처 링크가 다른 공시를 가리킬 수 있음 |

#### 성능과 측정

- 테스트(`compare-perf.test.ts`): 시드 약 544k행(실제 약 340k의 1.6배), 실제 SQL의 `EXPLAIN`은 `fin_key_account_pk`만 쓰고 `fin_key_account`에 `Seq Scan` 없음, `getCompare` p95 13.4 ms(한도 200 ms), 공개 검색(3자) p95 8.0 ms. 개발 DB 계획: 비교 읽기 약 0.57 ms.
- DB 리뷰 F1 후속 측정(2026-12-15, 개발 DB, 읽기 전용 `EXPLAIN ANALYZE`, 공개 검색 + `requireFinancials`, 회사 120,288곳 / 재무 행 339,931개, 문자열당 2회): 

| 검색어 | 1회 | 2회 |
| --- | --- | --- |
| `전`(1자) | 50.2 ms | 33.9 ms |
| `삼성`(2자) | 83.9 ms | 47.4 ms |
| `삼성전`(3자, 트라이그램) | 3.0 ms | 0.26 ms |

  계획 시간은 약 0.8 ms. 1~2자 검색만 순차 스캔이며 3자부터 트라이그램 인덱스를 쓴다. 단건 비용은 100 ms 미만이라 인덱스·최소 길이 변경 없이 수용하고 요청 제한은 Q5로 이월한다.

- 개발 DB 읽기 전용 스모크(`getCompare`): 삼성전자·SK하이닉스 20개 기간·사실 240건에서 값·비율·차이 열이 기대와 일치, 한국씨티은행의 `영업이익(손실)` 각주, 두산밥캣의 KRW→USD 전환 열, 잘못된 코드 안내를 확인했다.

### P3-M1 라이브 적재 (개발 DB, 2026-12-15)

`0011` 적용 뒤 첫 실제 적재(OpenDART 사용, 앱 소프트 상한 안):

- 회계연도 2021–2025 모두 `completed`, 실패 배치 0건.
- 연도별 데이터 있는 회사 수: 2025년 2,792 / 2024년 2,762 / 2023년 2,671 / 2022년 2,380 / 2021년 2,305.
- `fin_bulk` 호출 215회, 이 중 HTML-200 5회는 분할 재시도로 모두 복구([ADR-092](../DECISIONS.md)).
- 저장 행 339,931개, 약 78 MB.

### P3-M1 주요계정 일괄 적재 (이슈 #84, 2026-12-15)

OpenDART 실호출은 하지 않았다(적재 검증 단계. 병합 후 라이브 적재 결과는 위 절)(모의 fetch만 사용). 개발 DB `dart_api`는 건드리지 않았다.

#### 1회차 (구현 직후 → 테스트 → QA → 리뷰)

| 검증 | 결과 |
| --- | --- |
| 테스트(test-engineer) | `Sufficient automated evidence`. 단위 1995(77개 파일), 통합 2665(106개 파일), E2E 데스크톱 421 + 모바일 421 + `no-encryption-key` 6 통과. `typecheck`/`lint`/`format:check` 통과 |
| QA(qa-engineer) | `PASS`. 14개 시나리오(섹션 위치, 빈 상태, 시드 행, 작업 줄, 방문자 데이터 비노출, 관리자 실패 목록, 버튼 키보드·202·409·412, 스크롤 영역). 결함 D1(LOW): 실패 항목에 상태 코드가 두 번 표시됨 |
| code-reviewer | `No blocking findings`. F1 MEDIUM(양보한 수동 잡이 `force`를 다시 적용해 이미 완료한 기간을 되풀이), F2 MEDIUM(갱신 집합 밖 연도의 실패 배치가 재시도되지 않음), F3 LOW(형식 오류 행 때문에 저장 값이 stale delete로 삭제될 수 있음) |
| security-reviewer | `No security blockers` |
| db-reviewer | `No DB blockers`. LOW 3건: F1(다중 청크 upsert 미테스트, 테스트), F2(`failures` 50건 절삭 미테스트, 테스트), F3(stale delete 범위, 코드 수정) |

테스트 중 발견한 결함은 모두 테스트 결함이었고 단언을 약화하지 않았다. `backfill-handler.test.ts`의 등록 목록이 `fin.bulk_load`를 빠뜨려 1회 실패했고 설계에 따라 갱신했다.

#### 수정 1회차

- CR-F1: `fin.bulk_load` payload에 선택 필드 `requestedAt`(ISO)을 추가했다. 라우트가 설정하고 `planFinPeriods`는 `requestedAt` 이후에 완료된 기간을 강제 대상에서 뺀다(없으면 기존 동작).
- CR-F2: 새 계획 종류 `retry`(갱신 집합 밖 완료 기간에 `batches_failed > 0`). 순서는 재개 → 첫 적재 → 갱신 → `retry`.
- CR-F3 / DB-F3: stale delete를 응답에 매핑된 행이 있는 `(corp_code, fs_div)`로 한정하고, 아는 계정명의 형식 오류 행 키는 보존 집합에 넣었다.
- QA D1: 상태 코드 접미사는 라벨에 그 코드가 없을 때만 붙인다.
- 테스트(DB-F1, DB-F2 포함): `plan.test.ts` +12, `bulk-load-resume.test.ts` +3, `bulk-load.test.ts` +2, 새 `persist.test.ts` 11, `scheduler-fin-bulk.test.ts` +2, `status.spec.ts`의 D1 단언 변경. 변형(mutation) 점검: `requestedAt`를 payload에서 빼면 CR-F1 테스트가, 수정 전 `persist.ts`로 되돌리면 F3 테스트 4개가 실패함을 확인했다.

#### 2회차 (재검증)

| 검증 | 결과 |
| --- | --- |
| 테스트 | `Sufficient automated evidence`. 단위 2007(77개 파일), 통합 2683(107개 파일), E2E 848 통과(첫 실행은 알림 spec의 DB 교착 1건 환경성 실패, 같은 spec 단독 54개와 전체 재실행 848개 통과) |
| code-reviewer | `No blocking findings`. R2-F1 LOW(스케줄러 주석과 관리자 도움말에 `retry` 규칙 누락)는 main 세션이 바로 고쳤다. 1회차 F1~F3 해소 확인 |
| security-reviewer | `No security blockers` |
| db-reviewer | `No DB blockers`. DB-F1~F3 해소 확인. 신규 F1 LOW: `당기순이익(손실)` 두 행 중 하나가 형식 오류이면 `net_income` `ord` 순위가 어긋남 → 이월로 수용 |

push 직전 security-reviewer 최종 검사 결과는 PR 본문의 `### 보안 검사`에 기록한다.

### P3-M0 스파이크 (2026-12-15)

- 실행: `pnpm spike:fin`을 단계별로 실행했다. OpenDART 호출 **99회**(예산 150회, 본 실행 90 + 이분 탐색 9). 상세 표는 [스파이크 문서 개요](../research/2026-12-15-p3-m0-spike.md#개요).
- 결과: 체크리스트 10항목 중 9항목 완료, G3(할당량 초기화 시각)는 범위 밖으로 미측정.
- 사전 검증(스크립트 작성 단계, 호출 없음): `pnpm typecheck`, `pnpm lint`, `pnpm format:check` 통과, 로컬 모의 서버로 오프라인 시나리오 12개 통과(예산 상한·캐시 재사용·중단 코드·키 누출 없음 포함).
- 첫 실행의 결함(코드 리뷰가 발견, 수정 1회차에서 해소): 분석 코드가 전전기 필드를 `bfefrm_amount`로 잘못 읽어 재작성 점검이 무효였고, HTML-200 실패 배치 29가 "데이터 없음"으로 집계되었다.

### 1회차 (코드·보안 리뷰, 2026-12-15)

| 검증 | 결과 |
| --- | --- |
| code-reviewer | `Changes required`: HIGH 전전기 필드명 오류, MEDIUM 실패 배치가 커버리지·미적중 수에 섞임, LOW 이분 탐색(9회) 호출·결과가 문서에 불충분 |
| security-reviewer | `No security blockers` |

### 수정 1회차 (OpenDART 호출 0회)

- HIGH: 필드명을 `bfefrmtrm_amount`로 고치고 키를 `bfefrmtrm2025_vs_thstrm2023`로 바꿔 캐시만으로 다시 분석했다. 결과는 일치 6,253, 불일치 390, 기준 없음 314, 최신 값 비어 있음 3(전기 비교 6,344/364/248/4는 변동 없음).
- MEDIUM: 분석이 비JSON·비정상 상태 응답을 `failedBatches`로 기록하고(`multi-b29` 1건, years 0건) 실측 분모(`listedMeasured`)와 `uncoveredMeasuredByStratum`을 추가했다. 실측 커버리지 2,715/3,925 = 69.2%, 측정된 미적중 1,210곳(스팩 165, 리츠 9, 영숫자 21, `9` 시작 19, 기타 996). cls1 계획은 캐시 라벨 유지를 위해 바꾸지 않았다. 재사용: 신규 비JSON 응답의 `multi`/`years` 요청은 일시 오류로 멈추고 캐시하지 않는다.
- LOW: 문서에 이분 탐색 9회와 결과를 적었다.
- 검증(백엔드 보고): `pnpm spike:fin --phase=analyze`(원장 99건 전후 동일), `pnpm typecheck`, `pnpm lint`, `pnpm format:check` 통과.

### 2회차 (재리뷰)

- code-reviewer: `No blocking findings`. 1회차 지적 3건 해소 확인. 문서 표현 4건(MEDIUM 1: ADR-087의 "약 70개 회사" 추정치, LOW 3: 음수 금액 행 수 집계 오류, 배치 29 설명, 행 수·크기 범위와 3분기 금액 추정 표기)을 main 세션이 문서에서 바로 고쳤다(호출 0회).
- security-reviewer: push 직전 스테이징된 변경 그대로에 대한 최종 검사 결과는 PR 본문의 `### 보안 검사`에 기록한다(1회차 `No security blockers`).

### 인수 기준 상태 (P3-M4, 2026-12-16)

| 기준 | 상태 | 증거 |
| ---- | ---- | ---- |
| P3-20 CSV(DB만 읽음, BOM, 화면과 같은 정확한 값, 수식 접두 방어) | 충족 | `compare-csv.test.ts`, `export-route.test.ts`(부작용 없음), E2E 10개(BOM 바이트, 모든 값 셀이 `unit=won` 표와 같음, 이름이 `=`로 시작하는 회사), QA X1–X10 |
| P3-21 접근성·375px·차트 텍스트 대안 | 충족 | 차트 상태 5종 axe serious/critical 0·가로 스크롤 없음(`a11y`·`responsive` 매트릭스), `<title>`·`<desc>`·`<figcaption>`, 표가 정확한 대안, QA C11–C13(375는 에뮬레이션) |
| P3-24 골든 평가(회사 3곳 이상 × 2개 연도, `docs/research/`) | 충족 | 4개 회사 × 2개 연도, 비교 가능 46쌍 모두 PASS, 크로스체크 92/92([연구 문서](../research/2026-12-16-p3-m4-fin-golden.md)) |
| S12 한글이 엑셀에서 깨지지 않고 값이 화면과 같음 | 충족(바이트 수준) | BOM + UTF-8 + CRLF, 화면과 값 대조. 엑셀 실행은 하지 않았다 |
| S13 키보드·375px 차트 | 충족 | 키보드 지표 폼 E2E·QA, 375 에뮬레이션. 메트릭 `<select>` ArrowDown은 미검증 |
| P3-14 내보내기 부작용 없음 | 충족 | `export-route.test.ts`, `compare.spec.ts`, QA X9 |

## 커밋

- 이슈 #78 계획 문서(브랜치 `feature/78-phase3-plan`): 병합됨(`06ee790`, PR #79).
- 이슈 #81 P3-M0 스파이크(브랜치 `feature/81-p3m0-spike`): 병합됨. feature 커밋 `5d7a670` → develop 스쿼시 `626fade`(PR #82, `Refs #81`) → 릴리스 PR #83으로 main `bffa2b9`(`Closes #81`).
- 이슈 #84 P3-M1 주요계정 일괄 적재(브랜치 `feature/84-p3m1-bulk-load`): 병합됨. feature 커밋 `dee8d10` → develop 스쿼시 `5df517e`(PR #85, `Refs #84`) → 릴리스 PR #86으로 main `b62f867`(`Closes #84`). 개발 DB `dart_api`에 마이그레이션 `0011`을 `pg_dump` 백업(`dart_api-pre0011.dump`, 저장소 밖) 뒤 적용했다.
- 이슈 #87 P3-M2 비교 읽기 모델과 UI(브랜치 `feature/87-p3m2-compare`): 병합됨. feature 커밋 `dc0b278` → develop 스쿼시 `d2ecb28`(PR #88, `Refs #87`) → 릴리스 PR #89로 main `5cdc556`(`Closes #87`).
- 이슈 #90 P3-M3 전체 재무제표 조회(브랜치 `feature/90-p3m3-full-statements`): 병합됨. feature 커밋 `dc07b9c` → develop 스쿼시 `732d045`(PR #91, `Refs #90`) → 릴리스 PR #92로 main `ffb1186`(`Closes #90`, 이슈 종료 2026-12-16). 개발 DB `dart_api`에 마이그레이션 `0012`를 2026-12-16 `pg_dump` 백업(`dart_api-pre0012.dump`, 저장소 밖) 뒤 적용했다(이력 13행, `fin_key_account` 339,931행 유지). U12 실호출 재측정: 2026-12-16 완료(14회, [재측정 문서](../research/2026-12-16-p3-m3-full-statement-remeasure.md)). 병합 후 기록 문서 변경은 이슈 #93.
- 이슈 #96 P3-M4 내보내기·차트·골든 평가·하드닝(브랜치 `feature/96-p3m4-export-chart-eval`): 병합됨. feature 커밋 `9ade1f3` → develop 스쿼시 `34c89fb`(PR #97, `Refs #96`) → 릴리스 PR #98로 main `77d3bcb`(`Closes #96`, `Closes #78`). 마이그레이션 없음이라 개발 DB 적용 작업과 `pg_dump` 백업이 없다. 병합 후 평가용 DB `dart_api_eval`은 삭제했고 캐시는 저장소 밖에 남겼다.
- 이슈 #99 Phase 3 이월 정리(브랜치 `feature/99-p3-carryover`): 병합됨. feature 커밋 `035636c` → develop 스쿼시 `43ba343`(PR #100, `Refs #99`) → 릴리스 PR #101로 main `53a2a57`(`Closes #99`). 마이그레이션 없음.

## 후속 작업

- Phase 3 완료 기록(2026-12-16): P3-M0~M4가 모두 구현·검증·리뷰를 마치고 병합되었다(P3-M4는 PR #97·#98). 인수 기준 P3-20·P3-21·P3-24와 시나리오 S12·S13 상태는 아래 "인수 기준 상태 (P3-M4)"를 본다. 다음 Phase는 Phase 4(지분/주주 변동 추적) 계획이다.
- P3-M4 이월 항목(수용·관찰, 2026-12-16, 이슈 #96):
  - 해결됨 (2026-12-16, 이슈 #99): ~~QA LOW: 차트 y 눈금 중복 제거가 0 근처 최소·최대 라벨을 숨길 수 있다(`<desc>`·표에는 모든 값).~~ 최솟값·최댓값 라벨을 0 눈금보다 우선한다([ADR-114](../DECISIONS.md)).
  - 옵션 폼·차트 지표 폼이 기본값도 제출해 정규형이 아닌 URL을 만든다(`metric=revenue`, `unit=eok&basis=auto`, 파라미터 순서가 `compareHref`와 다름). 서버·화면은 같다.
  - 해결됨 (2026-12-16, 이슈 #99): ~~`assertSelectOnly`가 `SELECT ... INTO`·`set_config(...)`를 거부하지 않는다(실제 방어는 읽기 전용 세션·트랜잭션과 호스트·포트·DB 이름 가드).~~ `into|set_config|pg_sleep|pg_sleep_for|pg_sleep_until`도 거부한다.
  - H1 롤오버 깨짐 메커니즘은 재현하지 못했다(리팩터는 적용). `pnpm test:integration` 테스트 수 임계값 단언 없음. 메트릭 `<select>`의 ArrowDown 미검증(플랫폼 의존).
  - H7 안내는 `rejected_count`(소수 금액 + 버려진 행) 근사다([ADR-112](../DECISIONS.md)).
  - 추출 휴리스틱은 4개 회사·2개 연도에서만 검증됐고 보험업 매출액은 `n/a`다. 코오롱티슈진은 USD·원화 환산 두 벌이다.
  - CSV: 전각 수식 문자·선행 LF·선행 공백은 접두하지 않는다(보안 리뷰: 불필요). 엑셀에서 `'`가 보인다. 공개 export 라우트에 앱 요청 제한이 없다(프록시/WAF).
  - 보류한 하드닝: H4, H5, H6, H10–H16, H18, H20–H23. 수용: H8, H9([ADR-113](../DECISIONS.md)).
  - QA 한계: 1280px 실관찰, 파일 저장, 엑셀 열기 미실시.
- 대체됨 (2026-12-16): ~~다음: P3-M4(내보내기·차트·평가·하드닝) 계획.~~ P3-M4 구현 완료. 보조 인덱스는 P3-M2 측정으로 불필요함이 확인되었다([ADR-102](../DECISIONS.md)).
- 대체됨 (2026-12-16): ~~P3-M3 병합 후 할 일 ①~⑤~~ ①~④ 완료(위 "커밋"과 재측정 문서), ⑤는 관찰 사항으로 남는다. 이전 문구 — P3-M3 병합 후 할 일: ① 개발 DB `0012` 적용(`pg_dump` 먼저) ② 관심 회사 추가 또는 관리자 버튼으로 실제 조회(사용자 승인 U12, 약 20회: 소형주·금융업 포함 약 10곳의 최신 연도) ③ 비표준 `account_id` 비중 재측정을 `docs/research/`에 기록하고 20%를 넘으면 새 ADR([ADR-090](../DECISIONS.md)) ④ 개발 DB `EXPLAIN ANALYZE`와 `fin_raw_statement` 크기 측정 ⑤ 개발 DB는 관심 회사가 0곳이라 자동 선적재는 회사를 추가해야 관찰된다.
- P3-M3 이월 항목(수용·관찰, 2026-12-16, 이슈 #90):
  - 재측정 관찰(이슈 #93, 해결됨 2026-12-16 P3-M4 H7 안내): 외화(USD) 보고 회사의 EPS는 소수 금액이라 `amt = null`·`rejected_count`로 저장되어 화면에 값 없음으로 보인다(코오롱티슈진 CIS 2행). 규칙대로의 동작이며 표시 개선 여부는 P3-M4에서 결정한다.
  - 재측정 관찰: 회사별 비표준 비중이 20%를 넘는 회사가 있다(아센디오 21.3%, CF 34.6%). 기준은 집계이므로 새 ADR 없음. 재측정한 10곳의 데이터는 개발 DB에 남고 자동 갱신되지 않는다.
  - 해결됨 (2026-12-16, [ADR-111](../DECISIONS.md)): ~~DB 2라운드 LOW 1: `000`이지만 `list` 키가 없는 응답은 `[]`로 파싱되어 `no_data`가 되고 기존 `ok` 스냅숏을 덮어쓸 수 있다.~~
  - 해결됨 (2026-12-16, 이슈 #99): ~~DB 2라운드 LOW 2: 행이 아닌 본문 필드(예: `message`)의 `\u0000`도 항목 전체를 `unstorable_response`로 실패시킨다(유효 행은 저장되지 않음).~~ `list` 밖 필드는 저장 전에 정리한다. 행 안의 `\u0000`은 여전히 `unstorable_response`다.
  - 일부 해결됨 (2026-12-16, 이슈 #99): CR 2라운드 메모: 관심 회사 힌트("자동으로 불러옵니다")는 활성 `workspace_member`만으로 정해져서 상장폐지된 관심 회사나 `FIN_FULL_ENABLED=false`에서도 보인다. 이제 `stockCode`가 없는 회사에는 힌트를 보이지 않는다. 상장폐지 자체와 `FIN_FULL_ENABLED=false`는 여전히 반영하지 않는다([ADR-114](../DECISIONS.md)).
  - `22P02`를 `saveFullOk` 전체에서 넓게 잡는다(입력이 모두 정규화되어 있어 응답 내용만이 원인이라는 판단).
  - `all_rows_rejected`는 원본 본문을 저장하지 않는다(`rcept_no` 없음). 진단은 경고 로그의 개수와 `last_error_class`뿐이다.
  - QA N1: `/compare/statements`의 잘못된 `year`·`sj`·`unit`은 안내 없이 조용히 기본값으로 돌아간다(백엔드 주석에 의도로 문서화됨). 계획 문구의 "인라인 안내"가 이 세 파라미터에도 필요한지는 결정이 필요하다.
  - QA N3: 아주 작은 금액(예: 1원)은 억원 단위에서 `0.0`으로 보인다(반올림 규칙, 원 단위로 전환하면 보임).
  - `fin.fetch_full`을 실제 워커 루프(claim → handler → DB)로 도는 스모크 테스트가 없다(핸들러·함수 수준과 E2E 시드로만 검증).
  - 해결됨 (2026-12-16, P3-M4 H1, [ADR-113](../DECISIONS.md)): ~~`/compare` E2E 스펙이 2021–2025를 하드코딩해서 2027-01-01(KST)에 깨진다~~ 연도 하드코딩을 제거했다(깨짐 메커니즘은 재현되지 않음).
  - 해결됨 (2026-12-16, 이슈 #108, [ADR-119](../DECISIONS.md)): ~~프런트엔드 편차: `/compare/statements`에 회사 선택기가 없고 단위·기준 폼이 `CompareOptions`와 중복이다([ADR-106](../DECISIONS.md))~~ 두 화면이 같은 `CompareSelector`·`CompareOptions`를 쓴다. 아래 "/compare/statements 회사 선택기·폼 통합 (#108)" 참고.
  - `fin_raw_statement` 증가 모니터링: 병합 후 적재 뒤 크기를 측정하고, 필요하면 비활성 회사·오래된 버전을 지우는 수동 SQL을 추가한다(지금은 보존 작업 없음, [ADR-103](../DECISIONS.md)).
  - 소프트 상한·중단 중 관심 회사가 아닌 회사의 수동 조회는 자동으로 다시 등록되지 않는다(관심 회사는 스윕이 다시 등록, [ADR-104](../DECISIONS.md)).
- P3-M2 이월 항목(수용·관찰):
  - CR F1: 안내·각주(`basis_missing`, `영업이익(손실)`, 결산일 각주)가 `corpName` 기준이라 이름이 같은 서로 다른 회사는 합쳐진다(표시만, 숫자는 정확).
  - 해결됨 (2026-12-16, P3-M4 H17): ~~CR F2: `retrieval-plan.test.ts`의 `measureBlocks` 호출이 `P95_LIMIT_MS`를 명시해서 넘기지 않아 기본 한도(200 ms)와 어긋날 위험이 있다.~~
  - 해결됨 (2026-12-16, 이슈 #99): ~~CR F3: 다른 슬롯에서 이미 고른 회사만 검색되면 "재무 데이터가 있는 회사만 검색됩니다"로 오해를 부른다.~~ 다른 슬롯에서 고른 회사만 일치하면 그 사실을 알리는 안내를 보인다.
  - 해결됨 (2026-12-16, P3-M4 H19, [ADR-112](../DECISIONS.md)): ~~CR F4: 통화 안내 문구가 더 좁게 구현된 차이 열 규칙([ADR-101](../DECISIONS.md))과 어긋난다.~~
  - SEC F1 / DB F1: 공개 검색에 요청 제한이 없고 1~2자 검색은 `corp` 순차 스캔이다(측정 위 표, 1자 34~50 ms, 2자 47~84 ms). 프록시/WAF 제한은 기존 이월 Q5.
  - DB F2: 한 `(회사, 연도, fs_div)` 묶음에 `rcept_no`가 섞이면(정정 + 형식 오류 행 보존) 출처 링크가 다른 공시를 가리킬 수 있다. 읽기 모델은 묶음의 첫 행 메타데이터를 쓴다.
  - 클라이언트 같은 회사 선택 방어(`compare-same-guard`)는 UI가 다른 슬롯 회사를 제외하므로 간접적으로만 테스트된다(컴포넌트 테스트 프레임워크 없음).
  - QA는 실제 375/1280px 상호작용 세션을 하지 못했다(창 500px 고정, `srcdoc` iframe으로 레이아웃만 측정, 실제 DART 링크 클릭·스크린 리더·axe 직접 실행은 하지 않음, axe는 E2E가 커버).
  - 개발 DB의 가장 오래된 연도(2021)는 전년(2020)이 적재 창 밖이라 증감률이 "—"(데이터 없음)이다(예상된 동작).
- P3-M1 이월 항목:
  - DB 2라운드 F1(LOW): `당기순이익(손실)` 행 하나가 형식 오류일 때 `net_income`/`net_income_secondary` `ord` 순위 어긋남(수용).
  - 알림 E2E 교착 불안정: `tests/e2e/support/feed-data.ts`의 reset에서 `deadlock detected`가 한 번 났다(재실행 통과, 원인 미특정).
  - QA가 실제 375px 뷰포트와 429를 검증하지 못했다(창 크기 변경 불가, 속도 제한 해제 환경). 375px은 E2E 모바일 프로젝트가 커버한다.
  - 마지막 배치 직후 양보 점검이 완료 관측보다 먼저 실행될 수 있다(`batchCount % 5 === 0`이고 폴링 잡이 대기 중이면 양보, 재실행이 곧바로 완료하므로 무해, `bulk-load-resume.test.ts`에 고정).
  - `retry`는 실패한 배치만이 아니라 해당 연도 전체(약 41회 호출)를 다시 돈다.
  - 다중 워커의 `fin.bulk_load` 동시 점유 테스트는 없다(잡 레이어 일반 테스트가 커버).
- 법적 항목 G10(상업적 이용 FAQ)은 사용자 확인이 남아 있다.

### Phase 3 이월 정리 (#99)

이슈 #99(브랜치 `feature/99-p3-carryover`, 2026-12-16). 스키마·마이그레이션·새 의존성·OpenDART 호출 없음. 결정은 [ADR-114](../DECISIONS.md).

변경 내용:

- 차트 y 눈금(`src/lib/compare-chart.ts`, `src/components/compare/CompareChart.tsx`): 눈금 선택 순서를 `[max, min, 0n]`으로 바꿔 최댓값·최솟값 라벨을 우선한다. 0 눈금이 14 SVG 단위 안에서 겹치면 `label: null`인 눈금선으로 남겨 0 기준선(`compare-chart-zero-line`)은 항상 그린다. `CompareChartTick.label`은 `string | null`이다. 코드 리뷰 MEDIUM(같은 y의 gridline `key` 중복)은 0 눈금 키를 `grid-zero`로, 나머지를 `grid-${y}`로 고치고 0 기준선 y와 겹치는 비영 눈금선은 그리지 않는 것으로 해결했다.
- 회사 검색(`src/components/CompanySearch.tsx`, `src/components/compare/CompareSelector.tsx`): 순수 도우미 `companySearchEmptyText`와 선택 속성 `excludedHint`. 다른 슬롯에서 이미 고른 회사만 일치하면 "회사 B에서 이미 고른 회사입니다. 다른 회사를 검색하세요."(슬롯 B는 "회사 A에서 …")를 시각 안내와 sr-only 상태에 보인다. 결과가 정말 없으면 기존 안내를 유지하고, `excludedHint`를 넘기지 않는 관리자 `WorkspaceEditor`는 그대로다.
- 원본 본문 정리(`src/core/financials/full-persist.ts`): 순수 함수 `sanitizeFullBodyEnvelope`가 `list`를 제외한 최상위 필드의 모든 깊이 문자열과 키에서 `\u0000`을 지우고 외톨이 서로게이트를 U+FFFD로 바꾼다(`sanitizeStoredText` 재사용). 키가 겹치면 원래 깨끗한 키가 이긴다. `__proto__` 키는 소유 속성으로 남는다. `list`는 같은 참조로 통과하므로 행 안의 `\u0000`은 여전히 `22P05` → `unstorable_response`다. `body_bytes`는 정리된 JSON 기준이다. 테스트가 찾은 결함(콜백 인자 불일치로 중첩 값이 키로 바뀜)은 콜백을 없애는 구조로 고쳤다.
- 안내 조건(`src/lib/full-statement-view.ts`): "자동으로 불러옵니다" 등 관심·미관심 안내는 `company.stockCode !== null`일 때만 보인다. 상장폐지 판별은 코드로 증명할 수 없어 원래 계획에서 제외했다(대안 B).
- 평가 스크립트(`scripts/eval/fin-golden-lib.ts`): `FORBIDDEN_SQL_RE`에 `into`, `set_config`, `pg_sleep`, `pg_sleep_for`, `pg_sleep_until`을 추가했다(단어 경계, 대소문자 무시, `AS pg_sleep_ms` 별칭은 허용).

이월 항목 처리:

- 해결됨: 차트 y 눈금 라벨 숨김, CR F3 검색 안내, `\u0000` 본문 필드, `assertSelectOnly` 강화, 상장 코드 없는 관심 회사 안내.
- 수용 유지: 정규형이 아닌 GET 폼 URL(길어질 뿐 서버·화면 동일), `pnpm test:integration` 수 임계값 단언(깨지기 쉬움), 알림 E2E 교착, `net_income` `ord`(ADR-093), `retry`의 연도 전체 재실행, `FIN_FULL_ENABLED=false`에서의 안내(웹이 값을 읽지 않음), CR F1(같은 `corpName` 병합, 표시만).
- Phase 4로 이동(`/compare/statements` 회사 선택기와 폼 중복 제거는 해결됨, 2026-12-16, 이슈 #108): DB F2 `rcept_no` 혼합(H6 스키마 변경 필요), `fin.fetch_full` 워커 루프 스모크 테스트.

검증(`## 검증 이력`의 별도 회차로 둔다):

| 항목 | 결과 |
| --- | --- |
| 테스트 1회차 | `FAIL`(중첩 값 손상 결함 → 수정 후 재실행) |
| 테스트 최종 | `Sufficient automated evidence`: 단위 2873(94개 파일), 통합 3025(120개 파일), E2E 전체 1054(1회차) + `compare-statements compare` 데스크톱·모바일 192 재실행, 타입 검사·lint·`format:check`·빌드 통과 |
| QA | `PASS`(375px은 Chrome 창 크기 고정으로 막혀 모바일 E2E가 대체) |
| code-reviewer | `No blocking findings`(MEDIUM 1: gridline `key` 중복, LOW 1: `pg_sleep_for`/`pg_sleep_until` 누락, 둘 다 수정) |
| security-reviewer | `No security blockers`(발견 없음) |
| db-reviewer | `No DB blockers`(발견 없음) |
| 최종 델타 재검토 | security `No security blockers`(발견 없음), code `No blocking findings`(문서 LOW 1건: 이 기록의 이월 목록 해결 표시 누락 → 반영) |

테스트 변경: 신규 `tests/unit/financials/full-persist-body.test.ts`(11개, 봉투 정리), `tests/unit/components/company-search-hint.test.ts`, 갱신 `tests/unit/lib/compare-chart.test.ts`, `compare-chart-render.test.ts`(근접 0 눈금선 하나, 키 중복 회귀), `full-statement-view.test.ts`(`stockCode: null`), `tests/unit/eval/fin-golden-lib.test.ts`(`INTO`·`set_config`·`pg_sleep*` 거부), `tests/integration/financials/fetch-full.test.ts`(봉투 `\u0000` → `ok`, 행 `\u0000` → `unstorable_response`), `tests/e2e/compare.spec.ts`(새 안내 문구).

### /compare/statements 회사 선택기·폼 통합 (#108)

이슈 #108(브랜치 `feature/108-statements-selector`, 2026-12-16). P3-M3에서 이월한 "회사 선택기 없음·단위·기준 폼 중복"을 해결했다. 스키마·마이그레이션·새 의존성·OpenDART 호출·API 변경 없음. 결정은 [ADR-119](../DECISIONS.md). 커밋: feature `a60003d` → develop 스쿼시 `380577f`(PR #109, `Refs #108`) → main `773cbf8`(PR #110, `Closes #108`). 대체됨 (2026-12-17): ~~커밋·PR은 병합 후 기록~~ 기록 완료.

- 선택기: `CompareSelector`가 `unit`/`basis`/`metric` 대신 `target: CompareSelectionTarget`(`{path, preserved}` 문자열)을 받는다. 이동 주소는 `compareSelectionHref`(`src/lib/compare-query.ts`)가 만든다. 클라이언트 번들에 zod가 들어가지 않도록 선택기는 `compare-query`만 임포트한다(`fullStatementsSelectionTarget`은 서버에서 만든다).
- 옵션 폼: `CompareOptions`(서버 컴포넌트)가 `target: {kind:'compare', metric} | {kind:'statements', year, sj}`로 두 화면을 처리한다. 로컬 `FullStatementOptions`와 `full-select-companies-link`는 삭제했다.
- 연도 규칙(D1-a): 선택·바꾸기·지우기 링크는 URL에 명시한 창 안 연도만 유지하고, 명시하지 않은 연도는 새 회사 쌍에 맞게 다시 정한다. 옵션 폼은 표(열)가 보일 때만 표시 중인 연도를 보낸다(보이지 않는 연도를 URL에 고정하지 않음). `sj`·`unit`·`basis`는 항상 유지한다.
- 안내(D2): 슬롯에 묶인 안내(`select_second`·`invalid_format`·`unknown_company`·`same_company`)는 선택기 아래 `compare-slot-problem-a|b`에 인라인으로 보인다. 페이지 안내 목록에는 `field === null`만 남는다. 공유 도우미 `selectorSlotProblem`을 `compare-metrics.ts`로 옮겼다.
- 화면 순서: 돌아가기 링크 → 선택기 → 옵션 폼(회사가 없는 화면·입력 오류 화면에도 보임) → 페이지 안내 → 상태 카드 → 탭·연도 → 표. 선택기 대기 문구는 경로별이다(`/compare/statements`: "전체 재무제표 화면을 불러오는 중…", `/compare`: 기존 "비교 화면을 불러오는 중…").
- 동작 변경: 옵션 폼이 기본값 `sj=bs`를 보내지 않는다(파싱 결과 동일). 모델 `FullStatementView`에 `selection`과 `links`(`swap`, `clearA`, `clearB`)를 추가했다.
- 변경 파일: `src/lib/{compare-query,full-statement-query,full-statement-view,compare-metrics}.ts`, `src/components/compare/{CompareSelector,CompareOptions}.tsx`, `src/app/compare/page.tsx`, `src/app/compare/statements/page.tsx`와 테스트 9개.

검증:

| 항목 | 결과 |
| --- | --- |
| 테스트 1회차 | 단위 2912, 통합 3025, E2E 전체 1092 통과(`Sufficient automated evidence`) |
| 수정 1회차 이후(코드 리뷰 지적 반영) | 단위 2914(95개 파일), 통합 3025(120개 파일), 영향 E2E(`compare-statements compare a11y responsive`) 데스크톱·모바일 각 122, `typecheck`·`lint`·`format:check`·`build` 통과 |
| QA | `PASS`(시나리오 20개 중 19개 관찰, Q20 1280px·axe는 이 브라우저에서 관찰 불가라 E2E가 대체. Chrome 창이 500px로 고정되어 375px는 에뮬레이션) |
| code-reviewer | `No blocking findings`(MEDIUM 1: 표 없는 화면에서 옵션 폼이 보이지 않는 연도를 고정, LOW 1: 선택기 대기 문구가 `/compare` 문구 재사용. 둘 다 수정) |
| security-reviewer | `No security blockers`(발견 없음) |
| 최종 델타 재검토 | code `No blocking findings`(LOW 1: 문서의 대기 표기 → 반영), security `No security blockers`(발견 없음) |
| QA 재확인(수정 뒤) | `PASS`(Q1~Q10). 375px는 창 크기 변경이 안 되어 이번 재확인에서 관찰하지 못했고 모바일 E2E로 대체 |

테스트 변경: 신규 `tests/unit/components/compare-options-render.test.ts`(10), 갱신 `compare-query`·`full-statement-query`·`full-statement-view`·`compare-metrics` 단위 테스트, `compare-static.test.ts`(선택기 zod·`fetch` 없음, `compare-query` zod 없음, 옵션 서버 컴포넌트, 연도 게이트, 경로별 대기 문구), E2E `compare-statements.spec.ts`(#108 블록, 인라인 안내 핀 갱신)와 `compare.spec.ts`(회귀 1개), `support/full-statement-data.ts`(`seedSelectorSearchable`).

## 미해결 질문

- 해결됨 (2026-12-16): 전체 재무제표의 비표준 `account_id` 비중은 소형주 6곳·금융업 4곳 재측정에서 집계 6.9%(기준 20% 미만)다. 회사별 최대 21.3%(아센디오)는 기록만 하기로 사용자가 결정했다([연구 문서](../research/2026-12-16-p3-m3-full-statement-remeasure.md), [ADR-090 보완](../DECISIONS.md)). 이전 문구: 병합 후 실호출 재측정(U12) 전까지 미해결(단일 응답 하나는 31.7%, 집계 10.8%).
- HTML-200 배치 실패의 원인과 `당기순이익(손실)` 두 행의 의미는 미해결([스파이크 문서 12절](../research/2026-12-15-p3-m0-spike.md#12-남은-질문)).
- 2025 커버리지에서 배치 29(100곳, 이 중 데이터가 있는 곳은 미측정)가 빠졌다.
