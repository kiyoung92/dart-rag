# Phase 3 P3-M4 재무 수치 골든 평가 (이슈 #96, P3-24)

최종 수정: 2026-12-16

## 개요

- 목적: 인수 기준 P3-24 "회사 3곳 이상 × 2개 연도의 저장 수치가 공시 문서 수치와 문서의 반올림 단위 안에서 일치한다"를 검증한다. 비교 화면의 숫자가 실제 사업보고서와 같은지를 개발 DB의 `fin_key_account`에서 직접 확인한다.
- 실행일: 2026-12-16(KST). 출처: 금융감독원 DART.
- 결과: **게이트 통과.** 비교 가능한 46쌍이 모두 PASS, 불일치 0건, 해당 없음(`n/a`) 2건. 4개 회사 모두 두 연도가 통과했다.
- 결과 데이터: [p3-m4-fin-golden-results.json](data/p3-m4-fin-golden-results.json)(집계만). 정답 파일: [p3-m4-fin-golden-truth.json](data/p3-m4-fin-golden-truth.json)(수정하지 않는다).
- 관련 기록: [Phase 3 기능 기록](../features/2026-12-15-phase3-peer-comparison.md), [ADR-110](../DECISIONS.md), [P2-25 평가 선례](2026-12-14-p2-m5-qa-eval.md).

## 방법

실행 도구는 `pnpm eval:fin`(`scripts/eval/fin-golden.ts`, 순수 함수는 `scripts/eval/fin-golden-lib.ts`)이며 CI에서 돌지 않는다. 단계는 다섯 가지다.

| 단계 | 하는 일 | OpenDART 호출 |
| ---- | ------- | ------------- |
| `--phase=fetch` | 개발 DB `fin_key_account`에서 (회사, 연도, 기준)별 가장 많이 쓰인 `rcept_no`를 읽고, 그 공시의 `document.xml`을 내려받아 저장소 밖 캐시에 둔다 | 최대 10회(예상 8회) |
| `--phase=extract` | 캐시한 ZIP에서 `연결재무제표`와 `재무제표` 절의 표 행과 `(단위 : …)` 문장을 뽑아 `spikes-output/p3m4-fin-golden/`(gitignore)에 쓴다 | 0회 |
| `--phase=compare` | 정답 파일과 개발 DB 저장값을 비교한다. `--truth`와 `--expect-sha256`이 필요하다 | 0회 |
| `--phase=crosscheck` | `fin_key_account`를 이미 저장한 `fin_raw_statement`(`fnlttSinglAcntAll`)와 대조한다 | 0회 |
| `--phase=drop` | 평가용 DB `dart_api_eval`을 지운다 | 0회 |

- 정확한 공시 버전: 각 (회사, 연도)의 `fin_key_account`에 저장된 `rcept_no`를 그대로 썼다. 대상마다 `rcept_no`는 1개였다(정정 공시가 섞이지 않음).
- 호출 예산: 상한 `FIN_GOLDEN_MAX_CALLS = 10`. 호출 전에 내려받을 ZIP 수가 상한을 넘으면 실패하고, 매 호출 전 `assertCallBudget`을 검사하며, 가드된 `fetch`가 재시도를 포함한 모든 HTTP 시도를 세고 OpenDART 출처만 허용한다(재시도는 1회로 제한). 캐시가 있으면 재실행은 0회다.
- 호출 원장: 평가 DB `dart_api_eval`의 `api_call_ledger`에 `document.xml` 8행만 남았다(P2-25 선례).
- 파일 보관: 캐시는 저장소 밖(`EVAL_CACHE_DIR` 아래 `p3m4-fin-golden/`)에 디렉터리 0700, 파일 0600으로 원자적으로 쓴다. 보고서 본문은 저장소에 커밋하지 않는다.

### 개발 DB 읽기 전용 가드

개발 DB `dart_api`를 읽는 단계(`fetch`의 대상 조회, `compare`, `crosscheck`)에는 다음 가드가 있다([ADR-110](../DECISIONS.md)).

- `finGoldenReadUrl`: `localhost`/`127.0.0.1`의 포트 54339, DB 이름이 정확히 `dart_api`인 URL만 허용한다. `dart_api_test`, `dart_api_eval`, 다른 호스트·포트는 거부한다. URL 쿼리 매개변수는 `sslmode`, `application_name`만 허용한다(수정 1회차, 아래 "검증 이력" 참조). 같은 허용 목록을 기존 `evalDbUrls`(`scripts/eval/eval-db.ts`)에도 적용했다.
- 세션 옵션 `default_transaction_read_only=on`, `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`, 접속 직후 `current_database()`와 `transaction_read_only` 재확인, 종료 시 `ROLLBACK`.
- `assertSelectOnly`: 모든 문장이 `SELECT`/`WITH`로 시작하고 `;`, 주석, 쓰기·세션·잠금 키워드가 없어야 한다. 이것은 보조 장치다(아래 한계 참조).
- 연결 문자열과 비밀번호는 마스킹 대상으로 등록한다.

## 블라인드 절차

1. `extract` 결과(DB 값이 없고 보고서 줄만 담긴 `extract-*.json`)만 라벨러에게 준다. 라벨러는 DB·네트워크·`src/` 코드·이 회사들의 값을 다룬 문서를 읽지 않았다.
2. 라벨러는 (회사, 연도, 기준, 계정)마다 인쇄된 값, 표 단위, 부호, 출처 줄 번호를 옮겨 적거나 `absent`로 표시한다. 당기 열(첫 값 열)만 사용했고 전기 열은 쓰지 않았다. 음수는 인쇄된 그대로 둔다(예: `(16,127,329)`).
3. 결과 `docs/research/data/p3-m4-fin-golden-truth.json`의 sha256을 `compare` 실행 전에 고정했다: `437f8e375a7b7a49f80a67fc27383e33b4b1c2141ba0ff1567271eea124fe4f4`. `parseTruth`가 불일치하면 실행을 거부한다.
4. 그 다음에 `compare`를 실행했다. 라벨러는 `compare.json`, `crosscheck.json`, `fetch.json`을 읽지 않았다.

정답 파일은 공시 수치·표 이름·줄 번호만 담고 보고서 본문 문장은 담지 않는다.

## 대상과 허용 오차

| 회사 | `corp_code` | 기준 | 통화 | 표 단위 | 고른 이유 |
| ---- | ----------- | ---- | ---- | ------- | --------- |
| 삼성전자 | `00126380` | CFS | KRW | 백만원 | 대기업, 큰 단위 표 |
| 현대해상 | `00164973` | CFS | KRW | 원 | 보험업(매출액 행 없음), 2024 보고서는 4월 공시(정정으로 추정) |
| 써니전자 | `00138057` | OFS | KRW | 원 | 별도 기준만 있는 소형사 |
| 코오롱티슈진 | `01245062` | OFS | USD | USD | 외화 보고 |

연도는 2024와 2025. 계정은 `revenue`, `operating_income`(저장값은 U2 규칙으로 선택), `net_income`, `total_assets`, `total_liabilities`, `total_equity` 6개. 4 × 2 × 6 = **48쌍**.

허용 오차(실행 전에 고정): 저장값 s, 정답값 g, 표 단위 배수 m(원 1, 천원 10³, 백만원 10⁶, USD 1)일 때 **`2|s − g·m| ≤ m`이면 PASS**다. 즉 정답값을 표 단위의 절반 안에서 반올림해 허용한다(단위가 원이면 정확 일치). 양쪽이 모두 없으면 `n/a`(세지 않음), 한쪽에만 있으면 FAIL, 통화가 다르거나 라벨이 없는 쌍도 FAIL이다. 게이트는 비교 가능한 쌍의 100% PASS다. 참고용으로 `|차이| ≤ m`인 쌍 수(`withinOneUnit`)도 센다.

## 결과

| 회사 | 연도 | 기준 | 단위 | PASS | FAIL | n/a |
| ---- | ---- | ---- | ---- | ---- | ---- | --- |
| 삼성전자 | 2024 | CFS | 백만원 | 6 | 0 | 0 |
| 삼성전자 | 2025 | CFS | 백만원 | 6 | 0 | 0 |
| 현대해상 | 2024 | CFS | 원 | 5 | 0 | 1 |
| 현대해상 | 2025 | CFS | 원 | 5 | 0 | 1 |
| 써니전자 | 2024 | OFS | 원 | 6 | 0 | 0 |
| 써니전자 | 2025 | OFS | 원 | 6 | 0 | 0 |
| 코오롱티슈진 | 2024 | OFS | USD | 6 | 0 | 0 |
| 코오롱티슈진 | 2025 | OFS | USD | 6 | 0 | 0 |
| **합계** | | | | **46** | **0** | **2** |

- 48쌍 중 비교 가능 46쌍이 모두 PASS(100%), 모두 `|차이| ≤ m`(`withinOneUnit` 46). 쌍별 차이는 모두 0이었다(`maxAbsDiff` 0). 4개 회사 모두 두 연도가 통과했다. 게이트: 통과.
- `n/a` 2건: 현대해상 2024·2025 `revenue`. 보험업 연결 포괄손익계산서에 매출액 행이 없고 보험영업수익·보험수익·재보험수익·투자영업수익만 있다. 라벨러는 다른 행으로 대체하지 않고 `absent`로 표시했고, 저장값도 없어 양쪽 모두 없음이다.
- OpenDART 호출: `fetch` 8회(상한 10), 막힘 0건, 실패 0건. 호출 원장 `document.xml` 8행. `extract`(2회 실행)·`compare`·`crosscheck`는 0회.

## 보조 대조 (crosscheck)

`fin_key_account`를 같은 DART 데이터 계열인 `fin_raw_statement`(`fnlttSinglAcntAll` 원본 응답)와 `account_id`로 대조했다. **독립 출처가 아니다.** 같은 계열 안의 일관성 확인이다.

- 원본 응답 10건, 회사 10곳, 쌍 100(계정 5 × 당기·전기 × 10건), 비교 가능 92, **일치 92, 불일치 0**, `n/a` 8(금융회사의 `ifrs-full_Revenue` 행 없음 추정). 골든 4개 회사만 보면 비교 가능 28, 일치 28.
- 당기(`thstrm`)는 같은 연도, 전기(`frmtrm`)는 전년도의 `fin_key_account`와 비교했다. 상세 행(`account_detail`)은 제외했다.
- 이전에 개발 DB에서 직접 질의했을 때의 "46/46"은 쌍 정의가 달랐다(총자산·부채·자본·매출·순이익 5계정 × 10회사 × 2연도 중 비교 가능한 것). 이 문서의 기준은 위 92/92다.

## 추출 단계에서 있었던 일

- `extract` 첫 실행에서 모든 파일의 `(단위 : …)` 문장이 0건이었다. DART는 단위 문장을 한 칸짜리 표 행으로 두는데 처음 규칙은 표 행을 건너뛰었기 때문이다. `isUnitStatement(kind, text)`를 추가해 "표 행이 아니거나 ` | ` 구분이 없는 표 행"을 단위 문장으로 인정했다(여러 칸 계정 행인 `기본주당이익 (단위 : 원) | …`은 제외). 수정 뒤 8개 파일 모두 절 2개, 단위 문장 4~10개, 단위 해석 실패 0건이었다.
- 추출은 `2. 연결재무제표`와 `4. 재무제표` 절을 `N. (연결)재무제표` 제목으로 찾는다(현재 `section_path`가 비어 있어서). 8개 대상 모두 절을 찾았고 잘림은 없었다.

## 한계와 주의

- **추출 휴리스틱은 4개 회사·2개 연도에서만 검증했다.** 제목 형식이나 표 구조가 다른 보고서에서는 절을 찾지 못할 수 있고, 그 경우 `sections: 0`으로 실행이 비정상 종료한다(요약 파일에 기록).
- **보험업 매출액은 `n/a`다.** 매출액을 보험업 수익 항목으로 대체하지 않는다. 금융회사의 매출액 비교 가능 여부는 이 평가가 보장하지 않는다.
- **코오롱티슈진은 USD 표와 원화 환산 표를 함께 싣는다.** `4. 재무제표`에 같은 재무제표가 USD(먼저)와 원(원화 환산) 두 벌로 나온다. 저장 통화가 USD이므로 USD 표를 정답으로 삼았다(항목마다 비고 기록). 원 표는 값이 다르다.
- **정정 공시:** 현대해상 2024 보고서는 4월 공시이지만 이 평가는 `fin_key_account`에 저장된 `rcept_no`와 같은 문서를 읽었으므로 같은 버전끼리 비교한다.
- **표본:** 4개 회사·2개 연도·6개 계정이다. 통계적 대표성이 아니라 사업 유형(대기업, 보험업, 별도 전용 소형사, 외화 보고) 확인용이다.
- **`assertSelectOnly`는 보조 장치다.** `SELECT ... INTO`나 `set_config(...)`를 거부하지 않는다. 실제 방어는 읽기 전용 세션·`READ ONLY` 트랜잭션·고정 SQL·호스트·포트·DB 이름 가드이며 이 스크립트는 로컬 전용이다.
- **크로스체크는 독립 출처가 아니다.** 같은 DART 데이터 계열이다.

## 재현 방법

`.env`의 `OPENDART_API_KEY`와 로컬 Postgres(`localhost:54339`)가 필요하다. 값은 기록하지 않는다.

```
pnpm eval:fin --phase=fetch        # OpenDART 호출 최대 10회, 캐시가 있으면 0회
pnpm eval:fin --phase=extract      # 0회
pnpm eval:fin --phase=compare --truth=docs/research/data/p3-m4-fin-golden-truth.json --expect-sha256=437f8e375a7b7a49f80a67fc27383e33b4b1c2141ba0ff1567271eea124fe4f4
pnpm eval:fin --phase=crosscheck   # 0회
pnpm eval:fin --phase=drop         # 평가 DB 삭제
```

## 검증 이력

- 코드 리뷰: `No blocking findings`(LOW 2). 보안 리뷰: `No security blockers`(LOW 1: 쿼리 매개변수로 `host`/`port`를 덮어쓰는 우회). DB 리뷰: `No DB blockers`(LOW 3). 수정 1회차에서 URL 쿼리 매개변수 허용 목록(`sslmode`, `application_name`)을 `finGoldenReadUrl`과 `evalDbUrls`에 넣었다.
- 단위 테스트: `tests/unit/eval/fin-golden-lib.test.ts`(허용 오차, 단위 해석, `isUnitStatement`, sha256 고정, 정답 파일 검증, URL 가드, `assertSelectOnly`, 호출 상한), `tests/unit/eval/eval-db-guard.test.ts`, `tests/unit/tooling/eval-not-in-ci.test.ts`.
