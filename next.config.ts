import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Docker 이미지 빌드(DART_NEXT_STANDALONE=1)에서만 standalone 출력을 만든다.
  // 개발·pnpm build/start·E2E 는 기존 출력 그대로 둔다 (next start 의 standalone 경고 방지)
  output: process.env.DART_NEXT_STANDALONE === '1' ? 'standalone' : undefined,
  // X-Powered-By 헤더 노출 방지
  poweredByHeader: false,
  reactStrictMode: true,
  // pg 는 네이티브 바인딩 선택 로딩이 있어 번들링하지 않는다
  serverExternalPackages: ['pg'],
  // next dev 가 레포 루트에 AGENTS.md 를 자동 생성하지 않도록 끈다
  agentRules: false,
};

export default nextConfig;
