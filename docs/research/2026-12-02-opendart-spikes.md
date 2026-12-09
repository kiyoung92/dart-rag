# OpenDART 스파이크 S1–S3 결과

최종 수정: 2026-12-02

## 개요

- 실행일: 2026-12-02 (KST), OpenDART 호출 총 143건. 원본 출력은 `spikes-output/`(gitignore 대상)에 있으며 문서에 복사하지 않는다.
- 대상: S1(`corpCode.xml`), S2(`list.json`), S3(`document.xml`). S5(LLM, G16)는 미실행(당시 LLM 키/Ollama 없음, 이후 로컬 Ollama 사용 가능). 대체됨 (2026-12-09, [S5 결과](2026-12-09-s5-llm-spike.md)): S5는 2026-12-09에 로컬 Ollama `qwen3:8b`로 1회 실행되었다.
- 관련 기록: [Phase 1 기능 기록](../features/2026-12-01-phase1-disclosure-monitoring.md), [의사결정 기록](../DECISIONS.md)(ADR-013 ~ ADR-018).

## S1: corpCode.xml (G1 해결)

- ZIP 3.6 MB, 엔트리 1개 `CORPCODE.xml`(30 MB). UTF-8 선언이며 실제로 유효.
- 루트 `<result>`, 반복 `<list>`. 필드: `corp_code`, `corp_name`, `corp_eng_name`, `stock_code`, `modify_date`. **`corp_cls`(시장) 필드는 없다.**
- 120,112행 중 상장(비공백 `stock_code`) 4,023행. 비상장은 `stock_code`가 공백 1칸(`" "`)이므로 trim 후 null 처리.
- `corp_code`는 항상 8자리 숫자. `stock_code`는 6자리 숫자 3,945건, 영숫자 78건(예: `0001A0`, 패턴 9999A9).
- 데모 시드 6개 모두 정확히 해석됨: 엘앤에프 `00398701`/`066970`, 에코프로비엠 `01160363`/`247540`, 포스코퓨처엠 `00155276`/`003670`, 코스모신소재 `00129989`/`005070`, 에코프로 `00536541`/`086520`, LG화학 `00356361`/`051910`.

## S2: list.json (G4, G5, G14 해결, G6 부분)

- 시드 6개 회사, 365일: 626건, 서로 다른 `report_nm` 139개. 페이징 동작 확인(회사 3곳은 `totalPage` 2). `corp_cls`는 Y, K 관찰.
- `report_nm` 공백: 626건 중 264건에 후행 공백 패딩이 있고, 패딩 뒤에 자유 텍스트 접미가 붙기도 한다(예: `기타경영사항(자율공시)              (배당기준일 변경 안내)`, `권리락              (유상증자)`).
- 대괄호 접두(`pblntf_ty=B` 시장 전체 12개월 수집): `[기재정정]` 4127, `[첨부정정]` 450, `[첨부추가]` 57, `[정정명령부과]` 23, `[연장결정]` 6. 시드 회사 데이터에서 `[발행조건확정]`도 관찰.
- 종속회사 변형: `(종속회사의주요경영사항)`과 `(자회사의 주요경영사항)`(공백 포함) 둘 다 존재.
- `rm` 값: 빈 값, 유, 코, 공, 정, 코정, 유정, 연, 정연, 공정(한 글자 플래그의 연결). 정정 판별에 `rm`을 쓰지 않고 접두를 쓴다.
- G5: 제3자 5% 대량보유 보고서는 **발행사의 `corp_code`** 아래에 반환된다(예: 엘앤에프, `flr_nm`이 새로닉스/국민연금공단). 회사별 폴링으로 포착 가능.
- G14: 같은 1페이지를 반복 조회해도 순서와 집합이 동일. `rcept_dt` 내림차순이나 같은 날 안에서는 `rcept_no` 내림차순이 엄격하지 않다.
- `rcept_no` 날짜 접두와 `rcept_dt`가 4/626건에서 다름(`rcept_dt`가 1–4일 늦음, 예: `rcept_no` 접두 20261201 / `rcept_dt` 20261202; 시간 외/휴일 접수).
- `pblntf_ty=B` 시장 전체 수집: 서로 다른 `report_nm` 183개, 기본 이름 70개, 예시 314건(`D-report-name-examples.json`) → AC10 픽스처(≥40) 충족.
- `corp_code` 없이 `pblntf_ty=D` 3개월 조회는 6,874건(69페이지) → 회사별 폴링이 올바른 설계임을 확인.

## S3: document.xml (G2 해결, 014 지연 신규 발견)

- 응답은 ZIP. 대부분 엔트리 1개(`<rcept_no>.xml`). 사업보고서는 2개(`<rcept_no>.xml` 2.3 MB, `<rcept_no>_00760.xml` 0.5 MB 첨부).
- 가시 텍스트 길이: 이벤트 공시 2K–20K자, 사업보고서 135K + 65K자(Phase 2 및 LLM 컨텍스트, G16 관련).
- 모든 엔트리가 유효한 UTF-8. 1건(`20261201800887`, 자기교환사채만기전취득결정)은 HTML이며 `<meta charset=euc-kr>`를 선언하지만 바이트는 유효한 UTF-8.
- 태그 집합이 혼합 대소문자: DART XML(`DOCUMENT`, `BODY`, `SECTION-1..4`, `TITLE`, `P`, `TABLE/TR/TD/TE/TH/TU`, `SPAN`, `PGBRK`, `LIBRARY`, `EXTRACTION`, `COVER`, `SUMMARY`, `CORRECTION`, `IMAGE/IMG`, `TABLE-GROUP`, `A`)와 소문자 HTML(`html/head/body/table/tr/td/span/div/br/meta`, `STYLE`).
- 014 지연: `list.json`에는 이미 있는 `20261201000440`(2026-12-01 늦게 접수, `rcept_dt` 20261202)이 `document.xml`에서 014 "파일이 존재하지 않습니다."를 반환. 같은 날 저녁의 다른 공시는 조회 가능. 즉 원문 제공이 목록보다 늦다.
- 오류 응답은 JSON이 아닌 XML(`<result><status>..</status><message>..</message></result>`, `application/xml`). 존재하지 않는 `rcept_no`는 013 "접수번호 오류".

## 해결된 항목

| ID  | 결과 | 반영 |
| --- | ---- | ---- |
| G1  | 위 S1. `corp_cls` 없음, `stock_code` 영숫자 6자 | ADR-013 |
| G2  | 위 S3. ZIP 구조, UTF-8, 혼합 대소문자 태그 | ADR-017 |
| G4  | 위 S2. 접두/`rm`/공백 패턴 | ADR-014 |
| G5  | 발행사 `corp_code`로 제3자 5% 보고서 조회됨 | ADR-018 |
| G14 | 순서 안정, 같은 날 `rcept_no` 순서 불확실 → 자체 정렬 | ADR-016 |

G6(색인 지연)은 간접 관찰만 가능했다: 014 사례 1건으로 지연 재시도 정책을 정했다(ADR-015). 실제 지연 분포는 운영 중 `rcept_dt` 대비 `first_seen_at` 로깅으로 확인한다.

## 수동 확인 결과 (G10, G11, 2026-12-02)

- G11 해결: 뷰어 URL `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=<rcept_no>`는 유효한 접수번호이면 해당 공시 페이지를 열고, 무효한 접수번호이면 "거부" 페이지를 반환한다. `DART_VIEWER_URL_TEMPLATE` 기본값으로 확정.
- G10 부분 해결: 이용약관(https://opendart.fss.or.kr/intro/terms.do) 확인 결과
  - 표시, 재배포, 상업적 이용, 저장을 금지하는 조항은 없고 출처 표기 의무도 없다.
  - 제16조 ④: 저작권법·공공데이터법을 따른다. 제19조 ②: 인증키를 제3자가 사용하면 안 된다. 제23조: 정확성 면책.
  - FAQ "공시정보를 상업적으로 사용해도 되나요?"는 본문을 읽을 수 없었다. 상업적 사용 전 사용자가 직접 확인해야 한다.
  - UI는 "출처: 금융감독원 DART"를 표시한다.
- 일일 호출 한도: 020 오류 문구에 "일반적으로 20,000건"으로 안내된다(앱 소프트 상한 기본 10,000건은 유지).
- S5 실행 가능: 로컬 Ollama에 `qwen3:8b`, `llama3.1:8b`, `exaone3.5:7.8b`, `qwen2.5:7b`(+ 임베딩 `bge-m3`)가 있다.

## 미검증 항목

| ID  | 상태 | 임시 처리 |
| --- | ---- | --------- |
| G3  | 020 응답을 유발하지 않고는 관찰 불가 | 초기화 시각 기본 00:00 KST, `DART_QUOTA_RESET_HOUR_KST`로 설정 |
| G6  | 간접 관찰만 | 지연 재시도 + `first_seen_at` 로깅 |
| G10 | 부분 해결(위 "수동 확인 결과"). FAQ 상업적 사용 본문만 미확인 | 상업적 사용 전 사용자 확인, 폴백은 원문 뷰어 관리자 전용 토글 |
| G11 | 해결(2026-12-02) | `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=<rcept_no>`를 `DART_VIEWER_URL_TEMPLATE`로 템플릿화 |
| G16 | 대체됨 (2026-12-09, [S5 결과](2026-12-09-s5-llm-spike.md)): ~~S5 미실행(이제 로컬 Ollama 모델로 실행 가능)~~ 부분 해결 | `LLM_MAX_INPUT_CHARS` 절단, 일일 상한 유지 |

## 설계 결정 요약

- 시장(`corp_cls`)은 `corpCode.xml`에 없으므로 `list.json`/`company.json`에서 취득(ADR-013).
- `report_nm` 정규화 및 접두/종속회사 규칙(ADR-014).
- 신규 공시의 014는 24시간 이내이면 백오프 재시도(ADR-015).
- `rcept_dt`는 `rcept_no`에서 유도하지 않음(ADR-016).
- 문서 디코딩은 유효한 UTF-8 우선, 대소문자 무시 추출기(ADR-017).
- 제3자 5% 보고서는 회사별 폴링으로 충분, 폴백 불필요(ADR-018).

## 코드/설정 후속 영향 (미반영)

- `src/core/config/env.ts`의 `DOCUMENT_NOT_FOUND_RETRY_MIN` 기본값은 현재 `10,60,240`이다. ADR-015의 일정(10분, 30분, 2시간, 6시간, 24시간 = `10,30,120,360,1440`)과 다르므로 M4 구현 시 조정이 필요하다.
- `corp.stock_code`는 `char(6)`이므로 영숫자 허용 여부를 M1 스키마(`0002`)에서 확인한다(타입은 유지 가능, 검색 로직의 "숫자만 접두 검색" 가정은 수정 필요).
