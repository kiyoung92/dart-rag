# 로컬 Docker 배포와 Phase 4 이월 정리

최종 수정: 2026-12-17

## 개요

상태: 진행 중 (2026-12-17: 이슈 #120, 브랜치 `feature/120-local-docker-deploy`. 구현·테스트·QA·1~2회차 리뷰까지 마쳤고 커밋·PR은 아직 하지 않았다. 커밋·PR 해시는 "병합 후 기록". 병합 후 운영 작업(D3)은 "병합 후 진행 예정".)

- 목적: 로컬 머신에서 `docker compose up` 하나로 DB, 마이그레이션, 웹, 워커를 띄운다(이미지에 비밀 값 없음, 호스트 포트는 `127.0.0.1`만).
- 함께 처리한 Phase 4 이월: 깨진 퍼센트 인코딩 경로의 500, 한 번도 관심 회사가 아니었던 회사의 "이전 관심 회사" 배지, 지분 차트 라벨 크기·폭, #117 병합 기록. 평가 DB 정리와 실데이터 확인은 병합 후 운영 작업으로 남았다.
- 새 의존성, 스키마 변경, 새 마이그레이션은 없다. DB 컨테이너 정의(`db` 블록)는 바이트 단위로 그대로다.
- 결정: [ADR-129](../DECISIONS.md), [ADR-130](../DECISIONS.md). 배포 구조는 [아키텍처](../ARCHITECTURE.md)의 "배포 구조", 헬스 엔드포인트는 [API](../API.md), 스모크 테스트는 [테스트 전략](../TESTING.md).

## 요구사항

사용자 이슈 #120의 완료 조건(원문 요약):

- 깨끗한 클론에서 env 파일을 준비하고 `docker compose up`을 실행하면 웹이 `http://127.0.0.1:<포트>`에서 응답하고 워커가 작업을 처리한다.
- 이미지와 레이어에 비밀 값이 없다.
- 기존 개발 흐름(`pnpm dev`, 테스트 DB, E2E)이 깨지지 않는다.
- 단위·통합·E2E, lint·타입 검사·빌드가 통과하고 코드·보안·DB 리뷰를 통과한다.

### 사용자 결정 (2026-12-17)

| 번호 | 결정 | 출처 |
| ---- | ---- | ---- |
| D1 | 배포도 개발 DB 볼륨 `dart_api_pgdata`를 재사용한다. 개발 서버와 배포 스택은 한 번에 하나만 실행한다. | 사용자 |
| D2 | 보호된 마이그레이션: 빈 DB는 자동 적용, 최신이면 무동작, 데이터가 있는 DB에 미적용 마이그레이션이 있으면 거부하고 안내(`pg_dump` 뒤 명시 적용). 자동 백업 서비스는 두지 않는다. | 사용자 |
| D3 | 병합 후 실데이터 확인: 관심 회사 3~5곳 추가(첫날 OpenDART 호출 상한 300회), 스윕 `EXPLAIN (ANALYZE, BUFFERS)`, `hyslr` L−1/L−3 행 확인, 평가 DB `dart_api_eval` 삭제(골든 파일은 저장소에 유지). | 사용자 |
| D4 | 웹 포트 기본값 3000, `DART_WEB_PORT`로 변경, `127.0.0.1`에만 바인딩. | 권장안 수락 |
| D5 | 깨진 퍼센트 인코딩 경로는 프록시가 평문 400을 돌려준다. | 권장안 수락 |
| D6 | "이전 관심 회사" 배지는 구성원 이력이 있고 현재 관심 회사가 아닐 때만 붙인다(수정). | 권장안 수락 |

## 구현 계획

계획은 solution-planner 보고(2026-12-17)를 따른다. 플래그: `보안 리뷰: 필요`, `DB 리뷰: 필요`, `QA: 필요`.

- **이미지**: 다단계 `Dockerfile` 하나(`base`/`deps`/`build`/`prod-deps`/`web`/`worker`). 웹은 Next.js standalone, 워커 이미지는 `migrate`와 `hash-password` 도구도 겸한다. `ARG`와 비밀 값 없음. 비루트 `node` 사용자.
- **빌드 토글**: `next.config.ts`는 `DART_NEXT_STANDALONE=1`일 때만 `output: 'standalone'`이다(개발·`pnpm build`·E2E는 그대로).
- **compose**: `migrate`, `web`, `worker` 서비스 추가. `db` 블록은 변경 없음. 앱 서비스는 필수 `env_file`(`${DART_ENV_FILE:-.env}`)을 읽는다.
- **보호된 마이그레이션**: `src/db/migrate.ts`, `scripts/migrate.ts`(`--guard`).
- **헬스**: `GET /api/health`, 워커 하트비트 파일(`WORKER_HEARTBEAT_FILE`).
- **이월**: `src/proxy.ts` 깨진 경로 400, `feed.ts` 배지 규칙, 차트 라벨·폭.
- **테스트**: 정적 설정 테스트, 마이그레이션 단위·통합 테스트, 컨테이너 스모크 `tests/docker/smoke.sh`(`pnpm test:docker`).
- 소유: 백엔드(Dockerfile, compose, 마이그레이션, 헬스, 하트비트, 프록시, 쿼리), 프런트엔드(차트 2개 파일), 테스트 엔지니어(테스트·스모크).

## 구현 내역

### 배포 (백엔드)

- `Dockerfile`, `.dockerignore`(새 파일). 3개 `FROM node:24-bookworm-slim`은 다중 플랫폼 인덱스 다이제스트로 고정했다(리뷰 SEC-2). pnpm은 corepack으로만 설치한다(대체 설치 경로 없음).
- `docker-compose.yml`: `migrate`(보호 모드 `node dist/migrate.js --guard`, `restart: "no"`), `web`(`127.0.0.1:${DART_WEB_PORT:-3000}:3000`), `worker`(포트 없음, `host.docker.internal`로 호스트 Ollama 접근, `stop_grace_period: 40s`). `web`·`worker`는 `no-new-privileges`, `cap_drop: [ALL]`, 로그 회전. `APP_BASE_URL`(`http://127.0.0.1:${DART_WEB_PORT:-3000}`)은 공유 앵커 `x-app-env`에서 세 서비스가 함께 받는다(코드 리뷰 1 수정). 이미지 이름은 `dart-api-web:${DART_IMAGE_TAG:-local}`, `dart-api-worker:${DART_IMAGE_TAG:-local}`이다(코드 리뷰 2 수정).
- `next.config.ts`, `tsup.config.ts`(진입점 `worker`, `migrate`, `hash-password`), `package.json`(`test:docker`), `.env.example`(Docker Compose 절), `README.md`("Local deployment (Docker Compose)" 절과 `GET /api/health` 행).
- `src/db/migrate.ts`, `scripts/migrate.ts`, `src/db/client.ts`(선택 필드 `connectionTimeoutMillis`만 추가. 계획의 소유 목록에는 없었으나 코드 리뷰 4가 권한 변경이며 하위 호환이다).
- `src/app/api/health/route.ts`, `src/worker/heartbeat.ts`, `src/worker/main.ts`, `src/core/config/env.ts`(`WORKER_HEARTBEAT_FILE`, 선택·절대 경로).
- `src/proxy.ts`: 깨진 퍼센트 인코딩 경로 400(`applySecurityHeaders` 도우미 분리), `src/server/queries/feed.ts`·`src/server/contracts.ts`: 배지 규칙(`has_member`).

### 차트 (프런트엔드)

- `src/components/ownership/OwnershipTrendChart.tsx`: SVG 폭 상한 `max-w-xl` → `mx-auto ... max-w-2xl`(672px), 라벨에 CSS 글자 크기 클래스(`text-[15px] min-[480px]:text-[12px] sm:text-[9px]`, CSP 안전, 인라인 `style` 없음).
- `src/lib/ownership-chart.ts`: `Y_TICK_MIN_GAP` 140 → 170(17단위, 15단위 글자 보호).
- 렌더 크기: 375px 약 11.9px, 1280px 15.1px(QA 실측), SVG 폭 1280px에서 672px.

### API·데이터 변경

- 새 라우트 `GET /api/health`(공개, 본문 `{"status":"ok"}`). 라우트 파일 28 → 29개. [API](../API.md) 참고.
- 프록시: 깨진 퍼센트 인코딩 경로는 400 `text/plain`(본문 `잘못된 주소입니다.`).
- `AlertDTO.isFormer`·`FilingDetailDTO.isFormer` 의미 변경: 구성원 이력이 있고 현재 관심 회사가 아닐 때만 `true`. 필드 모양은 불변([ADR-130](../DECISIONS.md)).
- 스키마·마이그레이션 변경 없음. 새 내부 인터페이스: `MigrationStatus`에 `'db-ahead'`, `runMigrations`의 세션 advisory lock `hashtext('dart-api-migrate')`.

## 검증 이력

### 1회차

- 테스트(test-engineer): `Sufficient automated evidence`(리뷰 수정 전 기준). 단위 3524, 통합 3443(첫 전체 실행은 마이그레이션 CLI 테스트 2개가 실패했고 원인은 미확정이며 환경 부하로 추정, 단독 3회·전체 1회 재실행 통과), E2E 데스크톱 636·모바일 636·무키 6 통과. 최종 수치는 2회차에 기록한다.
- QA(qa-engineer): `PASS`. 차트(375·1280), 배지(알림 목록·공시 상세), 깨진 경로 400, 격리 compose 프로젝트(`dart-api-qa`)에서 로그인·화면 이동·`/status`·재시작·마이그레이션 멱등을 확인했다. 결함 BLOCKER·HIGH·MEDIUM 없음. 낮음 3건: ① 차트 최상단 y 라벨 "52.000%"가 최대값에 가까운 첫 점과 닿을 수 있음(라벨 bbox와 점 bbox가 1.6~2.4px 겹침, 잘리지 않음, 인수 기준 위반 아님, 프런트엔드 후속), ② `localhost`에서 로그인하면 403(`APP_BASE_URL`이 `127.0.0.1`로 고정, README에 문서화된 동작), ③ 워커의 첫 `master.sync` 작업은 OpenDART가 일부러 닿지 않게 해 완료까지 보지 못함(워커 활동은 `/status`와 로그로 확인).
- 코드 리뷰(code-reviewer): `No blocking findings`. 중간 2: `APP_BASE_URL`이 웹에만 있어 워커의 Slack 링크가 틀림 → 공유 앵커로 수정, 스모크 이미지 태그가 개발 이미지와 같음 → `DART_IMAGE_TAG`로 분리. 낮음 2: 모든 compose 명령에 env 파일이 필요함 → README에 명시, 마이그레이션 연결 제한 시간 없음 → 5초 연결 제한 시간 추가.
- 보안 리뷰(security-reviewer): `No security blockers`. 낮음 2: `.dockerignore` 하위 경로 패턴 → `**/` 패턴 추가, 기반 이미지 고정 → `node`는 다이제스트 고정, pgvector `db` 이미지는 개발 컨테이너 재생성을 피하려고 고정하지 않았고 수용(compose 주석에 기록).
- DB 리뷰(db-reviewer): `No DB blockers`. 낮음 4: ① 이미지 저널보다 앞선 DB를 거부(`db-ahead`, 종료 코드 3), ② 점검과 적용 사이 advisory lock과 `lock_timeout 30s`, ③ `public`에 테이블이 있으면 fresh가 아님, ④ forward-only 안내와 복원 절차를 README에 추가.

### 2회차 (리뷰 수정 반영 뒤)

- 테스트(test-engineer): `Sufficient automated evidence`. `pnpm format:check`, `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm build:worker` 통과. 단위 3533(112개 파일), 통합 3459(136개 파일), E2E 데스크톱 636·모바일 636·무키 6 통과. `pnpm test:docker` 75/75를 깨끗한 복사본에서 3회 연속 통과(개발 DB 컨테이너·`:local` 이미지는 실행 전후 동일). 스모크 1회 실패는 테스트 결함이었다: `set -o pipefail` 아래 `logs | grep -q`가 SIGPIPE로 존재하는 문자열을 없다고 보고함 → 로그를 먼저 변수에 담고 here-string으로 `grep`하도록 수정(프로덕션 결함 아님). 메인 세션이 `DART_IMAGE_TAG=local`을 export한 채 깨끗한 복사본에서 재실행해 75/75를 한 번 더 확인했고, 그 과정에서 상속된 `DART_*` 변수를 비우는 `unset`을 `smoke.sh`에 추가했다.
- code-reviewer(델타): `No blocking findings`. 낮음 1: `smoke.sh`가 상속된 `DART_*` 변수 영향을 받음 → 메인 세션이 수정.
- security-reviewer(델타): `No security blockers`, 발견 없음.
- db-reviewer(델타): `No DB blockers`. 낮음 1: README 복원 절차가 덤프 완전성 확인 없이 실행됨 → 메인 세션이 끝부분 확인과 `--single-transaction` 추가.
- 푸시 전 보안 검사(CLAUDE.md 필수)는 커밋 직전 diff로 다시 실행하고 PR 본문 `### 보안 검사`에 기록한다.

## 커밋

병합 후 기록 (feature 커밋, develop 스쿼시 PR, 릴리스 PR과 main 해시).

## 병합 후 진행 예정

D3에 따라 병합 뒤 다음을 진행한다(아직 하지 않았다). 결과는 이 기록과 `PROJECT_STATUS.md`에 남긴다.

1. 개발 DB를 `pg_dump`로 백업한다(`$HOME`).
2. 기본 compose 프로젝트에서 `docker compose up -d --build`로 배포 스택을 시작하고 `docker compose ps`, `/api/health`, 로그인, `/status`, 워커 로그를 확인한다.
3. 관심 회사 3~5곳을 추가한다(첫날 OpenDART 호출 상한 300회, `/status`로 관찰).
4. 스윕 `EXPLAIN (ANALYZE, BUFFERS)`(`listOwnershipSweepCorps`, `readOwnershipTriggers`), `hyslr|L−1`·`hyslr|L−3` 원장 행을 확인한다.
5. 평가 DB `dart_api_eval`을 `pnpm eval:own --phase=drop`으로 삭제한다(캐시와 골든 출력은 유지).

## 후속 작업

- 범위 밖: `qa.ts:284`의 `isFormer`는 예전 규칙(활성 여부만)을 그대로 쓴다. Q&A 대상은 관심 회사 보고서뿐이어서 영향이 없다. 맞추려면 구성원 이력 `EXISTS` 열이 추가로 필요하다.
- QA 낮음 ①: 차트 최상단 y 라벨과 첫 점의 닿음(선택).
- 수용: pgvector `db` 이미지는 다이제스트로 고정하지 않았다(개발 컨테이너 재생성 회피).
- 테스트 한계: 연결 제한 시간 테스트는 5초 값 자체가 아니라 15초 미만 실패만 확인한다. `lock_timeout` 만료(30초)와 하트비트 stale unhealthy 경로, Linux `host.docker.internal`, gitleaks의 이미지 파일 시스템 검사(미설치로 건너뜀), README 복원 절차는 자동 테스트가 없다.

## 미해결 질문

- 병합 후 운영 작업(D3)의 실제 호출 수와 결과, 스윕 `EXPLAIN` 수치는 아직 없다.
