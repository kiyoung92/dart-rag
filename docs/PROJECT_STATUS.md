# 프로젝트 현황

최종 수정: 2026-12-17

## 현재 목표

- 커밋 해시 안내: M0–M4와 하드닝 배치 등 2026-12-09 이전 항목의 커밋 해시(`9d828f0` ~ `42d53d4`)는 공개 전 로컬 이력 기준이다. 공개 저장소 `kiyoung92/dart-rag`에서는 같은 변경이 PR #1–#38(커밋마다 feature → develop squash, develop → main 병합 커밋)로 다시 올라가 해시가 다르다. 이후 작업은 이슈와 PR 번호로 기록한다(작업 전 이슈 등록, feature PR은 `Refs #N`, release PR은 `Closes #N`).
- **2026-12-17: 현재 목표 — 이슈 #120 로컬 Docker 배포와 Phase 4 이월 정리 구현·테스트·QA·1~2회차 리뷰 완료, 커밋·PR 전(브랜치 `feature/120-local-docker-deploy`, 커밋·PR 해시는 병합 후 기록).** `docker compose up -d` 하나로 db → migrate(보호 모드) → web(`127.0.0.1:3000`) + worker를 띄운다. 개발 DB 볼륨 `dart_api_pgdata`를 재사용하고(D1), 미적용·앞선 마이그레이션은 종료 코드 3으로 거부한다(D2, [ADR-129](DECISIONS.md)). 이월 3건(깨진 퍼센트 인코딩 경로 400, "이전 관심 회사" 배지 규칙 [ADR-130](DECISIONS.md), 차트 라벨·폭)을 닫았다. 새 의존성·스키마 변경 없음. 검증: 단위 3533, 통합 3459, E2E 데스크톱 636·모바일 636·무키 6, `pnpm test:docker` 75/75, QA `PASS`, code·security·DB 리뷰 통과. 기록: [기능 기록](features/2026-12-17-local-docker-deploy.md). **병합 뒤 운영 작업(D3: 개발 DB 백업 → 배포 스택 시작 → 관심 회사 3~5곳, 첫날 OpenDART 호출 상한 300회 → 스윕 `EXPLAIN` · `hyslr` L−1/L−3 확인 → `dart_api_eval` 삭제)은 진행 예정이며 아직 하지 않았다.**
- 2026-12-17: (이전 목표, 병합됨: feature `a5be9ce` → develop `cff6284` PR #118 → main `29b5b7e` PR #119) 이슈 #117 P4-M3(차트·CSV·링크·골든 평가·하드닝) 구현·검증·리뷰 완료·병합(브랜치 `feature/117-p4m3-ownership-finish`, 2회차 델타 재검토 code `No blocking findings`·DB `No DB blockers`, 푸시 전 보안 검사 `No security blockers`). Phase 4(P4-M0~M3) 완료.** 최대주주 그룹 지분율 추세 차트(P4-17, [ADR-125](DECISIONS.md)), 공개 `GET /api/ownership/export` CSV(P4-27, [ADR-126](DECISIONS.md)), 알림 행·공시 상세의 "지분 현황" 링크(P4-28, [ADR-127](DECISIONS.md)), 대량보유 알림 회귀(P4-20), 로컬 골든 평가 `pnpm eval:own`(P4-24)을 만들었다. 골든 게이트 28/28 PASS(OpenDART 77/100회)였고 `hyslr` 연도 간격 점검은 FAIL이어서 사용자가 `hyslr`을 5개 연도 모두 받기로 결정했다(회사당 최초 적재 `16 + P`회, [ADR-128](DECISIONS.md), [연구 기록](research/2026-12-17-p4-m3-own-golden.md)). 스키마·마이그레이션·새 의존성은 없다. 기록: [기능 기록](features/2026-12-16-phase4-ownership.md)의 "P4-M3 구현 계획·구현 내역"과 "검증 이력 6회차".
- 2026-12-17: (이전 목표, 병합됨: feature `e94cd71` → develop `100d3a9` PR #115 → main `a3c13f2` PR #116) 이슈 #114 P4-M2 지분 읽기 모델과 화면 구현·검증·리뷰 완료, 병합됨(브랜치 `feature/114-p4m2-ownership-screens`, 최종 재검토 통과).** 공개 `/ownership`(관심 회사 목록: 최대주주 그룹 지분율·기준일·최근 365일 5% 보고 건수·최근 5% 보고일·"이전 관심 회사" 표)과 `/ownership/{corpCode}`(최대주주 현황·변동 내역, 5% 대량보유 보고 타임라인, 주식 수 이력, 출처 링크, 관리자 "지금 갱신" 버튼), 내비게이션 "지분 현황"을 만들었다. 스키마·마이그레이션·새 API·새 의존성은 없다. 결정은 [ADR-124](DECISIONS.md), 기록은 [기능 기록](features/2026-12-16-phase4-ownership.md)의 "P4-M2 구현 계획·구현 내역"과 "검증 이력 5회차". P4-M1에서 이월한 P4-9(방문자 페이로드)와 P4-25(이전 관심 회사 라벨)를 닫았다. 다음은 P4-M3.
- 2026-12-17: (이전 목표, 병합됨) 이슈 #111 P4-M1 지분 적재(브랜치 `feature/111-p4m1-ownership-ingest`): feature `963984d` → develop 스쿼시 `64552c1`(PR #112) → main `911db05`(PR #113). 마이그레이션 `0013_p4_ownership`(테이블 7개)을 사용자 승인과 `pg_dump` 백업 뒤 개발 DB에 적용했다. 워커 전용 모듈 `src/core/ownership/`, 큐 `ownership.refresh`, 원장 목적 `ownership`, 관리자 `POST /api/admin/ownership/refresh`, `/status`의 "지분 데이터 적재" 섹션, 공용 워커 루프 스모크 테스트(D11-c)를 만들었다. 결정은 [ADR-120](DECISIONS.md) ~ [ADR-123](DECISIONS.md), 기록은 [기능 기록](features/2026-12-16-phase4-ownership.md). 최종 테스트와 수정 2회차 변경분의 최종 재검토는 병합 후 기록.
- 2026-12-16: (이전 목표, 병합됨: feature `a60003d` → develop 스쿼시 `380577f` PR #109 → main `773cbf8` PR #110) 이슈 #108(D11-a) `/compare/statements` 회사 선택기·옵션 폼 통합 구현·검증 완료(브랜치 `feature/108-statements-selector`).** 두 화면이 같은 `CompareSelector`·`CompareOptions`를 쓰고, 연도는 URL에 명시한 창 안 연도만 유지하며(D1-a), 슬롯 안내는 인라인이다(D2, [ADR-119](DECISIONS.md)). 검증: 단위 2914, 통합 3025, 영향 E2E 244(데스크톱·모바일), QA `PASS`, code `No blocking findings`, security `No security blockers`. 최종 델타 재검토와 QA 재확인은 병합 후 기록. 기능 기록: [Phase 3](features/2026-12-15-phase3-peer-comparison.md)의 "/compare/statements 회사 선택기·폼 통합 (#108)". **다음은 P4-M1 계획.**
- **2026-12-16: (이전 목표, 병합됨) P4-M0 스파이크 완료(이슈 #105, feature `75f777f` → develop `0f594b6` PR #106 → main `8b51da1` PR #107). 이전 문구: P4-M0 스파이크 완료, 병합 대기(이슈 #105, 브랜치 `feature/105-p4m0-ownership-spike`).** OpenDART 68/100회로 네 지분 엔드포인트를 실측했다([결과](research/2026-12-16-p4-m0-spike.md), [ADR-116](DECISIONS.md)~[ADR-118](DECISIONS.md)). 핵심: `majorstock`은 약 2년 창만 주므로 사용자가 D3를 "2년 + 이전은 공시 목록만"으로 바꿨다(수치 행은 계속 쌓고, 더 오래된 5% 보고는 `list.json` D001 메타데이터만, 장기 추세는 DS002 연말 값). D2 변경 없음(네 엔드포인트 모두 사용 가능), 회사당 최초 14회·정상 상태 주당 약 1회. 개발 DB는 `filing` 0행·관심 회사 0곳이라 `rcept_no` 조인과 관심 회사 규모는 측정하지 못했다. 기능 기록: [Phase 4](features/2026-12-16-phase4-ownership.md).
- **2026-12-16: 현재 목표 — Phase 4(지분/주주 변동 추적) 계획 단계, 이슈 #102, 브랜치 `feature/102-phase4-plan`(develop `43ba343`에서 분기).** product-analyst 분석 뒤 사용자가 제품 결정 D1–D11을 모두 권장안으로 승인했다([ADR-115](DECISIONS.md)): 활성 관심 회사만, 출처 `majorstock`·`hyslrSttus`·`hyslrChgSttus`·`stockTotqySttus`, 최근 5개 사업연도 + 대량보유 전체 이력, 결정적 이름 정규화(병합 없음), `/ownership`·`/ownership/{corpCode}` + SVG 차트 1개, 알림 변경 없이 링크만, 주간 + 관리자 갱신 + 새 공시 감지, LLM 없음, 회사별 CSV, 공개 표시. 인수 기준 P4-1~28, 마일스톤 P4-M0~M3(스파이크 호출 ≤100회)는 [기능 기록](features/2026-12-16-phase4-ownership.md). 구현은 시작하지 않았다.
- **2026-12-16: P3-M4 내보내기·차트·골든 평가·하드닝 구현·검증·리뷰 완료·병합(이슈 #96, 브랜치 `feature/96-p3m4-export-chart-eval`): feature `9ade1f3` → develop 스쿼시 `34c89fb`(PR #97, `Refs #96`) → 릴리스 PR #98로 main `77d3bcb`(`Closes #96`, `Closes #78`). 이것으로 Phase 3(P3-M0~M4) 구현이 끝난다.** 설명: 공개 `GET /api/compare/export`(CSV: 긴 형식 12열, UTF-8 BOM, CRLF, 정확한 금액, 수식 접두 방어, [ADR-108](DECISIONS.md)), `/compare`의 `metric` URL 상태와 서버 렌더 SVG 추세 차트(18개 지표, [ADR-109](DECISIONS.md)), P3-24 골든 평가 `pnpm eval:fin`(48쌍 중 비교 가능 46쌍 모두 PASS, OpenDART 8회, [연구 문서](research/2026-12-16-p3-m4-fin-golden.md), [ADR-110](DECISIONS.md)), 하드닝 H1·H3·H7·H17·H19([ADR-111](DECISIONS.md)~[ADR-113](DECISIONS.md)). 마이그레이션 없음, 새 의존성 없음. 기록은 [기능 기록](features/2026-12-15-phase3-peer-comparison.md)의 P3-M4 절. 대체됨 (2026-12-16): ~~다음은 P3-M4 계획~~ P3-M4 구현 완료. 최종 델타(수정 1회차) 재검토: security `No security blockers`(발견 없음, 1차 LOW 해소 확인), code `No blocking findings`(발견 없음, 테스트 약화 없음).
- **2026-12-16: P3-M3 전체 재무제표 조회 완료·병합(이슈 #90, 브랜치 `feature/90-p3m3-full-statements`): feature `dc07b9c` → develop 스쿼시 `732d045`(PR #91) → 릴리스 PR #92로 main `ffb1186`, 이슈 #90 종료.** 병합 후 개발 DB `0012` 적용과 실호출 재측정(U12)을 마쳤다(아래 "병합 후 결과", 이슈 #93). 마이그레이션 `0012_p3_fin_full_statement`(`fin_full_statement` 스냅숏 jsonb, `fin_raw_statement` 원본 `rcept_no`별 무기한 보존), `fnlttSinglAcntAll` 클라이언트와 원장 목적 `fin_full`, 큐 `fin.fetch_full`(dart 레인, 회사당 항목 최대 10개 = 5년 × CFS·OFS), 스케줄러 스윕(활성 관심 상장사, `FIN_FULL_ENABLED`), 관리자 `POST /api/admin/financials/full-statements`(202/400/404/409), 공개 `/compare/statements`(표준 `account_id` 정렬, IS+CIS 합침, 값만, 회사별 통화, 관리자 버튼과 5초 폴링). 사용자 결정 U1–U12 모두 권장안. 검증 2회차: 단위 2361, 통합 2972, E2E 994, QA `PASS`(2회), code·security·db 모두 차단 없음(수정 사이클 1회). 결정은 [ADR-103](DECISIONS.md)~[ADR-107](DECISIONS.md), 기록은 [기능 기록](features/2026-12-15-phase3-peer-comparison.md). **병합 후 결과(2026-12-16, 이슈 #93): 개발 DB `0012` 적용(`pg_dump` 백업 `dart_api-pre0012.dump`, 저장소 밖, 이력 13행, `fin_key_account` 339,931행 유지). U12 재측정: 소형주 6곳·금융업 4곳, 호출 14회(오류 0, `013` 4회), 주요 재무제표 비표준 집계 77/1,123 = 6.9%(스파이크 10.8%)로 ADR-090 기준 20% 미만, 회사별 최대 아센디오 21.3%는 기록만([연구 문서](research/2026-12-16-p3-m3-full-statement-remeasure.md), [ADR-090 보완](DECISIONS.md)). 다음은 P3-M4 계획.**
- 2026-12-15: (이전 목표, P3-M2 병합 완료) P3-M2 비교 읽기 모델과 UI(이슈 #87, 브랜치 `feature/87-p3m2-compare`): feature `dc0b278` → develop 스쿼시 `d2ecb28`(PR #88) → 릴리스 PR #89로 main `5cdc556`. 설명: 공개 `/compare`(URL 상태 `a`·`b`·`unit`·`basis`, 핵심 21행, 연도 우선 열, 연결 우선 `auto` 기준과 엄격 토글, "차이 (A − B)" 열, 열별 출처 링크, 재무 비교 내비게이션)와 공개 `GET /api/compare/companies/search`(재무 데이터가 있는 회사만, 동일 출처 검사만). 순수 BigInt 엔진 `src/lib/compare-*`, 스냅샷 읽기 `src/server/queries/compare.ts`. 마이그레이션·새 의존성·새 인덱스 없음. 결정은 [ADR-096](DECISIONS.md)~[ADR-102](DECISIONS.md), 기록은 [기능 기록](features/2026-12-15-phase3-peer-comparison.md). 대체됨 (2026-12-16): ~~다음은 P3-M3(전체 재무제표 조회) 계획~~ P3-M3 구현 완료.
- 2026-12-15: (이전 목표, 반영 완료) P3-M1 주요계정 일괄 적재(이슈 #84): feature `dee8d10` → develop 스쿼시 `5df517e`(PR #85) → 릴리스 PR #86으로 main `b62f867`. 개발 DB `dart_api`에 마이그레이션 `0011`을 `pg_dump` 백업(`dart_api-pre0011.dump`, 저장소 밖) 뒤 적용했고 라이브 적재를 마쳤다(2021–2025 모두 `completed`, 실패 배치 0, 행 339,931개 약 78 MB). 대체됨 (2026-12-15, [기능 기록](features/2026-12-15-phase3-peer-comparison.md)): ~~다음은 P3-M2 계획~~ P3-M2 완료.
- 2026-12-15: (이전 목표) P3-M1 설명: 마이그레이션 `0011_p3_fin_key_account`(`fin_key_account`, `fin_load_period`), 큐 `fin.bulk_load`, 워커 전용 모듈 `src/core/financials/`, 스케줄러 갱신, `POST /api/admin/financials/refresh`, `/status`의 "재무 데이터 적재 (주요계정)" 섹션과 관리자 버튼 "재무 데이터 지금 갱신". 결정은 [ADR-091](DECISIONS.md)~[ADR-095](DECISIONS.md), 기록은 [기능 기록](features/2026-12-15-phase3-peer-comparison.md). 대체됨 (2026-12-15): ~~개발 DB `0011` 적용은 병합 후 예정~~ 적용 완료.
- 2026-12-15: (이전 목표, 반영 완료) P3-M0 스파이크(이슈 #81): feature `5d7a670` → develop 스쿼시 `626fade`(PR #82) → 릴리스 PR #83으로 main `bffa2b9`. OpenDART 호출 99회/150회로 `fnlttMultiAcnt` 등을 실측했다. 한 응답에 CFS·OFS 모두, 데이터 없음은 `013`, 101곳은 `021`, 100개 배치 1건이 HTTP 200 + HTML 오류 페이지로 결정적 실패(분할 재시도로 우회), `stock_code` 4,025곳 중 2025 데이터 2,715곳(측정 분모 3,925곳 기준 69.2%, 배치 29의 100곳 미측정), 비표준 `account_id` 10.8% < 20%로 D4 확정. 제품 코드·DB 변경 없음. 결과: [스파이크 결과](research/2026-12-15-p3-m0-spike.md), [ADR-087](DECISIONS.md)~[ADR-090](DECISIONS.md), [기능 기록](features/2026-12-15-phase3-peer-comparison.md). 대체됨 (2026-12-15, [기능 기록](features/2026-12-15-phase3-peer-comparison.md)): ~~다음은 P3-M1 계획~~ P3-M1 완료.
- **2026-12-15: (이전 목표) Phase 3(회사 간 재무 비교), 이슈 #78, 브랜치 `feature/78-phase3-plan`. 계획 단계.** product-analyst 분석 후 사용자가 제품 결정 D1–D12를 모두 권장안으로 확정했다([ADR-086](DECISIONS.md)): 사업보고서 연간 5개 회계연도, 원 주요계정 + 코드 계산 비율 + YoY, 연결 우선(별도 대체 + 엄격 토글), Python 없음, 전체 상장사 일괄 적재, 주 1회 갱신 + 관리자 "지금 갱신", 관심 회사 전체 재무제표 선적재, 표 + 인라인 SVG 차트, 임의의 두 회사 비교, CSV 내보내기, LLM 없음, 저장된 비교 없음. 인수 기준 P3-1~25, 마일스톤 P3-M0~M4는 [기능 기록](features/2026-12-15-phase3-peer-comparison.md). **다음은 P3-M0 스파이크**(OpenDART 호출 ≤150회, 제품 코드 없음).
- 2026-12-15: (이전 목표, 반영 완료) 이슈 #75(P2-M5 이월 정리). 구현·검증·리뷰 완료 후 전달: feature `1188da3` → develop 스쿼시 `25cf491`(PR #76, `Refs #75`) → 릴리스 PR #77로 main 병합 커밋 `6e0e072`(`Closes #75`). 새 의존성과 API 변경 없음, 마이그레이션 1개. (1) 마이그레이션 `0010_p2_drop_chunk_trgm`: 미사용 `report_chunk_body_trgm_idx`(trgm GIN) 삭제, `pg_trgm`은 유지, 롤백은 `DATA_MODEL.md`의 `rollback-0010`(가장 먼저 실행)([ADR-082](DECISIONS.md)). (2) D7 월·일 규칙: 인용·질문의 날짜와 보고서 기말(충돌 규칙, 쌍 규칙)을 근거로 인정([ADR-083](DECISIONS.md)). (3) Q&A는 `LLM_TIMEOUT_MS` 기본 300초를 요약과 공유, `.env.example` 주석만 수정([ADR-084](DECISIONS.md)). (4) `retrieval-plan.test.ts` 지연 단언을 블록 최대 3회 중 최선의 p95로 판정, 한도 200 ms 유지([ADR-085](DECISIONS.md)). 검증: 단위 1902(73개 파일), 통합 2517(99개 파일), `typecheck`/`lint`/`format:check`/`build`/`build:worker` 통과, E2E는 UI 변경이 없어 실행하지 않음, QA 불필요. 리뷰: 1라운드 차단 없음(code F1 MEDIUM + LOW) → 수정 사이클 1, 2라운드 차단 없음(code R2-F1 MEDIUM + LOW 2건) → 수정 사이클 2, 3라운드 code·security·db 모두 발견 없음(`No blocking findings`, `No security blockers`, `No DB blockers`). **개발 DB `dart_api`에 `0010`을 2026-12-15에 적용했다**(`pg_dump` 백업 `dart_api-pre0010.dump`는 저장소 밖에 보관, 마이그레이션 기록 11행, `report_chunk_body_trgm_idx` 없음, `corp_name_trgm_idx`와 `pg_trgm` 있음 확인). 상세: [기능 기록](features/2026-12-10-phase2-report-qa.md)의 "P2-M5 이월 정리 (이슈 #75)" 절.
- 2026-12-14: (이전 목표, P2-M5 반영 완료) Phase 2(사업보고서 Q&A), 이슈 #51. P2-M5(평가와 하드닝, 이슈 #72, 브랜치 `feature/72-p2m5-qa-eval`) 구현·검증·리뷰 완료, 반영 완료(develop 스쿼시 `674da52`, PR #73, `Refs #72`. 릴리스 PR #74로 main 병합 커밋 `c77ef7c`, `Closes #72`, `Closes #51`). 이슈 #72·#51은 닫혔다. Phase 2(P2-M0~M5) 완료. P2-25 평가 통과: 골든 질문 14개(원문 비열람, 라벨 sha256 고정)에서 하이브리드 `hit@prompt` 14/14(필요 12), 로컬 `qwen3:8b` 답변 14/14(필요 10, 1회차 7/14는 검증기 결함과 부하 혼입, [ADR-080](DECISIONS.md)). 키워드 레그 지연: 풀링 p95 265.4 → 34.5 ms(정확 부분 문자열 IDF + 대소문자 접기, [ADR-076](DECISIONS.md), 마이그레이션 없음), 벡터 레그 5.6 ms. 하이브리드 유지([ADR-077](DECISIONS.md)). 하드닝: 호모글리프 구분자([ADR-078](DECISIONS.md)), DB 오류 로그 위생([ADR-079](DECISIONS.md)), 스윕 순서 R2-1([ADR-081](DECISIONS.md)). 검증: 단위 1859, 통합 2502, E2E 818, `lint`/`format:check`/`typecheck`/`build`/`build:worker` 통과, 리뷰 2라운드 모두 code `No blocking findings`, security `No security blockers`, db `No DB blockers`(QA 해당 없음, 수정 사이클 1회). 상세: [평가 결과](research/2026-12-14-p2-m5-qa-eval.md), [기능 기록](features/2026-12-10-phase2-report-qa.md)의 "P2-M5" 절과 종료 점검표.
- 2026-12-12: (이전 목표, P2-M4 반영 완료) Phase 2(사업보고서 Q&A), 이슈 #51. P2-M4(Q&A 화면, 이슈 #69, 브랜치 `feature/69-p2m4-qa-ui`) 구현·검증·리뷰 완료, GitHub flow로 반영.** UI만 구현했다(마이그레이션·API 라우트·스키마·새 의존성 없음). 페이지 `/qa`(이력, 관리자 질문 폼, 2단계 삭제)와 `/qa/{questionId}`(답변 보기, 관리자 전용 진단), 대기 중 `router.refresh()` 5초 폴링과 `aria-live="polite"`, 내비게이션 '사업보고서 Q&A', `/status`의 "오늘 요약 LLM 호출" 라벨 변경과 "오늘 Q&A 호출" 카드([ADR-072](DECISIONS.md) ~ [ADR-075](DECISIONS.md)). 수정 사이클 1회(삭제 대화상자 공급자를 이력 섹션 전체로 이동). 검증: 단위 1642, 통합 2469(회귀만), E2E 898 통과, 브라우저 QA `PASS`, code `No blocking findings`, security `No security blockers`(DB 리뷰는 데이터 계층 변경이 없어 해당 없음). 상세는 [기능 기록](features/2026-12-10-phase2-report-qa.md)의 "P2-M4" 절. **다음은 P2-M5(평가와 하드닝: 키워드 레그 지연과 골든 질문 하이브리드 재평가, [ADR-067](DECISIONS.md))**.
- 2026-12-12: (이전 목표, P2-M3 반영 완료, 커밋 `3e74c99`, PR #67) — Phase 2(사업보고서 Q&A), 이슈 #51. P2-M3(Q&A 백엔드, 이슈 #66, 브랜치 `feature/66-p2m3-qa-backend`) 구현 완료, 수정 사이클 3(D7 합성 수 정확 값 규칙)까지 테스트 통과, 1~4라운드 리뷰 통과(4라운드: code `No blocking findings`, security `No security blockers`), GitHub flow로 develop·main 반영.** 마이그레이션 `0009_p2_qa`(`qa_question`, `qa_answer`, 대기 질문 1건 부분 유니크 인덱스), 관리자 전용 `POST /api/admin/qa/questions`(202, 큐 등록만)와 `DELETE /api/admin/qa/questions/{questionId}`, 워커 `qa.answer`(`llm` 레인 우선순위 20, `maxAttempts 1`, 질문 임베딩 1회, 보고서 범위 벡터 + 트라이그램 RRF(K=12, 12,000자), 제공자 호출 최대 1회), 별도 `QA_DAILY_CAP`(기본 50), 스윕 `lease_expired`, D7 숫자 경고(한국어 조·억·만 합성 수와 연도 규칙), `/status`의 `qaCallsToday`·`qaDailyCap`(`llmCallsToday`는 이제 요약만 센다), 뷰어 `qa_answer` 인용 해석([ADR-064](DECISIONS.md) ~ [ADR-071](DECISIONS.md)). 실제 확인(로컬 qwen3:8b + bge-m3, OpenDART 2회): 삼성전자 보고서 청크 1,187개 143초에 `ready`, Q1 `ready`(문장 4, 검증된 인용 4, 78초), Q2 `no_evidence`(51초). 키워드 레그 지연(0.72–0.89초)은 목표 200 ms 미충족으로 P2-M5로 이월. 개발 DB `dart_api`의 `0009` 적용은 병합 후 메인 세션이 한다(`pg_dump` 백업 먼저, 웹/워커 중지 → `pnpm db:migrate` → 시작, README "Upgrading to migration `0009_p2_qa`"). 상세는 [기능 기록](features/2026-12-10-phase2-report-qa.md)의 "P2-M3" 절. 다음은 P2-M4(Q&A 화면)였고 아래에서 완료되었다.
- **2026-12-10: 현재 목표 — Phase 2(사업보고서 Q&A), 이슈 #51. P2-M2(청크와 임베딩, 이슈 #60, 브랜치 `feature/60-p2m2-chunk-embed`) 구현·검증·리뷰 완료, 반영(커밋 `c96ced9`, PR #61).** 마이그레이션 `0008_p2_chunks`(`report_chunk` + `vector(1024)`, `report` 색인 메타데이터), 청커(청크 ≤ 2,000자, 제목 병합), bge-m3 임베딩 클라이언트, `report.index` 작업(`llm` 레인, 64청크 단위 양보, 우선순위 0)과 스윕, D10 우선순위(`summary.generate` 10, [ADR-061](DECISIONS.md)이 [ADR-057](DECISIONS.md)을 대체), 관리자 재색인 `POST /api/admin/reports/{reportId}/reindex`와 `/status` 색인 실패 목록·진행률([ADR-058](DECISIONS.md) ~ [ADR-063](DECISIONS.md)). 실제 bge-m3 색인 확인: 삼성전자 `2025.12` 청크 1,153개 `ready`, 143초. 실측으로 입력 1개당 실제 한도가 2,048 토큰임을 발견해 2,000자 분할로 수정(수정 사이클 1). 브라우저 QA `PASS`, 리뷰 모두 통과(수정 사이클 2회). **개발 DB `dart_api`의 `0008` 적용은 병합 후 메인 세션이 한다**(백업 `dart_api-pre0008.dump` 생성됨, 웹/워커 중지 → `ollama pull bge-m3` → `pnpm db:migrate` → 시작, README "Upgrading to migration `0008_p2_chunks`"). 상세는 [기능 기록](features/2026-12-10-phase2-report-qa.md)의 "P2-M2" 절. 대체됨 (2026-12-12, P2-M3 완료): ~~다음은 P2-M3(Q&A 백엔드)~~: 질문 라우트(큐 등록만), `qa.answer`(우선순위 20), 검색은 보고서 범위 정확 벡터 + `pg_trgm` RRF이며 `is_current`이고 `ready`인 보고서의 청크만 조회하고 질문은 `OLLAMA_EMBED_MODEL`로 임베딩한다.
- 2026-12-10: P2-M1(보고서 탐색과 수집, 이슈 #57) 구현·검증·리뷰 완료, 반영(커밋 `a7ba423`, PR #58). 마이그레이션 `0007_p2_reports`, `report.discover` 작업과 스케줄러 스윕, 보고서 모드 `document.fetch`, `/status`의 "사업보고서 색인"([ADR-055](DECISIONS.md) ~ [ADR-056](DECISIONS.md)). 개발 DB `dart_api`에는 `0007`을 아직 적용하지 않았다(병합 후 메인 세션이 `0007`, `0008`을 순서대로 적용). 상세는 [기능 기록](features/2026-12-10-phase2-report-qa.md)의 "P2-M1" 절.
- 2026-12-10: P2-M0 스파이크 완료(이슈 #52, 브랜치 `feature/52-p2-m0-spike`, 반영: 커밋 `2cc35de`, PR #55). 사용자 결정 D1–D11 확정([ADR-053](DECISIONS.md)), 스파이크 결론 반영([ADR-054](DECISIONS.md)): 탐색 쿼리는 `pblntf_ty` 없이 `pblntf_detail_ty=A001`, 보고서 약 100만 자, 배치 16, ANN 인덱스 없음(B-tree + 정확 정렬), 벡터 + `pg_trgm` RRF 하이브리드. 다음은 P2-M1(보고서 탐색과 수집) 계획. 상세는 [기능 기록](features/2026-12-10-phase2-report-qa.md), [스파이크 결과](research/2026-12-10-p2-m0-spike.md).
- **2026-12-10: M6 이월 정리 배치 구현·검증·리뷰 완료, 이슈 #50.** 스키마·API·마크업 변경 없음, 마이그레이션 없음, 새 의존성 없음(롤백은 코드 되돌리기뿐). 간헐 a11y E2E 안정화, E2E 센티널을 실제 키 형식과 겹치지 않게 교체, `loadSource` 좁은 창 쿼리, `getAlerts`의 상수 `has_alert`, `/settings` 전용 조회 함수 `getMasterMarketStatus`, 교착 스모크 테스트. 같은 날 개발 DB `dart_api`에 `0006`을 적용했다(마이그레이션 행 7개, 새 인덱스 2개 존재). 상세는 [기능 기록](features/2026-12-01-phase1-disclosure-monitoring.md)의 "M6 이월 정리" 절. 다음은 Phase 2(이슈 #51).
- **2026-12-10: M6(상태 페이지 공개 범위, `poll_stale` 배너, 관리 작업, 뷰어 응답 상한, 하드닝, 인덱스 마이그레이션 `0006`, 전 화면 접근성/보안 감사, README) 구현·검증·리뷰 완료, 이슈 #47. Phase 1(M0–M6) 완료**([ADR-047](DECISIONS.md) ~ [ADR-052](DECISIONS.md)). 방문자 `/status`는 집계와 건강 배지만 보고 항목별 진단(`dartMessage`, 회사별 오류, Slack 이슈)은 관리자 전용(쿼리 계층 제거), 관리자 전용 "관리 작업"(`POST /api/admin/poll/run-now`, `POST /api/admin/system/clear-halt`, 라우트 파일 19개), 문서·요약 건수와 저장된 ZIP 총량, `poll_stale` 배너와 배너 공개 범위, 뷰어는 인용 문단 주변 창(1500문단/250,000자). 하드닝: 추출기 스트리밍 문단 상한(`EXTRACTOR_VERSION` 유지), 스윕 원자성, `persistExtraction` 잠금, `getAlerts` 스냅샷, `loadSource` 접두 읽기, `createHandlers` 즉시 실패. **마이그레이션 `0006_m6_indexes`(인덱스만, 새 의존성 없음)**: 업그레이드는 웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작(개발 DB `dart_api`에는 아직 적용하지 않았다). 전달은 GitHub flow이며 PR 번호는 GitHub에서 확인한다. 상세는 [기능 기록](features/2026-12-01-phase1-disclosure-monitoring.md)의 "M6" 절.
- **2026-12-10: M5(문서 수집/추출, LLM 요약, 인용 원문 뷰어) 구현·검증·리뷰 완료, GitHub PR #41(develop squash `b694f6d`), #42(main 병합 `993444e`), 이슈 #43**([ADR-042](DECISIONS.md) ~ [ADR-046](DECISIONS.md)). 알림이 생기면 문서를 수집·추출하고 로컬/클라우드 LLM이 인용이 검증된 요약을 한 번에 하나씩 만든다. 상세 페이지의 요약 섹션, 알림함의 요약 상태 문구, 공개 원문 뷰어(`/filings/{rceptNo}/source`, 스크롤+`<mark>`+포커스). **마이그레이션 없음, 새 의존성 없음**. 기본값 변경: `LLM_TIMEOUT_MS` 300000, `ANTHROPIC_SERVER_FALLBACKS` false. 전달은 GitHub flow(`kiyoung92/dart-rag`)로 진행한다: feature → develop 스쿼시, develop → main 병합 커밋. 대체됨 (2026-12-10, 위 M6): ~~다음은 M6.~~ 상세는 [기능 기록](features/2026-12-01-phase1-disclosure-monitoring.md)의 "M5" 절.
- **2026-12-05: M4(알림함, Slack 전송, 공시 상세, 읽음 처리) 구현·검증·리뷰 완료, `2b83b9b`([ADR-040](DECISIONS.md), [ADR-041](DECISIONS.md)).** 알림함 `/`(최신순 50건, 이전 관심 회사 포함, 관리자 전용 읽음 상태/"안 읽음만"/"모두 읽음"/헤더 배지 60초 폴링), `/filings/[rceptNo]`(저장된 모든 공시), 관리자 API 3개, Slack 개별 전송(트랜잭션 아웃박스, 최대 1회 상태 기계, 페이싱, 정리 스윕), 상태 페이지 Slack 섹션. **마이그레이션 없음, 새 의존성 없음**(롤백은 코드 되돌리기뿐). 다음은 M5. 상세는 [기능 기록](features/2026-12-01-phase1-disclosure-monitoring.md)의 "M4" 절.
- **2026-12-03: M4 이전 하드닝 배치 구현·검증·리뷰 완료, `38bdae0`([ADR-034](DECISIONS.md) ~ [ADR-039](DECISIONS.md)).** 마이그레이션 `0005_audit_rate_limit`(`admin_audit_log`, `rate_limit_bucket`), DB 기반 요청 제한(429 `rate_limited`), 재추가 catch-up 백필 창, OpenDART https/응답·ZIP 상한, `pnpm dev` loopback 바인딩, 선택형 pre-commit 훅. 업그레이드는 새 코드 시작 **전에** `pnpm db:migrate`. 상세는 [기능 기록](features/2026-12-01-phase1-disclosure-monitoring.md)의 "하드닝 배치" 절.
- **2026-12-03: 관심 회사 단일 목록 전환 구현·검증 완료(`e80468a`, [ADR-033](DECISIONS.md)).** "우리 회사/경쟁사" 모델 제거, 마이그레이션 `0004_watchlist`. 업그레이드는 반드시 웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작 순서.
- **M0, M1, M2 완료. M3(LLM 설정 UI) 구현·검증 완료(`8cd77c5`).** M4는 위 항목 참고. 스파이크 결과: [스파이크 결과](research/2026-12-02-opendart-spikes.md).
- 활성 기능 기록: [Phase 1 공시 모니터링 및 알림](features/2026-12-01-phase1-disclosure-monitoring.md)
- 마일스톤 번호는 2026-12-02에 재배정되었다([ADR-026](DECISIONS.md)).

마일스톤 목록 (Phase 1):

| 마일스톤 | 내용                                                                                                                                            | 상태                         |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| M0       | 스캐폴드(의존성, compose, env/로거, Drizzle, `jobs` 큐/러너/워커 골격, 스파이크 스크립트, 테스트 인프라)                                         | 완료 (`9d828f0`)             |
| M1       | 전체 Phase 1 DB 스키마(`0002`), OpenDART 클라이언트 코어, 회사 마스터, 워크스페이스, 인증, `contracts.ts`, 설정 UI                              | 완료 (`d39520a`)             |
| M2       | 분류, 폴링, 백필, 영속화(알림 행만), 피드, 전체 상장사 시장(`corp_cls`) 일괄 갱신, 결과 모달(ResultDialog)                                      | 완료·검증됨, bb10205       |
| M3       | LLM 설정 UI(Ollama 텍스트 모델 선택, Claude/OpenAI 선택, API 키 UI 등록·암호화 저장, 워커 연결 테스트)                                          | 완료·검증됨 (`8cd77c5`)      |
| M4       | 알림 자격/알림함, Slack, 공시 상세, 읽음 처리 (구 M3)                                                                                           | 완료·검증됨, `2b83b9b`       |
| M5       | 문서 수집/추출, LLM 요약, 인용 원문 뷰어 (구 M4)                                                                                                | 완료·검증됨 (GitHub PR #41(develop squash `b694f6d`), #42(main 병합 `993444e`), 이슈 #43) |
| M6       | 상태 페이지, 배너, 하드닝, 접근성(axe E2E), 전체 E2E (구 M5)                                                                                    | 완료·검증됨 (2026-12-10, 이슈 #47, 마이그레이션 `0006`) |

Phase 1(M0–M6)은 모두 완료되었다(2026-12-10).

후속 단계 로드맵:

| Phase   | 내용                                                                                                      | 상태 |
| ------- | --------------------------------------------------------------------------------------------------------- | ---- |
| Phase 2 | 사업보고서 Q&A (인용 포함, pgvector 활성화)                                                               | 완료 (P2-M0~M5, 2026-12-14, 이슈 #72·#51 닫힘, 릴리스 PR #74, main `c77ef7c`) |
| Phase 3 | 회사 간 재무 비교: 전체 상장사 주요계정 `fnlttMultiAcnt` 일괄 적재 + 전체 재무제표 필요 시 조회, 2사 클릭 비교 UI ([ADR-028](DECISIONS.md), [ADR-086](DECISIONS.md)) | 진행 중(이슈 #78, [기록](features/2026-12-15-phase3-peer-comparison.md)), P3-M0 완료·병합(이슈 #81), P3-M1 완료·병합(이슈 #84), P3-M2 완료·병합(이슈 #87, PR #88·#89), P3-M3 완료·병합(이슈 #90, PR #91·#92), P3-M4 완료·병합(이슈 #96, PR #97·#98, main `77d3bcb`), 이슈 #78 종료. Phase 3 구현 완료. 이월 정리 이슈 #99 병합 완료(PR #100·#101) |
| Phase 4 | 지분/주주 변동 추적 ([ADR-115](DECISIONS.md))                                                              | 진행 중 (2026-12-16 계획 이슈 #102, [기록](features/2026-12-16-phase4-ownership.md)). 결정 D1–D11 확정. P4-M0 완료·병합(#105), P4-M1 완료·병합(#111), P4-M2 구현·검증 완료, 병합 전(#114, 2026-12-17). 다음은 P4-M3 |

## 최근 완료

- 2026-12-17: 이슈 #117 P4-M3 차트·CSV·링크·골든 평가 구현·검증·리뷰 완료·병합(feature `a5be9ce` → develop `cff6284` PR #118 → main `29b5b7e` PR #119, [ADR-125](DECISIONS.md) ~ [ADR-128](DECISIONS.md)). **Phase 4 완료.** 테스트: 단위 3452, 통합 3422, E2E 데스크톱 619·모바일 619·무키 6(통합 1차 실행의 `getStatus` 테스트 1개가 부하 시 한 번 실패, 재실행 2회 통과). QA `PASS`(낮음 5건, 4건 수용·1건 기존 동작 이월), 코드 리뷰 `No blocking findings`(낮음 2건 수정), 보안 `No security blockers`, DB `No DB blockers`(낮음 2건 수정). 골든 평가 28/28 PASS, stride FAIL → 결정 8·9. 2회차 델타 재검토: code `No blocking findings`, DB `No DB blockers`, 푸시 전 보안 `No security blockers`. 대체됨 (2026-12-17): ~~2회차 델타 재검토는 병합 후 기록~~ 기록 완료.
- 2026-12-17: 이슈 #120 로컬 Docker 배포와 Phase 4 이월 정리 구현·검증·리뷰 완료, 커밋·병합 전(커밋·PR은 병합 후 기록, [ADR-129](DECISIONS.md), [ADR-130](DECISIONS.md), [기능 기록](features/2026-12-17-local-docker-deploy.md)). 리뷰 1회차 지적(코드 중간 2·낮음 2, 보안 낮음 2, DB 낮음 4)은 모두 고쳤거나 수용했고 2회차 델타는 code `No blocking findings`(낮음 1 수정), security `No security blockers`, DB `No DB blockers`(낮음 1 수정)였다. QA `PASS`(낮음 3: 차트 최상단 라벨이 첫 점과 닿을 수 있음, `localhost` 로그인 403 문서화, 워커 첫 작업 완료는 OpenDART 불통으로 미관찰).
- 2026-12-17: 이슈 #114 P4-M2 지분 읽기 모델과 화면 구현·검증·리뷰 완료·병합(feature `e94cd71` → develop `100d3a9` PR #115 → main `a3c13f2` PR #116, [ADR-124](DECISIONS.md)). 테스트: 단위 3257, 통합 3354, E2E 전체 1192(수정 1회차 뒤 `ownership`·`a11y`·`responsive`·`xss` 데스크톱·모바일 각 54). 성능 상세 p95 약 20 ms·목록 약 11 ms. QA `PASS`(낮음 3건 중 2건 수정, 1건 기존 Next.js 동작으로 이월), 코드 리뷰 `No blocking findings`(낮음 1 수정, 낮음 1 수용), 보안 `No security blockers`, DB `No DB blockers`. 최종 재검토는 병합 후 기록.
- 2026-12-17: 이슈 #111 P4-M1 지분 적재 구현·검증·리뷰 완료·병합(feature `963984d` → develop `64552c1` PR #112 → main `911db05` PR #113). 테스트: 단위 3126, 통합 3300, E2E 데스크톱 559·모바일과 무키 565 통과. QA `PASS`, 코드·보안·DB 리뷰 1~3회차 모두 통과(`No blocking findings` / `No security blockers` / `No DB blockers`). 개발 DB `0013` 적용.
- 2026-12-16: 이슈 #108 `/compare/statements` 선택기·폼 통합 구현·검증·리뷰 완료·병합(feature `a60003d` → develop `380577f` PR #109 → main `773cbf8` PR #110, [ADR-119](DECISIONS.md)). 이슈 #105 P4-M0 스파이크 병합 완료: feature `75f777f` → develop 스쿼시 `0f594b6`(PR #106) → 릴리스 PR #107로 main `8b51da1`.
- 2026-12-16: P4-M0 스파이크 실행·기록 완료, 병합 대기(이슈 #105). 스크립트 `scripts/spikes/s8-ownership.ts`(`pnpm spike:ownership`), 호출 68/100회, 결정은 [ADR-116](DECISIONS.md)~[ADR-118](DECISIONS.md). 병합 후 커밋 해시를 기록한다.
- 2026-12-16: Phase 3 이월 정리 이슈 #99(브랜치 `feature/99-p3-carryover`) 구현·검증·리뷰 완료, 최종 델타 재검토(security `No security blockers`, code `No blocking findings`, 문서 LOW 1건 반영) 후 병합 완료: feature `035636c` → develop 스쿼시 `43ba343`(PR #100, `Refs #99`) → 릴리스 PR #101로 main `53a2a57`(`Closes #99`). 스키마·마이그레이션·새 의존성·OpenDART 호출 없음. ① 추세 차트 y 눈금: 최댓값·최솟값 라벨을 0 눈금보다 우선하고 0 기준선은 라벨 없이 항상 그린다. ② 회사 검색: 다른 슬롯에서 이미 고른 회사만 일치하면 "회사 A/B에서 이미 고른 회사입니다. 다른 회사를 검색하세요." 안내. ③ `fin_raw_statement.body`의 `list` 밖 필드에서 `\u0000` 제거·외톨이 서로게이트 치환(`sanitizeFullBodyEnvelope`). ④ 전체 재무제표 관심/자동 불러오기 안내는 `stockCode !== null`일 때만. ⑤ 평가 스크립트 `assertSelectOnly`가 `into`·`set_config`·`pg_sleep`·`pg_sleep_for`·`pg_sleep_until`도 거부. ⑥ #96 자리표시 교체. 검증: 단위 2873, 통합 3025, E2E 전체 1054(1회차 `FAIL` 뒤 수정, 비교 스펙 192 재실행), QA `PASS`, code `No blocking findings`(MEDIUM 1·LOW 1 수정), security `No security blockers`(발견 없음), db `No DB blockers`(발견 없음). 재검토 완료. 상세는 [기능 기록](features/2026-12-15-phase3-peer-comparison.md)의 "Phase 3 이월 정리 (#99)"와 [ADR-114](DECISIONS.md).
- 2026-12-16: Phase 3 P3-M4 완료·병합(이슈 #96, feature `9ade1f3` → develop `34c89fb` PR #97 → main `77d3bcb` PR #98). CSV 내보내기, 추세 차트, 골든 평가, 하드닝 H1·H3·H7·H17·H19([ADR-108](DECISIONS.md)~[ADR-113](DECISIONS.md)). 검증: 단위 2838, 통합 3023, E2E 전체 1134(수정 후 영향 스펙 240), QA `PASS`, code `No blocking findings`, security `No security blockers`, db `No DB blockers`. 골든 평가 게이트 통과(46/46, 크로스체크 92/92). 상세는 [기능 기록](features/2026-12-15-phase3-peer-comparison.md).
- 2026-12-16: Phase 3 P3-M3 전체 재무제표 조회 완료·병합(이슈 #90, feature `dc07b9c` → develop `732d045` PR #91 → main `ffb1186` PR #92). 마이그레이션 `0012`(개발 DB 적용 완료), `fin.fetch_full`, `/compare/statements`, 관리자 `POST /api/admin/financials/full-statements`([ADR-103](DECISIONS.md)~[ADR-107](DECISIONS.md)). 검증: 1회차 단위 2356, 통합 2968, E2E 992, QA `PASS`(시나리오 25개), 리뷰 모두 차단 없음(code LOW 4, db MEDIUM 1 + LOW 1). 수정 1회차(모든 행 거부 시 기존 스냅숏 보존, 저장 불가 응답 분류, 관심 회사별 안내, 5개 연도 문서화) 뒤 2회차 단위 2361, 통합 2972, E2E 994, QA `PASS`(12개), code·security·db 모두 `No blocking findings`/`No security blockers`/`No DB blockers`(db LOW 2 이월). 상세는 [기능 기록](features/2026-12-15-phase3-peer-comparison.md).
- 2026-12-16: Phase 3 P3-M2 병합 완료(이슈 #87, feature `dc0b278` → develop 스쿼시 `d2ecb28` PR #88 → 릴리스 PR #89로 main `5cdc556`).
- 2026-12-15: Phase 3 P3-M2 비교 읽기 모델과 UI 완료(이슈 #87, 대체됨 (2026-12-16): ~~병합 대기, 커밋·PR은 병합 후 기록~~ 병합됨, 위 줄 참고). 공개 `/compare`와 공개 검색 라우트, 순수 BigInt 엔진, 스냅샷 읽기, 마이그레이션 없음([ADR-096](DECISIONS.md)~[ADR-102](DECISIONS.md)). 검증: 단위 2195, 통합 2755, E2E 918, QA `PASS`(23개 시나리오). 1회차 테스트는 결함 D1~D3 + README 고정으로 `FAIL`, 수정 1회차 후 `Sufficient automated evidence`. 리뷰: code `No blocking findings`(LOW 4), security `No security blockers`(LOW 1), db `No DB blockers`(LOW 2). 상세는 [기능 기록](features/2026-12-15-phase3-peer-comparison.md).
- 2026-12-15: Phase 3 P3-M1 병합과 적용 완료(이슈 #84, PR #85·#86, main `b62f867`, 개발 DB `0011` 적용, 라이브 적재 2021–2025 완료).
- 2026-12-15: Phase 3 P3-M1 주요계정 일괄 적재 완료(이슈 #84, 병합됨: feature `dee8d10` → develop `5df517e` PR #85 → main `b62f867` PR #86). 마이그레이션 `0011`, `fin.bulk_load`, 분할 재시도, 커서 재개, 주간 갱신, 관리자 갱신 라우트, `/status` 현황([ADR-091](DECISIONS.md)~[ADR-095](DECISIONS.md)). 검증: 단위 2007, 통합 2683, E2E 848, QA `PASS`. 리뷰 2라운드 모두 차단 없음. 상세는 [기능 기록](features/2026-12-15-phase3-peer-comparison.md).
- 2026-12-15: Phase 3 P3-M0 스파이크 완료(이슈 #81, 제품 코드 없음, feature `5d7a670` → develop 스쿼시 `626fade`(PR #82) → 릴리스 PR #83으로 main `bffa2b9`). 스크립트 `scripts/spikes/s7-fin.ts`(`pnpm spike:fin`), 문서 [스파이크 결과](research/2026-12-15-p3-m0-spike.md), 집계 JSON `docs/research/data/p3-m0-spike-summary.json`, ADR-087~090. 검증: 스크립트 `pnpm typecheck`/`lint`/`format:check` 통과(작성 시점), 오프라인 시나리오 12개 통과. 1회차 리뷰: code `Changes required`(HIGH 전전기 필드명, MEDIUM 실패 배치 집계, LOW 문서), security `No security blockers`. 수정 1회차(호출 0회)로 반영했다. 2회차 code `No blocking findings`(문서 표현 4건은 바로 수정), push 직전 security 최종 검사는 PR 본문에 기록.
- 2026-12-15: P2-M5 이월 정리 완료(이슈 #75, feature `1188da3` → develop 스쿼시 `25cf491`(PR #76, `Refs #75`) → 릴리스 PR #77로 main 병합 커밋 `6e0e072`(`Closes #75`), 개발 DB `dart_api`에 `0010` 적용). 마이그레이션 `0010`(미사용 trgm GIN 삭제), D7 월·일 규칙, Q&A 시간 초과 문서화, 지연 테스트 best-of-3-블록([ADR-082](DECISIONS.md) ~ [ADR-085](DECISIONS.md)). 검증: 단위 1902(73개 파일), 통합 2517(99개 파일), `typecheck`/`lint`/`format:check`/`build`/`build:worker` 통과, 리뷰 3라운드(수정 사이클 2회) 끝에 code `No blocking findings`, security `No security blockers`, db `No DB blockers`. 상세는 [기능 기록](features/2026-12-10-phase2-report-qa.md)의 "P2-M5 이월 정리 (이슈 #75)" 절.
- 2026-12-14: Phase 2 P2-M5 평가와 하드닝 완료(이슈 #72, 커밋 `674da52`, PR #73, 릴리스 PR #74, main 병합 커밋 `c77ef7c`). code·security·db 1라운드 후 수정 사이클 1회, 2라운드 모두 발견 사항 없음. 검증: 단위 1859(73개 파일), 통합 2502(98개 파일), E2E 818, `lint`/`format:check`/`typecheck`/`build`/`build:worker` 통과. 평가(로컬, OpenDART 2회): 검색 14/14, 답변 14/14(2회차), 키워드 레그 p95 265.4 → 34.5 ms. 실제 결함 1건(검증기가 프롬프트의 문단 표지 복사본을 거부)을 평가가 발견해 수정했다.
- 2026-12-12: Phase 2 P2-M4 Q&A 화면 완료(이슈 #69, GitHub flow로 반영). code `No blocking findings`(LOW 2건 반영: 목록 live region 완료 문구를 '대기 중인 질문이 없습니다'로 중립화, `docs/API.md` 날짜), security `No security blockers`, 브라우저 QA `PASS`(Q1~Q20, 결함 없음). 검증: 단위 1642(68개 파일), 통합 2469(97개 파일, 회귀만), E2E 898 통과(`qa.spec.ts`는 프로젝트당 55개, 화면 매트릭스 8 → 13개 페이지), `lint`/`format:check`/`typecheck`/`build` 통과. 수정 사이클 1회: 마지막 행 삭제 시 대화상자 공급자가 언마운트되는 결함을 공급자 위치 변경으로 해결([ADR-074](DECISIONS.md)). 상세는 [기능 기록](features/2026-12-10-phase2-report-qa.md)의 "P2-M4" 절.
- 2026-12-12: Phase 2 P2-M3 Q&A 백엔드 완료(이슈 #66, 4라운드 code `No blocking findings`(LOW 1건: 문서 자리표시 → 반영), security `No security blockers`). 검증: 단위 1614(66개 파일), 통합 2469(97개 파일), E2E 694 통과(회귀만, 수정 사이클 2 이후 마지막 실행), `typecheck`/`lint`/`format:check`/`build:worker` 통과(`pnpm build`는 수정 사이클 2 기준). 실제 확인(OpenDART 2회, 로컬 qwen3:8b + bge-m3, 일회용 DB 삭제와 모델 언로드): 삼성전자 `20260310002820` 청크 1,187개 143초 `ready`, Q1 `ready`(78초, 인용 4개 모두 검증, 처음엔 문장 4개가 모두 숫자 경고 → D7 한국어 단위·연도 규칙으로 해소), Q2 `no_evidence`/`model_no_evidence`(51초). 브라우저 QA 불필요(화면 없음). 리뷰: 1~3라운드 code `No blocking findings`, security `No security blockers`, db `No DB blockers`(LOW와 MEDIUM R2-1, R3-1은 수정 사이클 2·3에서 해소). 수정 사이클 3회. 상세는 [기능 기록](features/2026-12-10-phase2-report-qa.md).
- 2026-12-10: Phase 2 P2-M2 청크와 임베딩 완료(이슈 #60, PR #61). 검증: 단위 1411(59개 파일), 통합 2170(90개 파일), E2E 682 통과, `typecheck`/`lint`/`format:check`/`build`/`build:worker` 통과. 실제 bge-m3 색인(OpenDART 2회): 삼성전자 `2025.12` 문단 14,402개 → 청크 1,153개, 19개 단위·18회 양보, 143초, `ready`, 재실행 임베딩 호출 0회. 실측 발견: 입력 1개당 실제 한도 2,048 토큰(청크 3개가 잘렸음) → 2,000자 분할 수정. 브라우저 QA `PASS`(2회, 결함 없음). 리뷰: code `No blocking findings`(1라운드 LOW F1–F5 해소, 2라운드 R2-1 이월), security `No security blockers`, db `No DB blockers`(LOW 1·2·4 해소, 3 수용). 상세는 [기능 기록](features/2026-12-10-phase2-report-qa.md).
- 2026-12-10: Phase 2 P2-M1 보고서 탐색과 수집 완료(이슈 #57, PR #58). 검증: 단위 1278(55개 파일), 통합 1894(82개 파일), E2E 648 통과, `typecheck`/`lint`/`format:check`/`build`/`build:worker` 통과, `db:generate` "No schema changes". 실제 OpenDART 3회(상한 5회): 삼성전자 `2025.12` 사업보고서 등록, 문단 14,402개 수집, 숨은 공시 확인, LG화학 10년 조회에서 `[첨부추가]`·`[첨부정정]` 없음. 브라우저 QA `PASS`(결함 없음). 리뷰: code `No blocking findings`(LOW 4건 중 F1·F3 수정, F2·F4 이월), security `No security blockers`, db `No DB blockers`(LOW 1건 이월). 수정 사이클 1회(예상하지 못한 오류를 `internal_error`로 연속 실패 집계). 상세는 [기능 기록](features/2026-12-10-phase2-report-qa.md).
- 2026-12-10: Phase 2 P2-M0 스파이크 완료(이슈 #52, 제품 코드·스키마 변경 없음). 검증: `pnpm lint`, `pnpm format:check`, `pnpm typecheck` 통과. 리뷰: code `No blocking findings`(LOW F1–F6 수정), security `No security blockers`. OpenDART 호출 8회, 임베딩 GPU 약 4.5분, 일회용 DB·역할 삭제와 모델 언로드 확인. 상세는 [기능 기록](features/2026-12-10-phase2-report-qa.md).
- 2026-12-10: M6 이월 정리 배치 완료(이슈 #50). 검증: 단위 1241(53개 파일), 통합 1669(72개 파일), E2E 632 두 번 모두 통과, `a11y.spec` 반복(데스크톱 ×20 = 80, 모바일 ×10 = 40) 120/120 통과, `typecheck`/`lint`/`format:check`/`build`/`build:worker` 통과, `db:generate` "No schema changes". 리뷰: code `No blocking findings`(LOW 1건은 메인 세션이 수정: `gotoCell`이 `(await refreshDone).finished()`로 갱신 응답 본문까지 기다리고 `a11y.spec` ×3 재실행 24/24 통과), security `No security blockers`(발견 없음), db `No DB blockers`(LOW 1건 수용, 정보성). QA는 사용자에게 보이는 변경이 없어 불필요로 판정. 수정 사이클·debugger 없음. 같은 날 개발 DB 백업(`dart_api`와 `dart_api_test`의 `pg_dump`, git 무시 대상 `spikes-output/`을 `~/Downloads/dart-api-backup-20261210/`에 저장), 프로젝트의 `spikes-output/` 제거, `dart_api`에 `0006` 적용(마이그레이션 행 7개, 인덱스 2개 확인). `EXPLAIN`(임시 DB, alert 10만 행): `getAlerts` 1페이지 약 21.4 → 0.32 ms, `/settings` 데이터 조회 중앙값 17.19 → 1.19 ms, `loadSource`는 넓은 문단 문서에서 디스크 정렬 12 MB → 메모리 정렬 931 kB.
- 2026-12-10: M6 구현·검증·리뷰 완료(이슈 #47, Phase 1 완료). 사용자 결정 Q1–Q8(2026-12-10)과 Q7-B(인덱스 `0006`) 반영. 검증: 단위 1233, 통합 1656, E2E 632 통과(첫 E2E 전체 실행에서 `a11y.spec` 공시 상세/관리자 1건 간헐 실패, 단독 재실행과 두 번째 전체 실행 통과), `typecheck`/`lint`/`format:check`/`build`/`build:worker` 통과, `db:generate` "No schema changes"(`0006` 외). 수정 사이클 1회(`/settings` 토글 axe `label-content-name-mismatch`, README 라우트 표, `0006` 롤백 블록). 브라우저 QA `PASS`, code `No blocking findings`, security `No security blockers`(발견 없음), db `No DB blockers`(모두 LOW 이월). ADR-047 ~ ADR-052 추가. `EXPLAIN`(jobs 100만 행/alert 10만 행): `getAlerts` 약 250 → 약 22 ms, 백필 재개 조회 약 75 → 0.03 ms 미만.
- 2026-12-10: M5 구현·검증·리뷰 완료(GitHub PR #41(develop squash `b694f6d`), #42(main 병합 `993444e`), 이슈 #43). 사용자 결정 P1–P9(2026-12-09) 반영. 검증: 단위 1160, 통합 1507, E2E 446 통과, `typecheck`/`lint`/`format:check`/`build`/`build:worker` 통과, `db:generate` 변경 없음. 수정 사이클 1회(뷰어 axe `heading-order` → `sr-only` `<h2>`). 브라우저 QA `PASS`(실제 워커 + 로컬 Ollama 실행 포함), code `No blocking findings`, security `No security blockers`, db `No DB blockers`. ADR-042 ~ ADR-046 추가, S5 스파이크(LS13) 실행([결과](research/2026-12-09-s5-llm-spike.md)). AC22 문구 정정.
- 2026-12-05: M4 구현·검증·리뷰 완료(`2b83b9b`). 사용자 결정 D1–D8(2026-12-04) 반영. 검증: 단위 989, 통합 1336, E2E 380 통과, `typecheck`/`lint`/`format:check`/`build`/`build:worker` 통과, `db:generate` 변경 없음. 브라우저 QA `PASS`(1회전 LOW 결함 D1 수정 후 재QA), code `No blocking findings`, security `No security blockers`, db `No DB blockers`. ADR-040, ADR-041 추가. AC26 수정(읽음 상태와 배지는 관리자 전용, 개수는 전체), AC33 해석(총 POST ≤ `1 + SLACK_MAX_RETRIES`, `failed` 종결).
- 2026-12-03: 하드닝 배치 구현·검증·리뷰 완료(`38bdae0`). 감사 로그 `admin_audit_log`, DB 기반 요청 제한(관리자 변경 60/분, 연결 테스트 10/시간 제공자별, 429 `rate_limited`, fail closed), 재추가 catch-up 백필, `OPENDART_BASE_URL` https/loopback과 응답·ZIP 상한, `pnpm dev` loopback 바인딩, 선택형 pre-commit 훅, 0004/0005 수동 롤백 SQL 테스트 검증, `APP_ENCRYPTION_KEY` 없는 서버 E2E(포트 3101). 이전 이월 항목 다수 해소(아래 "하드닝 배치에서 이월").
- 2026-12-01: Phase 1 요구사항 및 기술 계획 사용자 승인(ADR-010 포함 모두 승인 확인). 문서 세트 초기 작성.
- 2026-12-02: M0 완료 및 검증. 리뷰 결과(수정 1회전 후): code-reviewer `No blocking findings`, security-reviewer `No security blockers`, db-reviewer `No DB blockers`. 커밋 해시: `9d828f0`.
- 2026-12-02: 스파이크 S1–S3 실행 및 기록(G1, G2, G4, G5, G14 해결). ADR-013 ~ ADR-018 추가, AC1/AC24 문구 갱신.
- 2026-12-02: M1 완료 및 검증(`d39520a`). 20개 테이블 스키마, OpenDART 코어, 마스터 동기화/검색, 워크스페이스, 관리자 인증, 설정/로그인 UI. ADR-019 ~ ADR-024 추가.
- 2026-12-02: M2 구현 및 검증 완료(bb10205). 분류기(`CLASSIFIER_VERSION 1`), 폴링/백필/영속화/스케줄러, `/feed` 페이지, 시장 구분 일괄 갱신 배치, ResultDialog. 마이그레이션 없음(0000–0002 유지). ADR-025 ~ ADR-031 추가. 수동 확인 G10, G11 해결(아래 및 [스파이크 결과](research/2026-12-02-opendart-spikes.md)).

- 2026-12-02: M3 구현 및 검증 완료(`8cd77c5`). LLM 설정 UI(제공자 선택, Ollama 텍스트 모델 목록 갱신, Claude/OpenAI API 키 암호화 저장, 워커 연결 테스트), 마이그레이션 `0003_llm_settings`, 신규 env `APP_ENCRYPTION_KEY`. ADR-027 구현 완료 처리, ADR-032 추가. 상세는 [M3 기능 기록](features/2026-12-01-phase1-disclosure-monitoring.md).

- 2026-12-03: 공개 저장소 준비. 예시 테스트 값 정리, README "Bring your own keys", 커밋 이력 재작성(noreply 작성자 이메일, `Claude-Session` 트레일러 제거, 모든 커밋의 가짜 키 교체). 이에 따라 문서의 커밋 해시를 갱신했다.
- 2026-12-03: 관심 회사 전환 구현 및 검증 완료(`e80468a`). 단일 동등 목록(활성 최대 11곳, 추가 시에만 검사), 회사별 대량보유 알림 설정(`workspace_member.large_holding_alert`, 기본 꺼짐, 마이그레이션이 `our`→켜짐 / `peer`→꺼짐), 새 라우트 `POST /api/admin/workspace/companies`, `DELETE`/`PATCH /companies/{corpCode}`, 이전 라우트 삭제, 검색 `isWatched`, 피드 `isFormer`와 역할 필터 삭제, 데모 시드 6개 동등. 상세는 [기능 기록](features/2026-12-01-phase1-disclosure-monitoring.md)의 "관심 회사 전환" 절.

## 다음 할 일

00000000. **다음 작업(2026-12-17, #120 이후)**: 이슈 #120 PR을 GitHub flow로 병합한다(push 전 security-reviewer와 비밀 검사 필수, 푸시 전 diff 기준). 병합 뒤 D3 운영 작업을 진행한다: ① 개발 DB `pg_dump` 백업(`$HOME`) ② 기본 compose 프로젝트에서 `docker compose up -d --build`(개발 서버·워커는 먼저 종료) 후 `/api/health`, 로그인, `/status`, 워커 로그 확인 ③ 관심 회사 3~5곳 추가(첫날 OpenDART 호출 상한 300회, `/status`로 관찰) ④ 스윕 `EXPLAIN (ANALYZE, BUFFERS)`(`listOwnershipSweepCorps`, `readOwnershipTriggers`)와 `hyslr|L−1`·`hyslr|L−3` 원장 행 확인 ⑤ `pnpm eval:own --phase=drop`으로 `dart_api_eval` 삭제. 결과는 기능 기록과 이 문서에 남긴다. Phase 4 이후 제품 작업의 순서와 범위는 사용자 결정이 필요하다("미해결 질문").
(이전 항목, 대체됨 2026-12-17: #117은 병합 완료, 이월·배포는 #120으로 구현 완료) 0000000. **다음 작업(2026-12-17, #117 이후)**: 이슈 #117 PR을 GitHub flow로 병합한다(push 전 security-reviewer와 비밀 검사 필수, 결정 8·9와 리뷰 수정 델타의 2회차 최종 재검토 통과 필요). 병합 뒤 개발 DB에서 첫 정기 스윕을 관찰해 `hyslr|L−1`·`hyslr|L−3` 일회성 추가 호출(회사당 2회)을 원장으로 확인하고, 필요하면 평가 DB `dart_api_eval`을 `pnpm eval:own --phase=drop`으로 지운다. Phase 4 이후 작업의 순서와 범위는 사용자 결정이 필요하다("미해결 질문").
(이전 항목, 대체됨 2026-12-17: #114는 병합 완료, P4-M3는 #117로 구현 완료) 00000. **다음 작업(2026-12-17, #114 이후)**: 이슈 #114 PR을 GitHub flow로 병합한다(push 전 security-reviewer와 비밀 검사 필수, 수정 1회차와 메인 세션 리뷰 수정 델타의 최종 재검토 통과). 그다음 P4-M3(차트 P4-17, CSV P4-27, 공시·알림 링크 P4-28, 알림 회귀 P4-20, 실제 보고서 대조 P4-24, `hyslr` 연도 간격 검증, 하드닝, README·문서). 선택: 깨진 퍼센트 인코딩 경로의 500(Next.js 기존 동작, `/filings`·`/qa`·`/ownership` 공통) 전역 처리.
(이전 항목, 대체됨 2026-12-17: #111은 병합 완료, P4-M2는 #114로 구현 완료) 00000. **다음 작업(2026-12-17, #111 이후)**: 이슈 #111 PR을 GitHub flow로 병합한다(push 전 security-reviewer와 비밀 검사 필수, 최종 테스트와 수정 2회차 변경분 최종 재검토 통과 필요). 그다음 P4-M2(읽기 모델과 화면 `/ownership`, `/ownership/{corpCode}`; P4-9 방문자 페이로드 확인과 P4-25 "이전 관심 회사" 라벨 포함). P4-M3에서 `hyslr` 연도 간격 검증과 골든 평가. 개발 DB에 관심 회사 데이터가 생기면 스윕 `EXPLAIN` 재확인.
(이전 항목, 대체됨 2026-12-17: P4-M1은 #111로 구현 완료) 00000. **다음 작업(2026-12-16, #108 이후)**: 이슈 #108 PR을 GitHub flow로 병합한다(push 전 security-reviewer와 비밀 검사 필수, 최종 델타 재검토·QA 재확인 통과). 그다음 P4-M1 계획·구현(마이그레이션은 사용자 승인과 `pg_dump` 백업 필요, 계획에 D3 조정·호출 공식 14회 반영).
0000. (이전 항목, 2026-12-16, P4-M0 이후; 대체됨: #105 병합 완료, D11-a는 #108로 구현 완료) **다음 작업(2026-12-16, P4-M0 이후)**: 이슈 #105 PR을 GitHub flow로 병합한다(push 전 security-reviewer와 비밀 검사 필수). 그다음 ① `/compare/statements` 회사 선택기·폼 중복 제거 소형 이슈(D11-a) ② P4-M1 계획·구현(마이그레이션은 사용자 승인과 `pg_dump` 백업 필요, 계획에 D3 조정·호출 공식 14회 반영). 개발 DB에 `filing`·관심 회사 데이터가 생기면 캐시로 조인·규모를 0회 호출로 재측정한다.
(2026-12-14 갱신, P2-M5 완료 이후)

00000. **다음 작업(2026-12-16, Phase 4 계획 반영)**: 이슈 #102 계획 문서(브랜치 `feature/102-phase4-plan`)를 GitHub flow로 병합한다(push 전 security-reviewer와 비밀 검사 필수). 그다음 ① P4-M0 스파이크(제품 코드 없음, OpenDART 호출 100회 이내, 새 이슈) ② `/compare/statements` 회사 선택기·폼 중복 제거 소형 이슈(Phase 4 UI 전, D11-a) ③ P4-M1 적재(마이그레이션은 사용자 승인과 `pg_dump` 백업 후 적용, 공용 워커 루프 스모크 테스트 포함) 순서다. `rcept_no` 스키마 변경(H6)은 보류한다. 상세: [기능 기록](features/2026-12-16-phase4-ownership.md).
0000. (이전 항목, 2026-12-16) **다음 작업(2026-12-16 재갱신)**: 이월 정리(이슈 #99)는 최종 델타 재검토와 push 전 보안 검사 뒤 GitHub flow로 병합한다(feature → develop 스쿼시 `Refs #99`, 릴리스 PR `Closes #99`). 그다음은 Phase 4(지분/주주 변동 추적) 계획이며 product-analyst로 요구사항부터 정리한다. Phase 4로 넘긴 이월: `/compare/statements` 회사 선택기와 폼 중복 제거(프런트엔드 리팩터, UX 결정 필요), DB F2 `rcept_no` 혼합(raw PK에 `rcept_no`가 필요한 H6 스키마 변경), `fin.fetch_full` 워커 루프 스모크 테스트(Phase 4가 워커 루프를 재사용할 때). 병합 후 정리: 평가용 DB `dart_api_eval`은 병합 후 삭제했다(캐시는 저장소 밖에 보관). 아래 항목 000의 `dart_api_eval` 정리 문구는 이미 수행됨. 대체됨 (2026-12-16): ~~아래 항목 000의 "병합한다"~~ #96은 병합됨.
000. **(이전 작업, 2026-12-16)**: P3-M4(이슈 #96)는 구현·검증·리뷰를 마쳤고 push 전 보안 검사(security-reviewer + 비밀 검사)와 최종 델타 재검토 뒤 GitHub flow로 병합한다(feature → develop 스쿼시 `Refs #96`, 릴리스 PR `Closes #96`). 마이그레이션이 없어 개발 DB 작업은 없다. 병합 후 정리: 평가용 DB `dart_api_eval`이 로컬에 남아 있으면 `pnpm eval:fin --phase=drop`, 캐시(저장소 밖)는 필요 없으면 삭제한다. 공개 `GET /api/compare/export`가 새로 열리므로 배포 점검표의 프록시/WAF 요청 제한을 확인한다([ADR-100](DECISIONS.md), [ADR-108](DECISIONS.md)). 다음 단계는 Phase 4(지분/주주 변동 추적) 계획이다. 대체됨 (2026-12-16): ~~남은 다음 작업은 P3-M4 계획이다~~.
00. **다음 작업(2026-12-16 재갱신)**: P3-M3(이슈 #90)은 병합과 병합 후 작업(개발 DB `0012` 적용, U12 재측정, `EXPLAIN ANALYZE`와 크기 측정)을 모두 마쳤다. 남은 다음 작업은 P3-M4(내보내기·차트·평가·하드닝) 계획이다. 대체됨 (2026-12-16): ~~아래 "push 전 보안 검사 ... 병합한다" 및 병합 후 ①~④~~: 이미 수행됨. 이전 문구: P3-M3(이슈 #90)은 구현·검증·리뷰를 마쳤고 push 전 보안 검사(security-reviewer + 비밀 검사) 뒤 GitHub flow로 병합한다(feature → develop 스쿼시 `Refs #90`, 릴리스 PR `Closes #90`). 병합 후: ① 개발 DB `dart_api`에 `pg_dump` 백업 뒤 웹/워커 중지 → `pnpm db:migrate`(`0012`) → 시작 ② 사용자가 승인한 실호출 재측정(약 20회, 소형주·금융업 포함 약 10곳 최신 연도, 관리자 버튼 또는 관심 회사 추가)으로 비표준 `account_id` 비중을 `docs/research/`에 기록(20% 초과 시 새 ADR) ③ 개발 DB `EXPLAIN ANALYZE`와 `fin_raw_statement` 크기 측정 ④ 다음은 P3-M4(내보내기·차트·평가·하드닝) 계획. 대체됨 (2026-12-16): 아래 항목 0의 "다음은 P3-M3 계획".
0. **(이전 작업, 2026-12-15 갱신)**: P3-M2(이슈 #87)는 구현·검증·리뷰를 마쳤고 병합을 기다린다(마이그레이션이 없어 개발 DB 작업은 없다. 공개 검색 라우트가 새로 열리므로 배포 점검표의 프록시/WAF 요청 제한을 확인한다). 대체됨 (2026-12-16): ~~다음은 P3-M3(전체 재무제표 조회) 계획이다.~~ P3-M3 구현 완료. P3-M2 병합됨(PR #88·#89). ~~P3-M2 계획~~ 완료. ~~P3-M1 계획·개발 DB `0011` 적용~~ 완료(PR #85·#86). 상세: [기능 기록](features/2026-12-15-phase3-peer-comparison.md).
0-1. 완료 (2026-12-15, 이슈 #75): ~~P2-M5 이월 정리 전달과 `0010` 적용~~ feature `1188da3` → develop 스쿼시 `25cf491`(PR #76, `Refs #75`) → 릴리스 PR #77로 main 병합 커밋 `6e0e072`(`Closes #75`). 개발 DB `dart_api`에 `pg_dump` 백업(`dart_api-pre0010.dump`, 저장소 밖) 후 `0010`을 적용했고 마이그레이션 기록 11행, `report_chunk_body_trgm_idx` 없음, `corp_name_trgm_idx`와 `pg_trgm` 있음을 확인했다.
0a. 완료 (2026-12-14, 이슈 #72): ~~P2-M5(이슈 #72) 전달~~ develop 스쿼시 `674da52`(PR #73, `Refs #72`), 릴리스 PR #74로 main 병합 커밋 `c77ef7c`(`Closes #72`, `Closes #51`). 이슈 #72·#51은 닫혔다.
0b. 대체됨 (2026-12-15, 이슈 #78): ~~Phase 3 계획은 product-analyst부터 시작~~ 분석과 결정 D1–D12 확정 완료. 의역 질문 추가 시 하이브리드 재평가는 아래 "P2-M5에서 이월"에 남아 있다.

(2026-12-10 갱신, 이슈 #50 완료 이후)

1. M6 변경과 이슈 #50 변경을 GitHub flow로 전달한다(feature → develop 스쿼시, 릴리스 시 develop → main 병합 커밋). PR 번호는 GitHub에서 확인한다.
2. 완료 (2026-12-10): ~~개발 DB(`dart_api`)에 `0006` 적용~~ 백업 후 적용했고 마이그레이션 행 7개, 새 인덱스 2개를 확인했다.
3. **P2-M1(이슈 #57) 전달과 `0007` 적용**: feature → develop 스쿼시(`Refs #57`)로 전달한다. 병합 후 메인 세션이 개발 DB(`dart_api`)에 `0007`을 적용한다(웹/워커 중지 → `pg_dump` → `pnpm db:migrate` → 시작, 로컬 `dart` 역할은 superuser라 확장 생성이 된다). 적용 후 워커를 시작하면 활성 회사마다 탐색이 한 번씩 돈다(`REPORT_DISCOVERY_ENABLED=false`로 늦출 수 있음). 아직 적용하지 않았다.
3c. **P2-M2(이슈 #60) 전달과 `0008` 적용**: feature → develop 스쿼시(`Refs #60`)로 전달한다. 병합 후 메인 세션이 개발 DB(`dart_api`)에 `0007`(미적용이면)과 `0008`을 적용한다(백업 `dart_api-pre0008.dump` 있음. 웹/워커 중지 → `ollama pull bge-m3` → `pnpm db:migrate` → 시작). 시작 후 워커가 대기 중인 현재 보고서를 하나씩 색인한다(보고서당 GPU 약 2.3분, `REPORT_INDEX_ENABLED=false`로 늦출 수 있음). 아직 적용하지 않았다.
3e. **P2-M3(이슈 #66) 전달과 `0009` 적용**: 수정 사이클 3의 4라운드 code·security 리뷰가 통과하면 feature → develop 스쿼시(`Refs #66`)로 전달한다(GitHub에 올리기 전 보안 검사 필수). 병합 후 메인 세션이 개발 DB(`dart_api`)에 `0009`를 적용한다(`pg_dump` 백업 먼저, 웹/워커 중지 → `pnpm db:migrate` → 시작). 아직 적용하지 않았다.
3h. **P2-M4(이슈 #69) 전달**: GitHub flow로 반영한다(feature → develop 스쿼시 `Refs #69`, 릴리스 시 develop → main 병합 커밋). 마이그레이션이 없어 개발 DB 작업은 없다. GitHub에 올리기 전 보안 검사(security-reviewer + 비밀 검사)는 필수다.
3f. (대체됨 2026-12-12, P2-M4 완료) **P2-M4(Q&A UI)** 계획 항목: 질문 페이지, 대기 폴링, 답변 보기, 이력, 뷰어 `<mark>`·포커스 E2E, 1280/375 axe는 모두 구현되었다. 기록: [기능 기록](features/2026-12-10-phase2-report-qa.md).
3g. (대체됨 2026-12-14, P2-M5 완료) **P2-M5(평가와 하드닝)**: 키워드 레그 성능과 하이브리드 재평가. 지연이 0.72–0.89초(청크 약 1,200개, 키워드 4개, `word_similarity` CPU)라 PD-26의 200 ms 목표를 못 맞춘다. 선택지는 키워드×청크마다 `LATERAL`로 한 번만 계산, `QA_MAX_KEYWORDS` 축소, 문서 빈도가 높은 키워드 제외, 또는 목표를 벡터 레그 기준으로 다시 쓰기([ADR-067](DECISIONS.md)). 원문을 보지 않고 쓴 골든 질문으로 키워드 단독과 비교한다.
3d. (대체됨 2026-12-12, P2-M3 완료) **P2-M3(Q&A 백엔드)** 계획과 구현: 질문 라우트(큐 등록만, 관리자 전용 D1), `qa.answer`(우선순위 20), 검색(보고서 범위 정확 벡터 + `pg_trgm` RRF, `is_current`와 `ready` 필터, 질문은 `OLLAMA_EMBED_MODEL`로 임베딩), 일일 상한, `llm_call` purpose.
3a. (대체됨 2026-12-10, P2-M2 완료) **P2-M2(청크와 임베딩)**: `solution-planner`가 청커(문단 경계, 목표 1,000자), 임베딩 클라이언트(`/api/embed`, 배치 16, 64–128청크 단위 양보), 청크·임베딩 테이블(`report_id` 참조), 색인 작업과 `markReportSourceReady` 트랜잭션에서의 enqueue, D10 `llm` 레인 우선순위 기반, 색인기 불변식(`is_current AND index_status='queued'`), 재색인·재시도(P2-19)를 계획한다.
3b. (이전 항목, 대체됨 2026-12-10, P2-M1 완료) **Phase 2(사업보고서 Q&A, pgvector 활성화)**: 이슈 #51. P2-M0 스파이크(이슈 #52)는 완료되었다(2026-12-10). 다음은 **P2-M1(보고서 탐색과 수집) 계획**: `solution-planner`가 마이그레이션(`vector` 확장 + 색인/보고서 테이블), `report.discover` 작업, 요약을 만들지 않는 수집 모드, 보고서 전용 문단 한도를 계획한다. 스파이크 변경은 GitHub flow로 전달한다(feature → develop 스쿼시, `Refs #N`).
4. 사용자 수동 확인: G3, 상업적 사용 FAQ(G10 잔여), `ANTHROPIC_SERVER_FALLBACKS`를 켜기 전에 Anthropic/OpenAI 실호출로 요청 형태를 한 번 확인.
5. 완료 (2026-12-10, 이슈 #50): ~~선택(이월 LOW 정리)~~ 해소된 항목과 남은 항목은 아래 "M6에서 이월" 참고.

대체됨 (2026-12-10, 이슈 #50): 위 목록의 이전 판은 "1. M6 전달, 2. `0006` 적용 절차, 3. Phase 2 계획 수립(product-analyst부터), 4. 사용자 수동 확인, 5. 이월 LOW 정리"였다.

대체됨 (2026-12-10, M6 완료): 아래 이전 목록의 항목 1(M5 전달)과 2(M6 계획)는 끝났다.

(2026-12-10 갱신. 아래 번호 0–3은 M5 이전 항목이며 대체됨 (2026-12-10): 항목 1의 M4 커밋과 M5 계획, 항목 2의 S5 실행, 항목 3의 M5 구현 지침은 모두 끝났다.)

1. M5 변경을 GitHub flow로 전달한다: feature 브랜치 → develop 스쿼시 병합 → (릴리스 시) develop → main 병합 커밋. 병합 후 PR 번호를 기능 기록과 이 문서에 기록한다.
2. M6: 상태 페이지(문서/요약 통계 포함, AC16), 배너, 전체 axe E2E(M5는 상세와 뷰어만 axe 검사), 하드닝, 375px/키보드 감사, README 마무리, run-now/clear-halt 라우트. M6 후보로 아래 "M5에서 이월"의 LOW 항목(추출기 문단 수 상한 조기 적용, 공개 뷰어 응답 크기/요청 제한, 스윕 원자성, 상태 스윕 인덱스, `zip_bytes` 보관 정책, `jobs (dedupe_key, id)` 인덱스 재평가)을 검토한다.
3. 사용자 수동 확인: G3, 상업적 사용 FAQ(G10 잔여). Anthropic/OpenAI 실제 호출로 요청 형태를 한 번 확인한 뒤 `ANTHROPIC_SERVER_FALLBACKS`를 켤지 결정한다.

M5 이전 항목(대체됨, 단 항목 0의 업그레이드 절차 자체는 여전히 유효하다):

0. 개발 DB(`dart_api`)는 `pg_dump`($HOME 경로) 후 `pnpm db:migrate`로 `0005`를 적용한 다음 새 코드를 시작한다. M4 자체는 마이그레이션이 없다.
1. M4 커밋(메인 세션, 해시 기록 후 문서의 "`2b83b9b`" 갱신). 이후 M5 계획 수립: 문서 수집/추출, LLM 요약, 인용 원문 뷰어. 요약은 `composeAlertHooks`로 아웃박스 훅에 추가한다.
2. S5(G16) 실행: 로컬 Ollama에 `qwen3:8b`, `llama3.1:8b`, `exaone3.5:7.8b`, `qwen2.5:7b`(+ 임베딩 `bge-m3`)가 있어 이제 실행 가능. 사용자 수동 확인: G3, 상업적 사용 FAQ(G10 잔여).
3. M5 구현 시 요약 파이프라인은 ADR-020 규약을 따르고, LLM 설정은 M3의 `resolveProviderConfig`(DB > env 우선순위)를 재사용한다.

## 이월 항목

### 이슈 #120에서 정리·이월 (2026-12-17, 병합 전)

- 해결됨 (이슈 #120): ~~#117 QA L5 "이전 관심 회사" 배지(한 번도 관심 회사가 아닌 회사)~~ 구성원 이력이 있고 현재 관심 회사가 아닐 때만([ADR-130](DECISIONS.md)). ~~#117 QA L3·L4 차트 375px 글자·1280px 폭~~ 375px 약 11.9px, 1280px 폭 672px(y축 0% 기준은 수용 유지). ~~#117 병합 기록~~ 해시를 채웠다.
- 열림(병합 후 운영 작업, D3): 평가 DB `dart_api_eval` 삭제(`pnpm eval:own --phase=drop`), 스윕 `EXPLAIN`, `hyslr` L−1/L−3 원장 행 확인.
- 열림(낮음, 선택): 차트 최상단 y 라벨이 최대값에 가까운 첫 점과 닿을 수 있음(QA 낮음, bbox 1.6~2.4px 겹침).
- 수용: pgvector `db` 이미지는 다이제스트로 고정하지 않았다(개발 컨테이너 재생성 회피, compose 주석에 기록).
- 범위 밖: `qa.ts:284`의 `isFormer`는 예전 규칙을 그대로 쓴다(Q&A는 관심 회사 보고서만 다룸). 맞추려면 구성원 이력 `EXISTS` 열이 필요하다.
- 테스트 한계: 연결 제한 시간 테스트는 15초 미만 실패만 단언, `lock_timeout` 30초 만료·하트비트 stale unhealthy·Linux `host.docker.internal`·gitleaks 이미지 검사(미설치)·README 복원 절차는 자동 테스트 없음. 통합 첫 전체 실행의 마이그레이션 CLI 테스트 2개 실패는 재실행에서 통과했고 원인은 미확정이다.

### P4-M2에서 이월 (수용/관찰, 2026-12-17, 이슈 #114)

- 대체됨 (2026-12-17, 이슈 #120, [ADR-129](DECISIONS.md)): ~~깨진 퍼센트 인코딩 경로(`/ownership/%E0%A4%A`, `%ZZ`)는 Next.js가 페이지 실행 전에 HTTP 500을 낸다. 기존 `/filings/…`·`/qa/…`와 같은 기존 동작이며 데이터 노출은 없다(QA 낮음 L1, 보안 리뷰 확인). 전역 처리는 선택.~~ 프록시가 400을 돌려주도록 고쳤다(이슈 #120, 병합 전).
- 목록의 그룹 지분율 사유 표시(합계 행 없음)는 단위 테스트로만 덮인다(코드 리뷰 낮음 2 수용).
- DB 리뷰 관찰(차단 아님): 목록 쿼리 2·4·6은 작은 `own_*` 표에서 자연 계획이 순차 스캔이고(성능 테스트는 `enable_seqscan=off`의 PK 사용만 단언), 상세의 `LEFT JOIN filing`은 전 `filing`을 읽는 병합·해시 조인이다(104k행에서 p95 약 20 ms). `own_holder`가 10^5~10^6 행이거나 `filing`이 매우 커지면 `rcept_no = ANY(...)` 선필터나 중첩 루프를 검토한다.
- 새 L2·L3 회귀 테스트가 수정 전 코드에서 실패하는지는 확인하지 않았다(변이 검사 없음).
- 해결됨 (2026-12-17, 이슈 #114): ~~P4-9의 방문자 페이로드 확인과 P4-25 라벨은 P4-M2로 이월~~ 둘 다 P4-M2에서 닫았다.

### P4-M1에서 이월 (수용/관찰, 2026-12-17, 이슈 #111)

- 대체됨 (2026-12-17, 이슈 #114): ~~P4-9의 방문자 HTML·RSC 관리자 컨트롤 부재 확인과 P4-25 "이전 관심 회사" 라벨은 화면이 없어 P4-M2로 이월(데이터 보존과 처리 제외는 충족).~~ P4-M2에서 닫았다.
- 대체됨 (2026-12-17, [ADR-128](DECISIONS.md)): ~~`hyslr` 연도 간격 검증은 P4-M3 골든 평가(`hyslrSttus` 약 22회 추가).~~ 검증했고 FAIL이어서 `hyslr`을 5개 연도 모두 받는다.
- 개발 DB 스윕 `EXPLAIN`(`listOwnershipSweepCorps`, `readOwnershipTriggers`)을 관심 회사 데이터가 생긴 뒤 다시 확인. 이슈 #120 병합 뒤 운영 작업(D3)으로 진행 예정이며 아직 하지 않았다. 회사가 수백 곳이 되면 트리거 읽기를 배치로 바꾼다(DB 리뷰 낮음).
- `unstorable_response`는 종단 간으로 유발할 수 없다(NUL 정리). 새 회귀 테스트가 수정 전 코드에서 실패하는지는 확인하지 않았다(변이 검사 없음).
- `a11y.spec.ts:71`(전체 화면 행렬)은 기본 30초 한계 부근에서 불안정해 `test.setTimeout(90_000)`을 추가했다(단언 불변).
- `.env.example`의 `OWNERSHIP_ENABLED` 설명 문구 정리(보류된 수동 요청 재등록 예외).

### 이슈 #99 처리 요약 (2026-12-16)

- 해결됨 (2026-12-16, 이슈 #99): 차트 y 눈금 라벨 숨김, CR F3 검색 안내, `\u0000` 본문 필드, 상장 코드 없는 관심 회사 안내, `assertSelectOnly` 강화(아래 각 항목의 취소선 표기 참고, [ADR-114](DECISIONS.md)).
- 수용 유지: 정규형이 아닌 GET 폼 URL, `test:integration` 수 임계값, 알림 E2E 교착, `net_income` `ord`(ADR-093), `retry`가 연도 전체를 다시 돎, `FIN_FULL_ENABLED=false` 안내, CR F1(같은 `corpName` 병합).
- Phase 4로 이동(`/compare/statements` 회사 선택기·폼 중복은 해결됨, 2026-12-16, 이슈 #108): DB F2(`rcept_no` 혼합, H6 스키마 변경), `fin.fetch_full` 워커 스모크 테스트.
- 상장폐지 판별은 코드에서 증명할 수 없어(`corp.stock_code`가 폐지 시 비워지는지 확인되지 않음) 하지 않았다. 대신 `stockCode === null`인 회사에만 안내를 숨긴다.

### P3-M4에서 이월 (수용/관찰, 2026-12-16, 이슈 #96)

- 해결됨 (2026-12-16, 이슈 #99, [ADR-114](DECISIONS.md)): ~~QA(LOW): 차트 y 눈금 중복 제거(14 SVG 단위 안의 눈금 버림)가 0 근처의 최소·최대 라벨을 숨길 수 있다(예: 자본 −50억 대 3,000억이면 `3,000.0 / 0.0`만 보임).~~ 최댓값·최솟값 라벨을 먼저 고르고 0 기준선은 라벨 없이 항상 그린다. `<desc>`와 표에는 모든 값이 있다([ADR-109](DECISIONS.md)).
- 옵션 폼(`unit`/`basis`)과 차트 지표 폼 같은 GET 폼은 기본값도 `metric=revenue`, `unit=eok&basis=auto`로 제출하고 `compareHref`와 다른 파라미터 순서를 만든다(정규형이 아닌 URL, 서버·화면은 같음). 정규형이 인수 기준이면 프런트엔드 변경이 필요하다.
- 해결됨 (2026-12-16, 이슈 #99): ~~`scripts/eval/fin-golden-lib.ts`의 `assertSelectOnly`가 `SELECT ... INTO`와 `set_config(...)`를 거부하지 않는다.~~ `into|set_config|pg_sleep|pg_sleep_for|pg_sleep_until`을 `FORBIDDEN_SQL_RE`에 추가했다. 이전 문구: 실제 방어는 읽기 전용 세션·`READ ONLY` 트랜잭션·고정 SQL·호스트·포트·DB 이름 가드다([ADR-110](DECISIONS.md)). 필요하면 강화한다.
- P3-24 추출 휴리스틱(`N. (연결)재무제표` 제목)은 4개 회사·2개 연도에서만 검증됐고, 보험업 매출액은 `n/a`다. 코오롱티슈진은 USD·원화 환산 두 벌이라 USD 표를 정답으로 삼았다.
- H1 연도 롤오버 깨짐 메커니즘은 재현하지 못했다(`/compare` 연도는 `fin_load_period`에서 옴). 리팩터는 적용했고 시드 시계를 1년 늦춘 실행이 통과한다. 원래 가설은 미확인이다.
- `pnpm test:integration`의 테스트 수 임계값을 단언하는 테스트가 없다(수동 확인: 3023개, 120개 파일).
- 메트릭 `<select>`의 ArrowDown 경로는 테스트하지 않았다(플랫폼 의존). Tab과 보기 버튼의 Enter만 검증했다.
- H7 안내는 `rejected_count` 근사다. 소수 금액 때문인지 버려진 행 때문인지 구분하지 못해 문구가 둘 다 포함한다([ADR-112](DECISIONS.md)).
- CSV 수식 방어는 P3-24 규칙 그대로(`= + - @` 탭 CR)이며 전각 `＝＋－＠`·선행 LF는 접두하지 않는다(보안 리뷰: 추가 불필요). 엑셀에서 `'`가 그대로 보이고 CSV 링크 문구의 "정확한 금액"은 외화 보고 회사에서는 해당 통화의 정수를 뜻한다.
- 공개 `GET /api/compare/export`에도 앱 수준 요청 제한이 없다(프록시/WAF, Q5·[ADR-100](DECISIONS.md)·[ADR-108](DECISIONS.md)). 한 요청의 비용은 `/compare` 한 번 렌더와 같다.
- QA 한계: Chrome 창 500px 고정으로 1280px 실관찰과 실제 파일 저장·엑셀 열기는 하지 못했다(바이트·헤더 수준과 자동 스펙으로 대체).
- 보류한 하드닝: H4, H5, H6(raw PK에 `rcept_no` 필요, 스키마 변경), H10–H16, H18, H20–H23([ADR-113](DECISIONS.md)). 수용: H8, H9.

### P3-M3에서 이월 (수용/관찰, 2026-12-16, 이슈 #90)

- 해결됨 (2026-12-16, P3-M4 H3, [ADR-111](DECISIONS.md)): ~~DB 2라운드 LOW 1: `000`이지만 `list` 키가 없는 응답은 `[]`로 파싱되어 `no_data`가 되고 기존 `ok` 스냅숏을 덮어쓸 수 있다.~~
- 해결됨 (2026-12-16, 이슈 #99): ~~DB 2라운드 LOW 2: 행이 아닌 본문 필드의 `\u0000`도 항목 전체를 `unstorable_response`로 실패시킨다.~~ `saveFullOk`가 `list` 밖 필드를 정리해 저장한다. `list` 행 안의 `\u0000`은 여전히 `unstorable_response`다.
- 일부 해결됨 (2026-12-16, 이슈 #99): CR 2라운드 메모: 관심 회사 힌트는 활성 `workspace_member`만으로 정해졌다. 이제 `stockCode`가 없는 회사에는 힌트를 숨긴다. 상장폐지 판별은 증명할 수 없어 하지 않았고 `FIN_FULL_ENABLED=false`에서의 힌트는 수용한다(웹이 이 값을 읽지 않음).
- `22P02`를 `saveFullOk` 전체에서 넓게 잡는다(입력이 정규화되어 있어 응답 내용만이 원인이라는 판단).
- `all_rows_rejected`는 원본 본문을 저장하지 않는다(`rcept_no` 없음). 진단은 경고 로그와 `last_error_class`.
- 결정됨 (2026-12-16, P3-M4 H8, [ADR-113](DECISIONS.md)): ~~QA N1: `/compare/statements`의 잘못된 `year`·`sj`·`unit`은 안내 없이 기본값으로 돌아간다~~ 현재 동작을 수용한다(ADR-096과 일관).
- QA N3: 아주 작은 금액은 억원 단위에서 `0.0`으로 보인다(원 단위로 전환하면 보임).
- `fin.fetch_full`을 실제 워커 루프로 도는 스모크 테스트가 없다. Phase 4로 이동(워커 루프 재사용 시).
- 해결됨 (2026-12-16, P3-M4 H1, [ADR-113](DECISIONS.md)): ~~`/compare` E2E 스펙이 2021–2025를 하드코딩해 2027-01-01(KST)에 깨진다~~ 연도 하드코딩을 제거했다(원래 가설의 깨짐 메커니즘은 재현되지 않음).
- 해결됨 (2026-12-16, 이슈 #108, [ADR-119](DECISIONS.md)): ~~프런트엔드 편차: `/compare/statements`에 회사 선택기가 없고 단위·기준 폼이 `CompareOptions`와 중복이다. Phase 4로 이동(UX 결정 필요).~~
- `fin_raw_statement` 증가 모니터링: 2026-12-16 10곳 적재 뒤 216 kB(항목당 약 20~40 KB 어림), 전체 규모 증가는 계속 관찰한다. 보존 작업은 지금 없다([ADR-103](DECISIONS.md)).
- 외화(USD) 보고 회사의 EPS는 소수 금액이라 `amt = null`로 저장되고 `rejected_count`에 세어진다(코오롱티슈진 CIS 2행). 화면에는 값 없음으로 보인다. 해결됨 (2026-12-16, P3-M4 H7, [ADR-112](DECISIONS.md)): `rejectedCount > 0`인 원화가 아닌 열에 안내를 보인다(소수 금액 저장은 하지 않음).
- 소프트 상한·중단 중 관심 회사가 아닌 회사의 수동 조회는 자동으로 다시 등록되지 않는다([ADR-104](DECISIONS.md)).
- 관리자 429는 통합 테스트만 커버하고, QA는 404/429 대화상자를 브라우저에서 확인하지 못했다(UI 경로 없음).

### P3-M2에서 이월 (수용/관찰, 2026-12-15, 이슈 #87)

- CR F1(LOW): 안내·각주가 `corpName` 기준이라 이름이 같은 서로 다른 회사는 같은 줄로 합쳐진다(표시만, 숫자는 정확).
- 해결됨 (2026-12-16, P3-M4 H17): ~~CR F2(LOW): `retrieval-plan.test.ts`의 `measureBlocks` 호출이 `P95_LIMIT_MS`를 명시해서 넘기지 않는다~~ 3곳 모두 명시하고 정적 테스트로 고정했다.
- 해결됨 (2026-12-16, 이슈 #99): ~~CR F3(LOW): 다른 슬롯에서 이미 고른 회사만 검색되면 "재무 데이터가 있는 회사만 검색됩니다"로 오해를 부른다.~~ `CompanySearch`의 `excludedHint`로 "회사 A/B에서 이미 고른 회사입니다. 다른 회사를 검색하세요."를 보인다.
- 해결됨 (2026-12-16, P3-M4 H19, [ADR-112](DECISIONS.md)): ~~CR F4(LOW): 통화 안내 문구가 더 좁게 구현된 차이 열 규칙([ADR-101](DECISIONS.md))과 어긋난다.~~
- SEC F1 / DB F1(LOW): 공개 검색 라우트에 요청 제한이 없고 1~2자 검색은 `corp` 순차 스캔이다. 개발 DB 측정(회사 120,288곳 / 재무 행 339,931개, 2회씩): `전` 50.2 / 33.9 ms, `삼성` 83.9 / 47.4 ms, `삼성전`(트라이그램) 3.0 / 0.26 ms. 요청 제한은 프록시/WAF에 맡기는 기존 Q5.
- DB F2(LOW): 한 `(회사, 연도, fs_div)` 묶음에 `rcept_no`가 섞이면 출처 링크가 다른 공시를 가리킬 수 있다. Phase 4로 이동(H6 스키마 변경 필요).
- 클라이언트 같은 회사 선택 방어는 간접적으로만 테스트된다. QA는 실제 375/1280px 상호작용 세션을 하지 못했다(`srcdoc` iframe으로 레이아웃만 측정).
- 개발 DB의 가장 오래된 연도(2021)는 전년이 적재 창 밖이라 증감률이 "—"이다(예상된 동작).

### P3-M1에서 이월 (수용/관찰, 2026-12-15, 이슈 #84)

- DB 2라운드 F1(LOW): `당기순이익(손실)` 두 행 중 하나가 형식 오류이면 `net_income` `ord` 순위가 어긋난다([ADR-093](DECISIONS.md), 수용).
- 알림 E2E 교착 불안정: `tests/e2e/support/feed-data.ts`의 reset에서 `deadlock detected`가 한 번 발생(재실행 통과, 원인 미특정).
- QA는 실제 375px 뷰포트와 429를 검증하지 못했다(E2E 모바일 프로젝트가 375px을 커버).
- 마지막 배치 직후 양보 점검이 완료 관측보다 먼저 실행될 수 있다(무해, 재실행이 곧바로 완료).
- `retry`는 실패한 배치가 아니라 해당 연도 전체(약 41회 호출)를 다시 돈다([ADR-091](DECISIONS.md)).

### P2-M5에서 이월 (수용/관찰)

- **해소됨(2026-12-14)**: 키워드 레그 지연([ADR-076](DECISIONS.md), p95 34.5 ms), 하이브리드 재평가([ADR-077](DECISIONS.md), 유지), 호모글리프 구분자([ADR-078](DECISIONS.md)), `describeError`·웹 DB 오류 로그([ADR-079](DECISIONS.md)), P2-M2 code R2-1과 `due` 상한 초과분([ADR-081](DECISIONS.md)).
- **해소됨(2026-12-15, 이슈 #75)**: 미사용 `pg_trgm` GIN 인덱스(db F3)는 마이그레이션 `0010`으로 삭제했다([ADR-082](DECISIONS.md)). 삭제로 K0 지연은 P2-M5 기록과 비교할 수 없다. 개발 DB `dart_api`의 `0010` 적용은 병합 후 메인 세션이 한다.
- **D7 작은 단위(천·백) 합성(범위 밖 유지)**: 평가의 `number_warning`이 4개 답변(`b02` 1, `b04` 2, `b06` 3, `b10` 3, 합 9)에 있었다. 분류 결과 참 경고 2묶음(`b02` 자릿수 오류, `b06` 인용에 없는 값), 날짜 표기로 인한 거짓 경고 2묶음(`b04`, `b10`), 작은 단위 합성이 원인인 경고 0건([평가 결과](research/2026-12-14-p2-m5-qa-eval.md)). PD-56의 추가 조치 조건은 충족되지 않았다.
- **해소됨(2026-12-15, 이슈 #75)**: D7 날짜 표기 거짓 경고(`b04`, `b10`류)는 월·일 규칙으로 줄였다([ADR-083](DECISIONS.md)). 답변 지연과 시간 초과 한도는 Q&A가 `LLM_TIMEOUT_MS` 기본 300초를 요약과 공유한다고 확인하고 `.env.example` 주석을 고쳤다(120초는 평가 덮어쓰기였다, [ADR-084](DECISIONS.md)). 불안정 지연 테스트는 블록 최대 3회 중 최선의 p95로 판정한다(한도 200 ms 유지, [ADR-085](DECISIONS.md)).
- **D7 월·일 규칙의 남은 잔여(수용, 새 이월)**: 경고가 더 붙는 쪽(보수적): 인용의 기간 시작 날짜("2025.01~2025.12"의 01, "1~12월"의 1)나 일상적 월 언급이 든 인용(예: "매년 3월 정기주주총회")도 기말과 다른 인용 날짜라 보고서 기말 날짜를 막는다, 문장 쪽 점 날짜("2025.12.31 기준"), 물결표 U+223C·U+301C, 쉼표로 이은 월 목록("3월,12월"). 경고가 빠지는 쪽(덜 엄격): "YYYY년도 M월" 형태의 인용 날짜는 연도를 싣지 않는다(월이 기말과 같고 일이 없을 때만 영향), "30일간" 같은 기간은 30이 알려진 날짜의 일일 때만 통과한다. 모두 경고 라벨에만 영향을 주고 인용 근거는 바꾸지 않는다([ADR-083](DECISIONS.md)).
- **지연 테스트 best-of-3 잔여(수용)**: 일부 블록에만 나타나는 간헐 회귀는 가려질 수 있다. 결정적 SQL 계획과 계획 단언이 구조적 원인을 막고 모든 블록의 p95가 실패 메시지에 남는다([ADR-085](DECISIONS.md)). 0010 이후 `<%` 선택도 사전 점검은 GIN 없이 5만 행을 훑어 수 초가 늘 수 있다(300초 시간 초과 안).
- **평가 K0 비교 불가(수용)**: 0010 이후 K0(`<%`)와 K4(`<<%`)는 GIN 사전 필터 없이 돌아 순위는 같지만 지연은 P2-M5 기록과 비교할 수 없다. 예전 계획을 다시 재려면 0009 상태 DB나 일회용 `dart_api_eval`에서 롤백 블록을 쓴다([ADR-082](DECISIONS.md)).
- **관찰: 벡터 단독 MRR 0.762가 하이브리드 0.723과 같은 수준**: 표본(보고서 1건, 질문 14개)이 작아 결정을 바꾸지 않았다. 의역 질문이 늘면 재평가한다.
- **평가 한계와 도구 공백**: 1보고서·14질문·라벨러 1명. 평가 CLI의 `parseVariants`, 덤프-언로드 순서, `already_pending` 안내는 자동 테스트가 없다(로컬 도구, CI 아님). K0 지연의 이전 기록(724–760 ms)은 재현되지 않았고 원인은 모른다.
- **보안 잔여(수용)**: 태그 이름 안의 Cyrillic·Greek 닮은 글자와 zero-width 문자, DB 오류를 비-Error 객체로 감싼 경우, 문단 표지의 파일 번호 무시(같은 `para_id`가 여러 파일에 있을 때 첫 포함 문단에 귀속). 가드된 `fetch`가 모든 리다이렉트를 거부하므로 OpenDART가 3xx로 응답하면 색인 재실행이 실패한다(안전한 방향).
- **E2E 합계 차이(해소)**: P2-M4 기록 898 대비 818. 확인됨: `npx playwright test --list` 기준 전체 E2E는 818개(18개 파일)이며 E2E 파일은 develop 이후 바뀌지 않았다. P2-M4의 898은 나눠 실행한 묶음(110 + 350 + 432 + 6)을 더한 값으로, 묶음끼리 80개가 겹쳐 두 번 세어졌다. 실제 테스트 수는 그때도 818개였다.

### P2-M4에서 이월 (수용/관찰)

- **브라우저 QA viewport 한계**: Chrome 창 viewport가 500px로 고정되어 1280/375px 레이아웃은 서버 렌더링 HTML을 스크립트 없는 샌드박스 iframe에서 측정했고 상호작용은 500px에서 확인했다. 1280/375 상호작용은 E2E(desktop, mobile)가 덮는다. 방문자 키보드 전체 순회와 400/409 질문 오류 대화상자의 브라우저 확인은 하지 않았다.
- **워커가 꺼져 있을 때 폴링 지속(수용)**: 질문이 `queued`로 남으면 열린 탭이 5초마다 `router.refresh()`를 계속한다(로컬 DB 읽기 1회, 추가 상한 없음, [ADR-072](DECISIONS.md)).
- **테스트 공백**: 컴포넌트 단위 테스트 없음(E2E와 정적 검사가 덮음), 숨겨진 탭은 시뮬레이션, UI에서의 429 `rate_limited`는 E2E가 덮지 않는다(서버는 통합 테스트가 덮음). N쪽(N>1) 마지막 행 삭제 시 자동 리다이렉트는 하지 않는다(의도, [ADR-074](DECISIONS.md)).
- 이전 이월 항목(P2-M5의 키워드 레그 지연과 하이브리드 재평가, 보안 잔여, D7 한계, P2-M2 R2-1 등) 중 키워드 레그 지연·하이브리드 재평가·호모글리프·`describeError`·R2-1은 해소됨 (2026-12-14, P2-M5). 나머지(D7 한계 등)는 위 "P2-M5에서 이월"에서 이어진다.

### P2-M3에서 이월 (수용/관찰)

- (해소됨 2026-12-14, P2-M5, [ADR-076](DECISIONS.md)) **DB LOW A / 성능(P2-M5로 이월)**: 키워드 검색 레그가 실제 보고서(청크 약 1,200개, 키워드 4개)에서 0.72–0.89초(중앙값 724–760 ms, 최대 892 ms)로 PD-26의 200 ms 목표를 넘는다. 벡터 레그는 약 8 ms이고 합성 5만 청크 테스트는 약 17 ms였다. `QA_MAX_KEYWORDS=8`이면 약 1.5–2초로 예상한다. CPU가 `word_similarity`에 쓰인다. 분 단위 답변(실제 종단 51–78초)에서는 허용 가능하다고 판단했다. 선택지는 [ADR-067](DECISIONS.md).
- **보안 잔여(수용, 심층 방어)**: U+FE64 같은 호모글리프 구분자 유사 문자는 무력화하지 않는다([ADR-068](DECISIONS.md)). 웹 라우트의 예상하지 못한 DB 오류는 drizzle 파라미터를 로그에 남길 수 있다(프로젝트 전체 `describeError` 강화 후보, [ADR-071](DECISIONS.md)는 Q&A·요약 저장 경로만 다룬다). 질문·보고서에 의한 프롬프트 주입은 인용 검증과 AI 라벨, `number_warning`으로 위험을 줄일 뿐 없애지 않는다.
- **D7 한계(보수적, 의도)**: 천·백 같은 작은 단위 합성(예: 500백만원)은 해석하지 않아 경고가 남는다. 인용의 합성 수 일부만 말하는 문장도 경고를 받는다. 표 단위 일치는 10^k 오차를 완전히 막지 못한다([ADR-069](DECISIONS.md)).
- **P2-M4 제약**: `getQaQuestion`은 `includeAdminDetails`를 관리자에게만 켠다, Q&A 텍스트는 텍스트 노드로만 렌더링한다, `/status` Q&A 호출 수와 요약 라벨 변경, AI 생성 라벨.
- **지속 이월**: P2-M2 code R2-1(스윕 단계 순서)은 이번 마일스톤이 `index-sweep.ts`를 건드리지 않아 계속 열려 있다. 앞선 이월 항목도 그대로다.
- 수정 사이클 3 리뷰 완료: 4라운드 code `No blocking findings`(LOW 1건: 문서 자리표시 → 반영), security `No security blockers`. 수정 사이클 3 테스트 통과(단위 1614, 통합 2469).

### P2-M2에서 이월 (수용/관찰, 모두 LOW)

- (해소됨 2026-12-14, P2-M5, [ADR-081](DECISIONS.md)) **code R2-1**: 스윕 순서. 모델·청커 변경 단계(`ready` → `queued`)가 죽은 `queued` 단계(최신 종료 작업이 `dead` → `failed/index_interrupted`)보다 먼저 돌아, 마지막 작업이 `dead`인 `ready` 보고서가 같은 tick에서 재임베딩 대신 `failed`가 될 수 있다(현재 매우 드묾). 권고: 죽은 `queued` 단계를 먼저 실행하고 테스트 1건 추가(`src/core/reports/index-sweep.ts`).
- **DB3(수용한 잔여 위험)**: 대체된 비-ready 보고서의 부분 청크는 그 보고서의 `report.index` 작업이 실행될 때만 지워진다. 대체된 `failed` 보고서나 작업이 `dead`이거나 없는 보고서는 향후 정리 단계가 생길 때까지 청크가 남는다(저장 낭비만, 검색은 `is_current`·`ready`로 거름). [데이터 모델](DATA_MODEL.md).
- (해소됨 2026-12-14, P2-M5, [ADR-081](DECISIONS.md)) **test-engineer 관찰**: 한 tick에 죽은 `queued`가 50건을 넘으면 초과분은 `report.index` 작업이 한 번 더 등록된 뒤 `dead`가 되고 나서 `failed`가 된다(유한하고 스스로 교정됨).
- **임베딩 한도 잔여 위험**: 숫자·라틴 문자가 매우 많은 내용은 약 0.9 토큰/글자까지 갈 수 있어 임베딩 입력(최대 2,275자)이 약 2,050 토큰에 닿을 수 있다. `truncate:true`가 방어한다([ADR-059](DECISIONS.md)).
- 선택 테스트: `prepare`의 `report FOR UPDATE`와 `persistExtraction`을 두 연결로 겹치는 동시성 테스트(DB1 경합 수정을 순서 변경으로부터 보호).
- P2-M1 이월 항목(code F2, F4, DB LOW 1, `alert-detail` 간헐 E2E)은 아래에서 그대로 열려 있다. DB LOW 1(대체된 이전 버전의 대기 `document.fetch` 미취소)의 색인 영향은 `is_current` 필터로 무력화되어 있다.

### P2-M1에서 이월 (수용/관찰, 모두 LOW)

- **code F2**: `persistFiling`의 승격 `UPDATE`(`origin='report_discovery'` 행만 대상)가 폴링·백필의 모든 충돌(이미 본 항목)마다 PK 왕복 1회를 추가한다(`src/core/ingestion/persist.ts`). 기능상 정상이고 정상 상태에서는 0행이라 잠금이 없다. 단일 `INSERT ... ON CONFLICT DO UPDATE ... WHERE filing.origin='report_discovery'`로 합칠 수 있다.
- **code F4**: `src/worker/main.ts`의 `REPORT_DISCOVERY_ENABLED=false` 배선(`schedule.reports` 생략)과 `reportMaxParagraphs`/`deps.reports` env 배선에 자동 테스트가 없다(수동 검토만). 순수 설정 빌더를 추출해 단위 테스트하는 후속이 필요하다.
- **DB LOW 1**: 대체된 이전 버전의 대기 중 `document.fetch`가 취소되지 않아 한 번 수집되고 `is_current=false`인 채 `queued`가 될 수 있다(DART 호출 1회와 약 10–15 MB). 불변식(P2-M2 색인기는 `is_current AND index_status='queued'`만 선택)을 [데이터 모델](DATA_MODEL.md)에 기록했고, 필요하면 `registerReport`에서 취소한다.
- **알려진 간헐 테스트**: `tests/e2e/alert-detail.spec.ts` "관리자 자동 읽음"이 P2-M1 첫 전체 E2E에서 1회 실패했고(기준선 타이밍 경쟁, 이번 변경과 무관) 이후 재현되지 않았다. [테스트 전략](TESTING.md)의 "불안정 테스트" 참고.
- 선택 테스트: `registerReport` 트랜잭션 내부의 실제 오류 후 `markFailure`(drizzle ROLLBACK·release 순서 고정)와 후보 루프 중 취소.
- 최종 실패한 최신 보고서는 자동 재시도하지 않는다(관리자 재색인은 P2-M2의 P2-19).

### M6에서 이월 (수용/관찰, 모두 LOW)

- 해소됨 (2026-12-10, 이슈 #50): **간헐적 a11y E2E (code F3)**: `tests/e2e/a11y.spec.ts`의 `[공시 상세 / admin]`(데스크톱)이 첫 전체 실행에서 axe `document-title`로 1회 실패했고 재현되지 않았다. 해소: `gotoCell` 헬퍼가 관리자의 공시 상세 방문마다 알림을 읽지 않음으로 되돌린 뒤 읽음 처리 204, RSC 갱신 응답 본문(`(await refreshDone).finished()`), `networkidle`, `ready`와 제목 재확인을 기다리고 나서 axe 또는 키보드 검사를 실행한다(규칙/임계값/`retries: 0` 유지). 데스크톱 ×20(80)과 모바일 ×10(40) 반복, 전체 E2E 2회 모두 통과. 단, 원래 간헐 실패의 근본 원인은 증명되지 않았다(확신도 중간). 같은 실패가 다시 나오면 제품 결함(갱신 중 `<title>` 소실)으로 보고 테스트를 완화하지 않는다.
- 해소됨 (2026-12-10, 이슈 #50): **보안 참고 1 — 센티널 문자열**: 이전 E2E 합성 센티널이 실제 키 형식(Anthropic/OpenAI 접두, Slack 웹훅 경로 형태)을 닮아 외부 비밀 스캐너가 오탐할 수 있었다. 새 센티널은 벤더 접두와 `hooks.slack.com` 호스트가 없고, Slack 값은 예약 TLD `.invalid`를 쓴다([테스트 전략](TESTING.md)의 센티널 형식 규칙). 이전 값은 git 이력(`b4655cd` 이전)에 남아 있다. 외부 스캐너 허용 목록(gitleaks 설정 등)은 공개 전 항목으로 미결이다(아래 "미해결 질문").
- **보안 참고 2 — run-now와 일일 쿼터**: 폴링은 소프트 상한에서 제외되므로 인증된 관리자가 "지금 폴링"을 반복해 DART 일일 쿼터를 쓸 수 있다(한 번에 약 11회 호출, 활성 폴링 1건 dedupe, `admin.mutation` 60/분). 신뢰된 운영자의 자기 영향으로 수용. clear-halt는 키가 여전히 틀리면 호출 1회와 새 `config_error` 중단을 만든다(README 런북).
- **보안 참고 3 — 공개 표면**: 방문자는 회사별 `consecutiveFailures`, 중단 `reason`/`until`/`dartStatus`, 문서·요약 집계, 저장된 ZIP 총량, `poll_stale`의 "마지막 성공" 시각을 본다(비밀/업스트림 원문 없음, 의도된 결정). 공개 페이지의 애플리케이션 수준 요청 제한은 없다(Q5, 프록시/WAF 권장, README 체크리스트).
- 해소됨 (2026-12-10, 이슈 #50): **DB LOW 2**: `loadSource`가 DB 안에서 문서 전체 텍스트를 정렬하던 문제. 이제 누적 길이를 좁은 행에서 계산하고 선택된 문단의 `text`만 PK 상관 서브쿼리로 읽는다. 잔여(수용, 정보성, db LOW 1): `LLM_MAX_INPUT_CHARS`가 매우 크고 문단이 짧으면 PK 조회가 늘어 더 느려질 수 있다(20k × 64자 문단에서 전부 선택 시 약 21 → 76–83 ms, 워커 전용, 작업당 1회). 기본값 30000에서는 중립 또는 개선이다. 선택 후속: `LLM_MAX_INPUT_CHARS` 상한 설정.
- 해소됨 (2026-12-10, 이슈 #50): **DB 선택 테스트**: `tests/integration/summaries/sweep-persist-deadlock.test.ts`가 실제 `runDocumentFetch`와 `sweepSummaries` 3단계를 겹치는 `rcept_no`로 25회 × 6건 돌려 `40P01`이 없음과 건별 일관 결과를 확인한다. 참고: 두 결과 경로가 모두 나오는지는 단언하지 않는다(관찰값: 완료 112, 포기 38).
- 해소됨 (2026-12-10, 이슈 #50): **`getAlerts` 중복 `EXISTS`**: 알림 목록 쿼리만 `ALERT_ITEM_COLUMNS`(`true AS has_alert`)를 쓰도록 바꿨다(피드/상세는 그대로). `EXPLAIN`(알림 10만 행, 1페이지) 약 21.4 → 0.32 ms. 깊은 OFFSET(49,950 → 약 150 ms)은 키셋 페이지네이션(계약 변경)이 필요해 여전히 범위 밖이다.
- 해소됨 (2026-12-10, 이슈 #50): **`/settings`의 파이프라인 집계**: `/settings`는 `getMasterMarketStatus()`만 호출한다(`getStatus`도 같은 `readMasterMarket`을 재사용). 20회 따뜻한 실행 중앙값 `getStatus` 17.19 ms → 1.19 ms. 이 제거를 확인하는 자동 가드는 없다(코드 리뷰와 측정 근거).
- **code F2**: `src/core/documents/fetch.ts`의 `persistExtraction` JSDoc이 옛 설명(`요약 작업 등록 여부`)으로 `PersistResult` 인터페이스 위에 남아 있다. 이동하고 `{persisted, summaryEnqueued, skippedStatus}`와 건너뛰기 경로를 설명한다.
- **미확인**: "요청 중 비활성"은 요청이 빨라 브라우저 QA에서 직접 보지 못했다(통합/E2E는 확인). 거부/무변경 호출(423, 409, 변경 없는 204)은 감사 행이 없다(ADR-034, 인수 기준 문구 "감사 행을 쓴다"를 실제 변경으로 해석, 확인 필요). 외관: config_error 중단 시 전역 배너와 페이지 안내가 같은 제목을 반복한다(페이지 안내가 `dartMessage`를 더하므로 의도).
- **`getStatus`/`getBanners` 방문자 기본값**: 호출자가 `{ includeAdminDetails: true }`를 넘기지 않으면 진단이 비워진다(의도된 안전한 기본값). 관리자 화면을 추가할 때 옵션을 넘겨야 한다.
- 해소됨(M6, 이 항목이 아래 "M5에서 이월"의 대응 항목을 대체): 인덱스 `jobs (dedupe_key, id)`와 `getAlerts` 정렬 인덱스(마이그레이션 `0006`, 측정 근거 [ADR-052](DECISIONS.md)).

### M5에서 이월 (수용/관찰, 모두 LOW)

- 대체됨 (2026-12-10, M6에서 해소): 아래 항목 중 code F1, code F2, security F1, security F2, DB 1, DB 2, DB 3, DB 4의 `jobs` 인덱스, `zip_bytes` 정책, M5 "`jobs (dedupe_key, id)` 부분 인덱스" 항목은 M6에서 해결되었다(code F1 → `getSourceTitle`, code F2 → `createHandlers` 즉시 실패, security F1 → 추출기 스트리밍 문단 예산, security F2 → 뷰어 창과 응답 상한(요청 제한은 Q5로 범위 밖), DB 1 → 스윕 트랜잭션, DB 2 → `persistExtraction` 잠금, DB 3 → 뷰어 창과 `loadSource` 접두 읽기(워커 쪽 DB 정렬은 위 M6 DB LOW 2로 잔존), DB 4 인덱스 → `0006`/측정 후 불필요, `zip_bytes` → 영구 보관 + `/status` 총량). 이력 보존을 위해 원문은 유지한다.

- **code F1**: `src/app/filings/[rceptNo]/source/page.tsx`의 `generateMetadata`가 `getSource(rceptNo)`로 제목만 필요한데 전체 문단 읽기를 하고, 페이지 본문이 다시 `getSource`를 호출해 가장 무거운 읽기가 두 번 일어난다. 제목 전용 조회(`getSourceTitle` 등)로 분리 권장.
- **code F2**: `deps.summary`와 `deps.documents`만 넘기고 `deps.llm`이 없으면 요약 훅은 연결되지만 `summary.generate`가 등록되지 않아(`llm` 안에 중첩) 새 알림이 72시간 abandon 스윕까지 "요약 생성 중"으로 남는다. `src/worker/main.ts`는 항상 `llm`을 넘겨 운영 영향은 없다.
- **security F1**: 추출기의 문단 수 상한(20000)이 파싱이 끝난 뒤에만 적용되어 큰 입력에서 메모리 부담(OOM) 가능성이 있다(ZIP/해제 크기는 이미 제한됨).
- **security F2**: 공개 뷰어는 응답 페이로드 크기 상한과 요청 제한이 없다(공개 노출 전 검토, 기존 "공개 페이지 요청 제한 없음" 이월과 같은 맥락).
- **DB 1**: `sweepSummaries`의 `filing_summary` → `failed`와 `llm_call` → `failed` 전환이 원자적 쌍이 아니다.
- **DB 2**: `persistExtraction`이 행 잠금/재확인 없이 파일 행을 지우고 다시 넣는다(같은 `rcept_no`의 중복 작업은 dedupe로 막혀 있다).
- **DB 3**: 뷰어와 요약 입력의 문단 읽기가 개수 상한 없이 선택된 파일의 전체를 읽는다(문단 수는 추출 시 20000 이하).
- **DB 4**: 상태 스윕(`generating`, `queued|waiting_source`, 문서 `pending|deferred_cap`)에 전용 인덱스가 없다(현재 규모에서는 무시할 수준). `zip_bytes`는 영구 보관된다.
- **LLM 숫자 바꿔쓰기 미검증**: 인용 검증은 구절이 원문에 있는지만 본다. 실제 실행에서 "약 35,000억 원"(원문 35,000,016,135원)이 통과했다. AI 라벨이 고지한다.
- **Anthropic/OpenAI 실제 요청 형태 미검증**, **비사고형 모델에서 `think:false` 동작 미검증**([S5 결과](research/2026-12-09-s5-llm-spike.md)).
- **QA 375px 검증 방식**: Chrome 확장의 창 크기 조정이 `innerWidth`를 바꾸지 못해 375px은 Playwright 번들 Chromium으로 수행했다(E2E 모바일 프로젝트도 검증). QA 정리 중 `pkill -f next-server`가 다른 로컬 Next.js 서버를 종료했을 수 있었다(관찰되지 않음).
- **M5-29 미구현(설계상)**: 관리자 "요약 생성/다시 시도" 버튼은 P4(수동 재생성 없음)에 따라 만들지 않았다.
- **`jobs (dedupe_key, id)` 종료 상태 부분 인덱스는 M6로 미룸**: M5의 모든 새 조회는 활성 작업(`status IN ('queued','running')`)이라 기존 `jobs_dedupe_key_active_uq`가 처리하고, M5가 늘리는 작업은 하루 몇 건이며, 끝난 작업은 보존 정책(14/60일)으로 정리된다. 백필 재개 이력 조회가 커지면 M6에서 `EXPLAIN`으로 재평가한다.
- 해소됨(M5): S5 스파이크/LS13 실행, 요약 재생성 시 `citation` 삭제 규칙(재생성이 없어 해당 없음, 저장 전 방어적 삭제는 구현), `llm_call` 호출 전 `pending` 삽입, 문서 ZIP 크기 제한 적용, `rcept_no` 검증(14자리 숫자, 뷰어 404).
- 수용: 같은 워커 프로세스당 요약 1건이라 다중 워커에서는 프로세스당 1건이 돈다.

### M4에서 이월 (수용/관찰)

- 해소됨 (2026-12-10, M6 `REPEATABLE READ READ ONLY`, [ADR-051](DECISIONS.md)): **DB 리뷰 LOW 1(스냅샷 일관성)**: `getAlerts`의 목록, `count(*)`, `max(id)`(`latestAlertId`), 읽지 않음 개수가 같은 스냅샷이 아니다. 밀리초 창에서 새 알림이 끼면 "모두 읽음"이 보지 않은 알림을 읽음 처리할 수 있다(알림은 사라지지 않음). 수정안: 같은 문장에서 `max(id)` 조회 또는 `REPEATABLE READ READ ONLY` 트랜잭션.
- **DB 리뷰 LOW 2(M6)**: `notification_delivery`에 PK와 `(alert_id, channel)` 유니크뿐이다. 행이 많이 늘면 `(updated_at) WHERE status IN ('pending','sending')` 부분 인덱스(+ 상태 목록용)를 검토한다.
- **`retries_exhausted`가 마지막 오류 코드를 덮어씀**: 재시도 소진 시 `last_error`가 `retries_exhausted`가 되어 429 폭주, 5xx, DNS 실패를 구분할 수 없다(마지막 코드는 경고 로그 `slack.delivery_last_error`에만).
- 대체됨 (2026-12-10, M6 [ADR-047](DECISIONS.md)): ~~**공개 상태 페이지의 `lastError` 노출**~~ 방문자는 이제 `recentIssues`와 오류 코드를 볼 수 없다. 이전 설명: **공개 상태 페이지의 `lastError` 노출**: 방문자도 Slack 사용 여부, 상태별 건수, 최근 실패 최대 10건의 고정 코드 라벨(예: `http_404:no_service`)을 본다(비밀/URL 없음, 보안 리뷰 수용). 원하지 않으면 `recentIssues`를 관리자 전용으로 바꾼다.
- **배지 `visibilitychange`는 자동 테스트가 없음**: 숨김 탭 중지와 복귀 시 즉시 갱신(컴포넌트 테스트 프레임워크 없음, 1회전 QA는 폴링만 확인). `MarkReadOnView`의 Strict Mode 이중 effect와 다중 워커 페이싱도 자동 테스트가 없다.
- **실제 워커 부팅 + 가짜 Slack 엔드포인트 통합 미검증**: 검증은 실제 `processNextJob` + 핸들러 + DB + 주입된 가짜 fetch였다. `main.ts` 부팅과 실제 Slack 호출은 수행하지 않았다.
- **LS1 E2E 불안정은 계속 관찰 중**(M4 전체 E2E 2회에서는 재현되지 않음).
- 수용: 일반 텍스트 `@here`, 서식 문자(`*`, `_`), bidi 제어문자는 Slack 메시지에서 이스케이프하지 않는다(멘션/링크 주입은 차단). 다중 워커 프로세스에서는 페이서가 프로세스별이다. `APP_BASE_URL` 기본값이라 Slack 상세 링크는 로컬에서만 열린다.
- 해소됨(이 배치): Slack 전송/요약 enqueue 이음새 `onAlertCreated` 미연결(M4에서 Slack 아웃박스 훅을 연결, 요약은 M5).
- 해소됨 (2026-12-10, M6 README 마무리): README 상단의 "Status" 줄과 "Admin API" 표는 M4 이전 상태 그대로다(M6에서 README 마무리, 관리자 알림 라우트 3개는 [API 명세](API.md) 참고).

### 하드닝 배치에서 이월 (수용/관찰)

- **LS1 E2E 불안정(관찰)**: `tests/e2e/llm-settings.spec.ts:171`이 E2E 첫 전체 실행에서 1회 실패했고(단언 메시지 미캡처) 이후 전체 3회와 단독 25회가 통과해 재현되지 않았다. 재발 시 첫 단언 메시지와 trace를 확보한다([테스트 전략](TESTING.md) "불안정 테스트").
- **QA 관찰 O1(낮음)**: `APP_BASE_URL=http://localhost:3000`에서 `http://127.0.0.1:3000`으로 열면 변경 요청이 403이다(기존 Origin 검사, 문서화된 설정과 일치). loopback IP 접속을 지원할지는 미결.
- **훅의 gitleaks 분기 미검증**: gitleaks 미설치. 내장 패턴은 연결 문자열 비밀번호를 탐지하지 않고, `example`이 들어간 줄은 통과하며, `set -f`가 없다. `gitleaks protect`는 신규 버전에서 폐기될 수 있다(fail closed).
- **고정 창 2배 버스트**: 창 경계에서 한도의 최대 2배가 통과할 수 있다. 전역 버킷이라 유효한 관리자 세션이 최대 60초간 소진시킬 수 있다(비상 해제 `DELETE FROM rate_limit_bucket;`).
- 웹/워커가 서로 다른 호스트로 분리되면 시계 차이로 만료 버킷이 조금 일찍 삭제될 수 있다(현재 같은 호스트).
- `llm.active_provider_changed` 감사 이전은 보류(현재 로그만).
- 선택 테스트 권고: purge와 consume 동시성, `backfill_completed_at > last_success_at` 전체 창 고정, 429 다이얼로그 E2E, `llm-settings.spec.ts`의 로컬 `expectDialog`를 공유 헬퍼로 교체.
- 해소됨(이 배치): 관리자 변경 라우트 요청 제한, 설정 변경 감사 이력, 연결 테스트 요청 제한, 수동 롤백 SQL 미검증, 재추가 시 전체 백필 반복, 피드 폼 `autoComplete="off"`, `APP_ENCRYPTION_KEY` 없음 UI 자동 E2E 부재.

### 관심 회사 전환에서 이월

- (해소됨, 2026-12-03 하드닝 배치) 관리자 변경 라우트 요청 제한 없음 → ADR-035, 재추가 시 전체 백필 반복 → ADR-036(재추가마다 새 작업이 큐잉되는 점 자체는 그대로, 창만 줄어든다), 설정 변경 감사 이력 없음 → ADR-034, 수동 롤백 SQL 미검증 → 통합 테스트로 검증.
- 수용: `alert.role_at_detection` 원본 값은 삭제되어 복구할 수 없다.

### M3에서 이월 (수용된 LOW 항목)

- 감사 로그 `llm.active_provider_changed`의 `from` 값 경쟁(관리자 1명이라 수용).
- (해소됨, 2026-12-03) 연결 테스트 요청 제한 → ADR-035.
- AES-GCM과 `keyId` HMAC이 같은 `APP_ENCRYPTION_KEY`를 쓴다(이후 HKDF로 분리).
- side 레인 claim의 `maxLease` 10분 창(`llm.models_refresh` 리스 10분).
- 문자열 연결로 만든 동적 import 경로는 ESLint가 잡지 못한다(`core/llm`은 런타임 가드가 보완).
- 웹에 의도적으로 복호화 코드를 넣으면 공유 키 때문에 항상 복호화할 수 있다(ADR-032, 공개 배포 전 X25519 + 프로세스별 env/DB 역할 재검토).
- `tests/e2e/support/ui.ts`의 `expectResultDialog` 포커스 안정화 경쟁 헬퍼 공유 부분.
- 대체됨 (2026-12-09, [S5 결과](research/2026-12-09-s5-llm-spike.md)): ~~S5 LLM 스파이크(LS13) 미실행.~~ 실행됨.
- (해소됨, 2026-12-03) `APP_ENCRYPTION_KEY`가 없을 때의 UI 자동 E2E → `no-encryption-key` 프로젝트(포트 3101).

### M2에서 이월 (M3 이후 또는 필요 시)

- 시장 배치 커서는 halt(800/020) 및 5회 연속 실패 중단 시에도 전진한다(해당 회사는 다음 사이클에 재시도).
- `market_sync` 상태는 Phase A 완료 직후와 양보(yield) 체크포인트에서도 저장하도록 개선.
- (해소됨, 2026-12-03) 피드 폼 `autoComplete="off"`.
- 미해소 상장사 조회용 부분 인덱스(`corp`).
- `jobs`가 커지면 `(dedupe_key, id)` 종료 상태 부분 인덱스(M5 무렵). 갱신 (2026-12-10): M6로 미룸(이유는 "M5에서 이월").
- 피드 건수 LATERAL 쿼리의 대량 데이터 `EXPLAIN` 확인.
- 공개 페이지(피드 등) 요청 제한 없음 — 외부 노출 전 추가(관리자 변경 요청 제한은 ADR-035로 추가됨).
- (해소됨, M6) axe E2E(`@axe-core/playwright`) 전 화면 구현.
- (해소됨, M4) Slack 전송 이음새 `onAlertCreated`는 M4에서 연결되었다. 요약 enqueue는 M5.

### 이후 마일스톤

- 대체됨 (2026-12-10, M5 완료, 위 "M5에서 이월"의 해소 항목): ~~M5: 요약 재생성 시 `citation`을 명시적으로 삭제(FK 없음). `llm_call`은 제공자 호출 전 `pending` 삽입, 응답 도착 시 `succeeded`(검증 실패여도), 전송 오류 시 `failed`(ADR-020). 문서 수집기 ZIP 크기 제한과 `rcept_no` 검증.~~
- 대체됨 (2026-12-10, M6 완료): ~~M6: axe E2E, 상태 페이지 상세(AC16 상태 페이지 표시).~~
- `last_error`는 텍스트로만 렌더링.
- 공개 노출 전: 로그인 엔드포인트에 IP 허용 목록 또는 MFA(ADR-023).
- (해결됨, M2) 백필 핸들러, `corp_cls` 업서트, 빈 `stock_code` NULL 정규화, `clearExpiredDartHalt` 스케줄러 연결, 콤보박스 마우스 클릭 E2E, 러너 `loop_error`/워커 SIGTERM 테스트, 피드 LEFT JOIN과 반개구간 쿼리.

## 블로커

- 없음. (G16은 2026-12-09 S5로 부분 해결, Anthropic/OpenAI 실호출 확인은 선택.)

## 알려진 이슈

- 이슈 #120 한계(2026-12-17): 배포 스택은 스모크(격리 프로젝트, OpenDART 불통)로만 검증했고 개발 DB 볼륨에서의 실제 배포와 실데이터 확인은 병합 뒤 D3 작업으로 남았다. `localhost`로 접속하면 로그인이 403이다(`APP_BASE_URL`이 `127.0.0.1`로 고정, README에 문서화). 모든 `docker compose` 명령에 `.env`(또는 `DART_ENV_FILE`)가 필요하다. 개발 서버·워커와 배포 `web`·`worker`는 한 번에 하나만 실행한다. `docker compose down -v`는 개발 데이터 볼륨을 지우므로 금지다.

- P4-M3 한계(2026-12-17): 결정 8 이후의 연도별 `hyslr` 적재는 실제 회사로 재검증하지 않았다(OpenDART 호출 예산 77/100 사용, 단위·통합 테스트만). 배포 뒤 첫 정기 스윕에서 기존 회사마다 `hyslr` 두 항목(L−1, L−3)이 일회성으로 추가 호출된다. 골든 평가는 4개 회사 × 2기간이며 신한지주 PASS는 라벨 확장(결정 9)에 의존한다. 차트는 저장하지 않은 연도 사이를 선으로 잇고, 375 px에서 라벨이 작다(QA 낮음 L2·L3). CSV 비고 `-`는 `'-`로 나온다(L1). 관리자의 공시 페이지 열람은 알림을 읽음 처리하고, 한 번도 관심 회사가 아니었던 회사의 알림 행에 "이전 관심 회사" 배지가 붙는다(L5, 기존 동작). `getStatus` 통합 테스트 1개가 부하 시 한 번 실패했다(재현 안 됨).
- P4-M1 한계(2026-12-17): `majorstock`은 5% 공시 직후가 아니라 이벤트 감지(스케줄러 틱) 또는 주간 갱신 때 반영된다. D001 메타데이터는 주기적으로 다시 받지 않아 오래된 5% 보고 정정은 수동 갱신으로만 따라온다. 대체됨 (2026-12-17, [ADR-128](DECISIONS.md)): ~~`hyslr` 연도 간격 {L, L−2, L−4}은 P4-M3 골든 평가 전까지 미검증이다~~ 검증 FAIL, 5개 연도 수집으로 바꿨다([ADR-122](DECISIONS.md)). `pendingManual` 표시는 관심 목록에서 빠진 회사에 남을 수 있으나 무해하다([ADR-123](DECISIONS.md)). 스윕 `EXPLAIN`은 관심 회사 0곳이라 의미 있게 확인하지 못했다.
- P4-M0 한계(2026-12-16): 개발 DB가 비어(`filing` 0행, 관심 회사 0곳) `filing.rcept_no` 조인과 관심 회사 규모를 측정하지 못했다. `majorstock` 약 2년 창이 이동 창인지 고정 시작점인지 미확인이다. 정정 규칙은 정정 쌍 1개, 지분율 기준 차이는 4쌍에 근거한다. 잘못된 `reprt_code`는 결정적 HTTP 503이다([ADR-118](DECISIONS.md)).
- G10(이용약관) 확인 결과: 공개 표시/재배포/상업적 이용/저장을 금지하는 조항과 출처 표기 의무는 없다. 다만 FAQ "공시정보를 상업적으로 사용해도 되나요?" 본문을 읽을 수 없었으므로 **상업적 사용 전 사용자가 직접 확인**해야 한다. UI는 "출처: 금융감독원 DART"를 표시한다. 상세는 [스파이크 결과](research/2026-12-02-opendart-spikes.md).
- G3(쿼터 초기화 시각, 기본 00:00 KST 설정 가능), G6(색인 지연 분포) 미검증. 일일 한도는 020 메시지 문구상 "일반적으로 20,000건"이며 앱 소프트 상한은 10,000건.
- 시장 배치에서 해소 불가능한 상장사는 `corp_cls`가 NULL로 남을 수 있다("시장 미확인" 표시). 배치는 커서 소진 시 성공으로 종료한다(ADR-025).
- 피드 `former=1`은 종료된 관심 회사를 포함한다(ADR-030 의미 유지, 역할 필터는 ADR-033으로 삭제).
- 브라우저 QA 한계: Chrome 창 500px 미만 불가(375px은 에뮬레이션, 관심 회사 전환 QA에서도 동일하며 E2E가 375를 검증), CSP로 axe 주입 불가(M6부터 axe는 `a11y.spec`이 전 화면으로 수행, 브라우저 QA는 수동 감사).
- `TRUSTED_PROXY_HOPS=0`(기본)에서는 전역 15분 100회 실패 상한 소진으로 관리자 잠금이 가능하다. 해제: `pnpm auth:clear-throttle`. 공개 노출 전 IP 허용 목록 또는 MFA 필요(ADR-023).
- M5 요약은 AI 생성물이다. 숫자 바꿔쓰기 오류는 검증되지 않으며 화면에 "AI 생성 요약 — 원문을 확인하세요"가 표시된다. 요약 생성은 로컬 8B 모델 기준 약 1–2분이 걸리고 알림 직후에는 "요약 생성 중"이 보일 수 있다(014 재시도가 있으면 최대 약 33시간, 72시간 후 포기).
- P2-M3 Q&A 답변도 AI 생성물이다. 문장 텍스트는 검증되지 않고 인용만 검증되며, 숫자는 D7 `number_warning`으로 보완한다. 로컬 qwen3:8b 기준 종단 51–78초. 화면은 P2-M4에서 구현되었다(`/qa`, `/qa/{questionId}`, "AI 생성 답변 — 원문을 확인하세요" 라벨).
- Phase 3 P3-M0 발견(2026-12-15): `fnlttMultiAcnt`가 한 100개 배치(2025/11011, 배치 29)에 HTTP 200 + `text/html`을 결정적으로 반환한다(원인 미상, 반으로 나누면 정상, [ADR-087](DECISIONS.md)). 2025 커버리지는 이 배치의 100곳을 분모에서 뺀 실측값(69.2%)을 쓴다. 전전기 대 2023 재작성 점검은 필드명 오류를 고쳐 다시 측정했다(일치 6,253, 불일치 390).
- Phase 3 P3-M2 발견(2026-12-15): 공개 `GET /api/compare/companies/search`는 앱 수준 요청 제한이 없다(Q5, 프록시/WAF 권장). 비교 화면은 DB만 읽고 방문자 요청이 외부 호출·작업 생성을 하지 않는다.
- Phase 3 P3-M3 발견(2026-12-16): 한 응답만 보면 비표준 `account_id` 비중이 20%를 넘을 수 있다(삼성전자 2020 31.7%, 집계 10.8%, 재측정에서 아센디오 21.3%). 소형주·금융업 재측정(14회 호출)의 집계는 6.9%로 기준 미만이다([연구 문서](research/2026-12-16-p3-m3-full-statement-remeasure.md)). 재측정한 10개 회사의 데이터가 개발 DB에 남아 있으며 관심 회사가 아니라 자동 갱신되지 않는다. 개발 DB는 관심 회사가 0곳이라 자동 선적재는 회사를 추가해야 관찰된다. 개발 DB에 `0012`가 적용되기 전에는 새 워커·웹을 시작하지 않는다(업그레이드: 중지 → `pg_dump` → `pnpm db:migrate` → 시작).
- 사용자 상시 규칙: 보안 리뷰(security-reviewer)는 매 사이클 실행한다.
- 과거 prettier가 `docs/`를 재포맷한 적이 있어 `docs/`를 `.prettierignore`에 추가했다.

## 최근 검증 결과

| 날짜       | 명령                                                 | 결과                                                                                 |
| ---------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 2026-12-17 | 이슈 #120 로컬 Docker 배포: `pnpm format:check`, `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm build:worker`, `pnpm test`, `pnpm test:integration`, `pnpm exec playwright test`(데스크톱·모바일·무키), `pnpm test:docker` | 통과(리뷰 수정 뒤 최종). 단위 3533(112개 파일), 통합 3459(136개 파일), E2E 데스크톱 636·모바일 636·무키 6, `pnpm test:docker` 75/75 연속 3회 + 메인 세션 재실행(`DART_IMAGE_TAG=local` export, 깨끗한 복사본) 75/75. 스모크 1회 실패는 pipefail/SIGPIPE 테스트 결함이었고 수정함. 통합 1차 실행의 마이그레이션 CLI 테스트 2개 실패는 재실행 통과(원인 미확정). 개발 DB 컨테이너와 `:local` 이미지는 전후 동일 |
| 2026-12-17 | 이슈 #120: QA, 리뷰 | QA `PASS`(낮음 3). 1회차 code `No blocking findings`(중간 2·낮음 2 수정), security `No security blockers`(낮음 2: 1 수정·1 수용), DB `No DB blockers`(낮음 4 수정). 2회차 델타 code `No blocking findings`(낮음 1 수정), security `No security blockers`, DB `No DB blockers`(낮음 1 수정). 푸시 전 보안 검사는 diff 기준으로 PR에 기록 |
| 2026-12-17 | 이슈 #117 P4-M3 차트·CSV·링크: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 통과(최종). 단위 3452, 통합 3422(135개 파일), E2E 데스크톱 619·모바일 619·무키 6. 통합 1차 실행에서 `getStatus` 테스트 1개가 부하 시 한 번 실패했고(환경 불안정으로 분류) 같은 스위트가 두 번 더 통과했다. 중간에 `ownership-link.test.ts` strict-null 타입 오류 1건은 테스트 결함이라 고쳤다. |
| 2026-12-17 | 이슈 #117: QA, 리뷰 | QA `PASS`(낮음 5건: 4건 수용, 1건 기존 동작 이월), code `No blocking findings`(낮음 2건 수정), security `No security blockers`, db `No DB blockers`(낮음 2건 수정). 2회차 델타 재검토: code `No blocking findings`, DB `No DB blockers`, 푸시 전 security `No security blockers`(병합됨, feature `a5be9ce` → develop `cff6284` → main `29b5b7e`). |
| 2026-12-17 | 이슈 #117 P4-24 골든 평가: `pnpm eval:own --phase=plan` / `ingest` / `stride` / `fetch-docs` / `extract` / `compare` | 비교 게이트 통과(28/28쌍, 4/4 회사, 정답 sha256 `6b82e7d3…bf4a7c`). 연도 간격(stride) 점검 FAIL(1/4 회사 통과) → 결정 8. OpenDART 77/100회, 막힌 요청 0, 원장 일치. 결정 9(라벨 확장) 적용 뒤 신한지주 통과. [연구 기록](research/2026-12-17-p4-m3-own-golden.md). |
| 2026-12-17 | 이슈 #114 P4-M2 지분 화면: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 통과. 1차: 단위 3252, 통합 3354(132개 파일), E2E 전체 1192(전 스펙 × 데스크톱·모바일·무키). 성능 상세 p95 약 20 ms, 무거운 회사 약 24 ms, 목록 약 11 ms. QA `PASS`(낮음 3: L2·L3 수정, L1 기존 Next.js 동작 이월). 수정 1회차 뒤: 단위 3257, `ownership`·`a11y`·`responsive`·`xss` E2E 데스크톱 54·모바일 54. 코드 리뷰 수정(라벨 캡션) 뒤 단위 3257, 빌드, 지분 E2E 64개. 리뷰: code `No blocking findings`(낮음 2), security `No security blockers`, DB `No DB blockers`(DB 재측정 상세 28 ms·목록 13 ms). 최종 델타 재검토는 병합 후 기록 |
| 2026-12-17 | 이슈 #111 P4-M1 지분 적재: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm build:worker`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 통과. 최초 단위 3081·통합 3242·E2E 데스크톱 558·모바일 558·무키 6(통합 첫 실행의 1 실패는 레지스트리 키 고정 값 테스트 갱신 누락, 수정 뒤 통과). 수정 1회차 뒤 단위 3126, 통합 3285, E2E `status`·`a11y`·`responsive` 172(`a11y.spec.ts:71`이 30초 한계 부근에서 2회 시간 초과, 90초로 늘린 뒤 통과). 수정 2회차(DB 리뷰 낮음 2건) 뒤 백엔드 확인: 관련 단위 182, 통합 249, 다른 `fetchAllListPages` 호출자 379 통과. QA 1차 `BLOCKED`(뷰포트만) → 2차 `PASS`. 코드·보안·DB 리뷰 1·2회차 모두 통과. 수정 2회차 뒤 최종 전체: 단위 3126, 통합 3300(첫 전체 실행에서 `schema-constraints.test.ts` 훅 시간 초과 1건은 부하로 인한 환경 문제, 단독 244/244·전체 재실행 3300/3300 통과), E2E 데스크톱 559·모바일과 무키 565. 최종(3회차) 재검토: code `No blocking findings`(LOW 2 문구·기록 → 반영), security `No security blockers`, DB `No DB blockers`(LOW 1: 0013 적용 기록이 0008 행에 잘못 들어감 → 0013 행으로 옮김) |
| 2026-12-16 | 이슈 #108 선택기·폼 통합: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 통과. 1회차 단위 2912, 통합 3025, E2E 전체 1092. 코드 리뷰 수정 뒤 단위 2914(95개 파일), 통합 3025, 영향 E2E 데스크톱·모바일 각 122. QA `PASS`(1280px·axe는 E2E가 대체), code `No blocking findings`, security `No security blockers`. QA 재확인 `PASS`(375px는 모바일 E2E 대체), 2차 델타 재검토 code `No blocking findings`(LOW 1 문서 반영)·security `No security blockers` |
| 2026-12-16 | 이슈 #105 P4-M0 스파이크: `pnpm spike:ownership`(단계별, `SPIKE_MAX_CALLS=100`), 스크립트 수정 뒤 `pnpm typecheck`, `pnpm lint`, `pnpm format:check` | OpenDART 68/100회, 모든 단계 통과(첫 `nodata`는 HTTP 503으로 중단 뒤 수정·재실행). DB 읽기 전용 확인. 코드·보안 리뷰는 병합 전 기록 |
| 2026-12-16 | 이슈 #99 Phase 3 이월 정리: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 통과(1회차 테스트 `FAIL` → 수정 후). 단위 2873(94개 파일), 통합 3025(120개 파일), E2E 전체 1054(1회차 실행), 비교 스펙(`compare-statements compare`, 데스크톱·모바일) 192 재실행 통과. QA `PASS`(375px은 창 크기 고정으로 불가, 모바일 E2E가 대체). code `No blocking findings`, security `No security blockers`, db `No DB blockers` |
| 2026-12-16 | 이슈 #96 P3-M4: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 통과(수정 1회차 이후). 단위 2838(92개 파일), 통합 3023(120개 파일), E2E 전체 1134(데스크톱·모바일·`no-encryption-key`, 불안정·건너뜀 0)이고 수정 1회차 뒤 영향 스펙 240개 통과. 시드 시계 `E2E_FAKE_NOW=2027-01-05T00:00:00Z`로 `compare.spec.ts` 63개 통과 |
| 2026-12-16 | 이슈 #96: QA, 리뷰 | QA `PASS`(시나리오 C1–C14, X1–X10, H1, R1–R7, 결함 없음, 창 500px 고정으로 375는 에뮬레이션·1280은 미관찰). code `No blocking findings`(LOW 2), security `No security blockers`(LOW 1), db `No DB blockers`(LOW 3). 수정 1회차에서 LOW 4건(평가 URL 쿼리 매개변수 허용 목록, H7 문구, README, `fetch-full` 주석) 처리. 최종 델타(수정 1회차) 재검토: security `No security blockers`(발견 없음, 1차 LOW 해소 확인), code `No blocking findings`(발견 없음, 테스트 약화 없음) |
| 2026-12-16 | 이슈 #96 P3-24: `pnpm eval:fin --phase=fetch` / `extract` / `compare` / `crosscheck` | 통과. OpenDART `document.xml` 8회(상한 10), 정답 파일 sha256 `437f8e37…fe4f4` 고정, 비교 가능 46쌍 모두 PASS(불일치 0, 차이 0), `n/a` 2(현대해상 매출액), 4개 회사 모두 두 연도 통과, 크로스체크 92/92(골든 28/28), 게이트 통과([연구 문서](research/2026-12-16-p3-m4-fin-golden.md)) |
| 2026-12-16 | 이슈 #90 병합 후: `pnpm db:migrate`(`0012`, `pg_dump` 백업 뒤), U12 실호출 재측정 14회(`fnlttSinglAcntAll`, 목적 `fin_full`), 읽기 전용 크기·`EXPLAIN ANALYZE` | 통과. 마이그레이션 이력 13행, `fin_key_account` 339,931행 유지. 호출 오류 0, `013` 4회, 주요 재무제표 비표준 집계 6.9%(기준 20% 미만), 회사별 최대 21.3%. 테이블 크기 160 kB·216 kB, 읽기 모델 쿼리 < 1 ms |
| 2026-12-16 | 이슈 #90 P3-M3: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 통과(수정 1회차 이후 2회차). 단위 2361(86개 파일), 통합 2972(119개 파일, 약 298초 단독), E2E 994(20개 파일, 데스크톱·모바일·`no-encryption-key`). 1회차는 단위 2356, 통합 2968, E2E 992 통과 |
| 2026-12-16 | 이슈 #90: QA, 리뷰 | QA `PASS`(1회차 25개, 2회차 12개 시나리오, 결함 없음, 창 500px 고정으로 375/1280px은 `srcdoc` 측정). 1라운드 code `No blocking findings`(LOW 4), security `No security blockers`, db `No DB blockers`(MEDIUM 1 + LOW 1) → 수정 사이클 1. 2라운드 세 리뷰 모두 차단 없음(db LOW 2 이월). 성능: 테스트 `getFullStatements` p95 약 11.9 ms(한도 200 ms, 스냅숏 2,000개), `Seq Scan` 없음 |
| 2026-12-15 | 이슈 #87 P3-M2: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 통과(수정 1회차 이후 최종). 단위 2195(80개 파일), 통합 2755(111개 파일), E2E 918(데스크톱·모바일·`no-encryption-key`). 1회차는 결함 D1~D3과 README 고정으로 `FAIL` |
| 2026-12-15 | 이슈 #87: QA, 리뷰 | QA `PASS`(23개 시나리오, 결함 없음, 창 500px 고정으로 375/1280px은 `srcdoc` 측정). code `No blocking findings`(LOW 4), security `No security blockers`(LOW 1), db `No DB blockers`(LOW 2). 성능: 테스트 `getCompare` p95 13.4 ms(한도 200 ms), 개발 DB 공개 검색 `EXPLAIN ANALYZE` 1자 34~50 ms, 2자 47~84 ms, 3자 0.3~3 ms |
| 2026-12-15 | 이슈 #84 P3-M1 라이브 적재(개발 DB `dart_api`, `0011` 적용 후) | 2021–2025 모두 `completed`, 실패 배치 0, 연도별 회사 수 2025 2,792 / 2024 2,762 / 2023 2,671 / 2022 2,380 / 2021 2,305, `fin_bulk` 호출 215회(HTML-200 5회 분할 복구), 행 339,931개 약 78 MB |
| 2026-12-15 | 이슈 #84 P3-M1: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 통과(수정 1회차 이후 최종). 단위 2007(77개 파일), 통합 2683(107개 파일), E2E 848(데스크톱·모바일·`no-encryption-key`). E2E 첫 실행에서 알림 spec의 DB 교착 1건(환경성), 재실행 통과 |
| 2026-12-15 | 이슈 #84: QA, 리뷰 | QA `PASS`(결함 D1 LOW 수정). 1라운드 code `No blocking findings`(MEDIUM 2 + LOW 1 수정), security `No security blockers`, db `No DB blockers`(LOW 3, 2 테스트 + 1 수정). 2라운드 세 리뷰 모두 차단 없음(code LOW 1 수정, db LOW 1 이월) |
| 2026-12-15 | 이슈 #81 P3-M0 스파이크: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`(스크립트 작성 시점), 라이브 실행 `pnpm spike:fin`(99회) | 정적 검사 통과. 라이브 실행은 호출 99/150, 분석 완료. 수정 1회차: `pnpm spike:fin --phase=analyze`(0회, 원장 99건 전후 동일), `typecheck`/`lint`/`format:check` 통과. 리뷰: 1회차 code `Changes required`, security `No security blockers`. 2회차 code `No blocking findings`(문서 표현 4건 수정) |
| 2026-12-15 | 이슈 #75 P2-M5 이월 정리: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm build:worker` | 통과(수정 사이클 2 이후 최종) |
| 2026-12-15 | 이슈 #75: `pnpm test`, `pnpm test:integration` | 단위 1902(73개 파일), 통합 2517(99개 파일, 약 243초, 단독 실행) 통과. E2E는 UI 변경이 없어 실행하지 않음 |
| 2026-12-15 | 이슈 #75: 리뷰 | 1라운드 code `No blocking findings`(MEDIUM F1 + LOW 3건), security `No security blockers`, db `No DB blockers`(LOW 1건) → 수정 사이클 1. 2라운드 code `No blocking findings`(MEDIUM R2-F1 + LOW 2건), security·db 차단 없음(db LOW 1건) → 수정 사이클 2. 3라운드 세 리뷰 모두 발견 사항 없음. QA 해당 없음 |
| 2026-12-14 | 이슈 #72 P2-M5: `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build`, `pnpm build:worker` | 통과(수정 사이클 1 이후 최종) |
| 2026-12-14 | 이슈 #72 P2-M5: `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 단위 1859(73개 파일), 통합 2502(98개 파일), E2E 818 통과. 평가 실행 중 동시에 돌린 일부 계획·린트 테스트는 부하(load average 11–29)로 시간 초과가 났고 단독·조용한 호스트에서 통과(환경, 한도 불변) |
| 2026-12-14 | 이슈 #72 P2-M5: `pnpm eval:qa`(로컬, 일회용 `dart_api_eval`, OpenDART 2회, 로컬 `bge-m3`·`qwen3:8b`) | 색인 1,187청크 약 191초. 검색: 하이브리드 `hit@prompt` 14/14, MRR 벡터 0.762 / 키워드 0.584 / 하이브리드 0.723. 키워드 레그 풀링 p95 265.4 → 25.3(K5) → 34.5 ms(대소문자 접기), 벡터 5.6 ms. 답변 1회차 7/14(검증기 결함 3 + 부하 시간 초과 4), 수정 후 2회차 14/14, `llm_call` 전부 `ollama`/`qwen3:8b`([평가 결과](research/2026-12-14-p2-m5-qa-eval.md)) |
| 2026-12-14 | 이슈 #72 P2-M5: 리뷰 | 1라운드 code `No blocking findings`(MEDIUM 2건·LOW 3건 수정 또는 이월), security `No security blockers`(LOW 2건 수정), db `No DB blockers`(MEDIUM 1건·LOW 1건 수정, LOW 1건 이월). 2라운드 세 리뷰 모두 발견 사항 없음. QA 해당 없음 |
| 2026-12-12 | 이슈 #69 P2-M4: `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm build` | 통과(수정 사이클 1 이후, `ƒ /qa`, `ƒ /qa/[questionId]` 빌드됨) |
| 2026-12-12 | 이슈 #69 P2-M4: `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 단위 1642(68개 파일), 통합 2469(97개 파일, 회귀만, 수정 사이클 1에서는 다시 실행하지 않음) 통과. E2E 898 통과(`qa.spec.ts` desktop + mobile 110 두 번 연속, 교차·화면 스펙 350, 나머지 화면 스펙 432, `no-encryption-key` 6, 실패·건너뜀 0). 리뷰 LOW 반영 후 `qa.spec.ts` 110 다시 통과 |
| 2026-12-12 | 이슈 #69 P2-M4: 브라우저 QA(테스트 DB, `next start`, 워커 없음) | `PASS`, 결함 없음(Q1~Q20). 한계: viewport 500px 고정, 1280/375는 샌드박스 iframe 측정 |
| 2026-12-12 | 이슈 #69 P2-M4: 리뷰 | code `No blocking findings`(LOW 2건 반영), security `No security blockers`(발견 사항 없음), DB 리뷰 해당 없음 |
| 2026-12-12 | 이슈 #66 P2-M3: `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 단위 1614(66개 파일), 통합 2469(97개 파일) 통과(수정 사이클 3 이후). E2E 694 통과(수정 사이클 2 이후 마지막 실행, 수정 사이클 3은 웹 변경 없어 생략). 신규·시간 민감 스위트 두 번 반복 불안정 없음 |
| 2026-12-12 | 이슈 #66 P2-M3: 수정 사이클 3 `lint`, `format:check`, `typecheck`, `build:worker`, `tests/unit/qa/numbers.test.ts` | 통과(`numbers.test.ts` 66개, +9) |
| 2026-12-12 | 이슈 #66 P2-M3: 실제 확인(일회용 DB, OpenDART 2회, 로컬 qwen3:8b + bge-m3, DB 삭제와 모델 언로드) | 삼성전자 `20260310002820` 청크 1,187개 143초 `ready`. Q1 `ready`(문장 4, 인용 4 검증, 78초), Q2 `no_evidence`(51초). 키워드 레그 0.72–0.89초(200 ms 목표 미충족, P2-M5로 이월) |
| 2026-12-12 | 이슈 #66 P2-M3: 리뷰 | 1~3라운드 code `No blocking findings`, security `No security blockers`, db `No DB blockers`. 수정 사이클 3회(1라운드 LOW, R2-1·R2-2, R3-1). 4라운드 code `No blocking findings`(LOW 1건: 문서 자리표시 → 반영), security `No security blockers`. QA 불필요(화면 없음) |
| 2026-12-10 | 이슈 #60 P2-M2: `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 단위 1411(59개 파일), 통합 2170(90개 파일), E2E 682 통과(수정 사이클 2 이후 최종 실행, 첫 E2E 4건 실패는 시드 `embed_model` 누락의 테스트 결함으로 수정) |
| 2026-12-10 | 이슈 #60 P2-M2: `typecheck`, `lint`, `format:check`, `build`, `build:worker` | 통과 |
| 2026-12-10 | 이슈 #60 P2-M2: 실제 bge-m3 색인(일회용 DB, OpenDART 2회, DB 삭제와 모델 언로드) | 삼성전자 `2025.12` 문단 14,402개 → 청크 1,153개(전부 1024차원), `ready`, 19개 단위·18회 양보, 143초(단위 p50 7.6초), 재실행 임베딩 0회. `truncate:false`에서 3개가 HTTP 413(실제 한도 2,048 토큰) → 2,000자 분할로 수정, 최악 합성 입력 926 토큰 |
| 2026-12-10 | 이슈 #60 P2-M2: 브라우저 QA / 리뷰 | QA `PASS`(1·2회차, 결함 없음, 375px은 iframe 측정). code `No blocking findings`, security `No security blockers`, db `No DB blockers`(재리뷰 포함, 수정 사이클 2회) |
| 2026-12-10 | 이슈 #57 P2-M1: `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 단위 1278(55개 파일), 통합 1894(82개 파일), E2E 648 통과(수정 사이클 1회 이후 최종 실행). 첫 전체 E2E에서 `alert-detail.spec` 1건 간헐 실패(기준선), 반복 21/21과 두 번째 전체 통과 |
| 2026-12-10 | 이슈 #57 P2-M1: `typecheck`, `lint`, `format:check`, `build`, `build:worker`, `db:generate` | 통과, `db:generate` "No schema changes" |
| 2026-12-10 | 이슈 #57 P2-M1: 일회용 DB 마이그레이션·롤백 | `0006` → `0007` 적용(기존 `filing` `origin='list'`, `vector` 확장), 0007 → 0006 → 0005 → 0004 롤백 후 재적용 통과(통합 테스트로도 검증) |
| 2026-12-10 | 이슈 #57 P2-M1: 실제 OpenDART 확인(일회용 DB, 3회 호출 / 상한 5회, DB 삭제) | 삼성전자 `list.json` 1회로 `2025.12` 등록, `document.xml` 1회로 문단 14,402개(< 40,000)·`queued`·요약/알림 0, LG화학 10년 `list.json` 1회에서 10건 파싱 성공·`[첨부추가]` 없음, 숨은 공시 피드 비노출 |
| 2026-12-10 | 이슈 #57 P2-M1: 브라우저 QA / 리뷰 | QA `PASS`(Q1–Q12, 결함 없음, 375px은 에뮬레이션). code `No blocking findings`, security `No security blockers`, db `No DB blockers`(재리뷰 포함, 수정 사이클 1회) |
| 2026-12-10 | 이슈 #50: `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 단위 1241(53개 파일), 통합 1669(72개 파일), E2E 632 두 번 모두 통과(실패 0) |
| 2026-12-10 | 이슈 #50: `pnpm exec playwright test tests/e2e/a11y.spec.ts` 반복 | 데스크톱 `--repeat-each=20`(80개), 모바일 `--repeat-each=10`(40개) 120/120 통과. 리뷰 후 `gotoCell` 수정 뒤 `a11y.spec` ×3 재실행 24/24 통과 |
| 2026-12-10 | 이슈 #50: `typecheck`, `lint`, `format:check`, `build`, `build:worker`, `db:generate` | 통과, `db:generate` "No schema changes, nothing to migrate" |
| 2026-12-10 | 이슈 #50: 교착 스모크 `sweep-persist-deadlock.test.ts` ×4 | 매번 통과(약 2.5초) |
| 2026-12-10 | 이슈 #50: 리뷰 | code `No blocking findings`(LOW 1건 수정), security `No security blockers`(발견 없음), db `No DB blockers`(LOW 1건 수용). QA 불필요, 수정 사이클·debugger 없음 |
| 2026-12-10 | 이슈 #50: `EXPLAIN`(임시 DB `dart_api_explain_co`, 이후 삭제) | `getAlerts` 1페이지 21.4 → 0.32 ms(`alert a0` SubPlan 제거), `/settings` 조회 중앙값 17.19 → 1.19 ms, `loadSource`(문단 10k × 1216자) 정렬 디스크 12 MB 47.7 ms → 메모리 931 kB 14.4 ms |
| 2026-12-10 | 개발 DB `0006` 적용 | `pg_dump` 백업 후 `pnpm db:migrate`, 마이그레이션 행 7개, 새 인덱스 2개 확인 |
| 2026-12-10 | M6: `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 단위 1233(52개 파일), 통합 1656(70개 파일), E2E 632(실패 0) 통과. E2E 첫 전체 실행은 631 통과 / 1 실패(`a11y.spec` 공시 상세/관리자 `document-title`, 간헐) → 단독 재실행 8/8, 두 번째 전체 632 통과 |
| 2026-12-10 | M6: `typecheck`, `lint`, `format:check`, `build`, `build:worker`, `db:generate` | 통과, `db:generate` "No schema changes"(`0006` 외 변경 없음) |
| 2026-12-10 | M6: 1회차 검증 | 실패 3건(설정 토글 axe, README 라우트 표, `0006` 롤백 블록) → 수정 후 통과, 테스트 약화 없음 |
| 2026-12-10 | M6: 브라우저 QA | `PASS`(결함 없음, 시나리오 Q1–Q16, 워커 없음, 375px은 srcdoc 에뮬레이션) |
| 2026-12-10 | M6: 리뷰 | code `No blocking findings`, security `No security blockers`(발견 없음), db `No DB blockers`(모두 LOW 이월). 수정 사이클 1회, debugger 없음 |
| 2026-12-10 | M6: `EXPLAIN`(임시 DB, jobs 100만/alert 10만) | 백필 재개 종료 상태 `jobs` 조회 약 75 → 0.03 ms 미만, `getAlerts` 1페이지 약 250 → 약 22 ms(`0006`) |
| 2026-12-10 | M5: `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 단위 1160(48개 파일), 통합 1507(63개 파일), E2E 446(실패 0) 통과. 1회차 E2E는 444 통과 / 2 실패(뷰어 axe `heading-order`) → 수정 후 446 통과 |
| 2026-12-10 | M5: `typecheck`, `lint`, `format:check`, `build`, `build:worker`, `db:generate` | 통과, `db:generate` "No schema changes" |
| 2026-12-10 | M5: 브라우저 QA | `PASS`(결함 없음). 실제 워커 + 로컬 Ollama `qwen3:8b` 실행: 접수번호 `20260313000741`, 114.7초, `ready`(글머리표 5/인용 13, 1개 제외 → 부분 안내). 375px은 Playwright Chromium |
| 2026-12-10 | M5: 리뷰 | code `No blocking findings`, security `No security blockers`, db `No DB blockers`(모두 LOW 이월). 수정 사이클 1회, debugger 없음 |
| 2026-12-09 | S5 스파이크(Ollama `qwen3:8b`, 공시 3건) | JSON 유효 3/3, 인용 정확 19/22, 66–99초 ([결과](research/2026-12-09-s5-llm-spike.md)) |
| 2026-12-05 | M4: `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` | 단위 989, 통합 1336(스킵 0), E2E 380(데스크톱/모바일/`no-encryption-key`, 실패 0) 통과 |
| 2026-12-05 | M4: `typecheck`, `lint`, `format:check`, `build`, `build:worker`, `db:generate` | 통과, `db:generate` 변경 없음 |
| 2026-12-05 | M4: 브라우저 QA | 1회전 `FAIL`(LOW D1) → 수정 후 재QA 첫 시도 `BLOCKED`(로그인 자격증명 읽기 거부) → 재실행 `PASS` |
| 2026-12-05 | M4: 리뷰 | code `No blocking findings`, security `No security blockers`(발견 없음), db `No DB blockers`(LOW 2건 이월). 수정 사이클 1회, debugger 없음 |
| 2026-12-03 | 하드닝 배치: `pnpm test`, `pnpm test:integration` | 단위 827, 통합 1141(스킵 0) 통과 |
| 2026-12-03 | 하드닝 배치: `pnpm test:e2e` | 4회 중 3회 262/262 통과, 첫 회 1건 실패(LS1, 재현 불가) |
| 2026-12-03 | 하드닝 배치: `typecheck`, `lint`, `format:check`, `build`, `build:worker`, `db:generate` | 통과, `db:generate` 변경 없음 |
| 2026-12-03 | 하드닝 배치: 브라우저 QA | `PASS`(첫 시도 `BLOCKED` 후 재실행, 관찰 O1) |
| 2026-12-03 | 하드닝 배치: 리뷰 | code `No blocking findings`, security `No security blockers`, db `No DB blockers`(LOW 문서 지적은 이번 갱신에서 반영) |
| 2026-12-03 | 관심 회사 전환: 단위 747, 통합 1053, E2E 252 | 통과 |
| 2026-12-03 | 관심 회사 전환: `typecheck`, `lint`, `format:check`, `build`, `build:worker` | 통과 |
| 2026-12-03 | 관심 회사 전환: `pnpm db:generate` | 변경 없음 |
| 2026-12-03 | 관심 회사 전환: 브라우저 QA | `PASS`(D1 포커스 수정, 토글 눌림 스타일 재QA 포함. 375px 실제 너비 불가, E2E가 검증) |
| 2026-12-03 | 관심 회사 전환: 리뷰 | code `No blocking findings` 2회, security `No security blockers` 2회, db `No DB blockers`(LOW 문서 지적은 이번 문서 갱신에서 반영) |
| 2026-12-02 | M3: 단위 744, 통합 1011, E2E 222 | 통과 (M3 최종 수정 라운드 기준, 메인 세션 보고) |
| 2026-12-02 | M3: 브라우저 QA | `PASS` 3회전(실제 워커 + 로컬 Ollama 연결 테스트, SIGTERM 중단 포함) |
| 2026-12-02 | M3: 리뷰 | code `No blocking findings` 3회, security `No security blockers` 4회(마지막은 `src/worker` 동적 import 차단 확인), db `No DB blockers` 3회 |
| 2026-12-02 | `pnpm typecheck`, `lint`, `format:check`             | 통과 (M2)                                                                            |
| 2026-12-02 | `pnpm test`                                          | 단위 489 통과 (M2)                                                                   |
| 2026-12-02 | `pnpm test:integration`                              | 737 통과, 2회 실행 (M2)                                                              |
| 2026-12-02 | `pnpm test:e2e`                                      | 142 통과, 2회 실행 (데스크톱 1280 + 모바일 375) (M2)                                 |
| 2026-12-02 | `pnpm build` (`next build`)                          | 통과 (M2)                                                                            |
| 2026-12-02 | 브라우저 QA                                          | `PASS` 2회(Chrome, 375px은 에뮬레이션, axe는 CSP로 불가하여 수동 감사) (M2)          |
| 2026-12-02 | 리뷰 2회전                                           | code `No blocking findings`, security `No security blockers`, db `No DB blockers` (두 회전 모두) (M2) |
| 2026-12-02 | M1: 단위 306, 통합 524, E2E 38, QA `PASS` 2회, 리뷰 2회전 통과 | M1 시점 기록                                                                |
| 2026-12-02 | `pnpm audit`, `db:migrate*`, `build:worker` (M0)     | 통과 (M0 시점 기록)                                                                  |
| 2026-12-02 | `pnpm spike:*` (S1–S3)                               | 실행 완료, 총 143회 호출. S5 미실행(이제 실행 가능)                                   |

## 미해결 질문

- Phase 4 이후 다음 제품 작업의 순서와 범위는 문서에 정해져 있지 않다. 사용자 결정이 필요하다(2026-12-17). 이월 정리와 로컬 배포는 이슈 #120이 맡았다.
- 이슈 #120 병합 뒤 D3 운영 작업의 실제 호출 수와 스윕 `EXPLAIN` 수치는 아직 없다(진행 예정).
- G8, G9, G12, G13, G15는 정의만 있고 미해결이다(`PROJECT_CONTEXT.md` 참고).
- G10 FAQ(상업적 사용) 본문 확인은 사용자 몫이다.
- 외부 비밀 스캐너 허용 목록(이슈 #50): 이전 센티널과 `tests/support/slack.ts` 등 기존 가짜 값(`EXAMPLE`)은 git 이력에 남아 있다. 공개 전 (a) 그대로 두기, (b) gitleaks 허용 목록 추가, (c) 다른 Slack 형태 픽스처를 `.invalid` 호스트로 교체 중 선택이 필요하다(계획 권고는 (a), 사용자 결정 전).
- 감사 행 해석(M6): 인수 기준의 "감사 행을 쓴다"를 실제 변경(202, 변경 있는 204)으로 구현했고 거부/무변경 호출에는 쓰지 않는다. 이 해석이 맞는지 확인이 필요하다.
