# syntax=docker/dockerfile:1
# 로컬 배포용 멀티 스테이지 이미지 (docker-compose.yml 의 web·worker·migrate 서비스).
# - web    : Next.js standalone 서버 (node server.js, 0.0.0.0:3000 — 호스트 노출은 compose 가 127.0.0.1 로 제한)
# - worker : tsup 번들(dist/worker.js·migrate.js·hash-password.js) + 운영 의존성. migrate 서비스도 이 이미지를 쓴다.
# 비밀값은 이미지에 넣지 않는다: ARG/ENV 로 비밀을 받지 않고, .env* 는 .dockerignore 로 빌드 컨텍스트에서 빠진다.
# 런타임 비밀은 compose 의 env_file 로 컨테이너 실행 시에만 주입된다.
#
# 베이스 이미지 고정: node:24-bookworm-slim 을 멀티 플랫폼 인덱스 다이제스트로 고정한다 (태그가 바뀌어도 같은 이미지).
# 갱신 방법 (보안 패치 등, 의도적으로만):
#   docker buildx imagetools inspect node:24-bookworm-slim   → 맨 위 "Digest:" 값
#   아래 세 FROM 줄(base·web·worker)의 @sha256:… 를 같은 값으로 바꾸고 docker compose build 로 확인한다.

# ---------------------------------------------------------------------------
# base: Node 24 (glibc — 잠금 파일의 *-linux-*-gnu 네이티브 패키지와 맞춘다) + pnpm
# ---------------------------------------------------------------------------
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NEXT_TELEMETRY_DISABLED=1
# package.json 의 packageManager(pnpm@11.9.0)를 corepack 으로 활성화한다 (corepack 이 서명을 검증).
# 설치 경로를 하나로 두어 재현성을 지킨다 — 실패하면 다른 경로로 넘어가지 않고 빌드를 멈춘다
RUN corepack enable && corepack prepare pnpm@11.9.0 --activate && pnpm --version
WORKDIR /app

# ---------------------------------------------------------------------------
# deps: 전체 의존성 (빌드용)
# ---------------------------------------------------------------------------
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=dart-api-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

# ---------------------------------------------------------------------------
# build: Next standalone 빌드 + 워커·운영 도구 번들 (DB·런타임 env 불필요)
# ---------------------------------------------------------------------------
FROM deps AS build
COPY . .
RUN DART_NEXT_STANDALONE=1 pnpm build && pnpm build:worker

# ---------------------------------------------------------------------------
# prod-deps: 운영 의존성만 (워커 런타임용, 설치 스크립트 실행 안 함)
# ---------------------------------------------------------------------------
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=dart-api-pnpm-store,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile --ignore-scripts --store-dir /pnpm/store

# ---------------------------------------------------------------------------
# web: Next.js standalone 런타임 (비 root)
# ---------------------------------------------------------------------------
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS web
ENV NODE_ENV=production \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
# 앱 파일은 root 소유(읽기 전용)로 두고, Next 캐시 디렉터리만 node 사용자에게 쓰기를 허용한다
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
RUN mkdir -p /app/.next/cache && chown node:node /app/.next/cache
USER node
EXPOSE 3000
CMD ["node", "server.js"]

# ---------------------------------------------------------------------------
# worker: 워커 + migrate/hash-password 도구 런타임 (비 root)
# ---------------------------------------------------------------------------
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS worker
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json ./
COPY --from=build /app/dist ./dist
COPY drizzle ./drizzle
USER node
CMD ["node", "dist/worker.js"]
