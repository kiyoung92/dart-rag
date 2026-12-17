// GET /api/health — 공개 생존 확인 (컨테이너 healthcheck 용).
// - DB·env·버전 정보를 읽지 않고 인증도 요구하지 않는다. 항상 200 { status: 'ok' }.
// - proxy 를 거치므로 보안 헤더는 그대로 붙는다. 응답은 캐시하지 않는다.
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export function GET() {
  return NextResponse.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } });
}
