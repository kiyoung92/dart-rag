import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // X-Powered-By 헤더 노출 방지
  poweredByHeader: false,
  reactStrictMode: true,
  // pg 는 네이티브 바인딩 선택 로딩이 있어 번들링하지 않는다
  serverExternalPackages: ['pg'],
};

export default nextConfig;
