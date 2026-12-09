// GET /api/auth/session — 관리자 세션 여부 { authenticated }
import type { NextRequest } from 'next/server';
import { isAdminRequest } from '@/server/auth/session';
import type { SessionResponse } from '@/server/contracts';
import { jsonResponse, runRoute } from '@/server/http';

export async function GET(req: NextRequest) {
  return runRoute(async () => {
    const body: SessionResponse = { authenticated: await isAdminRequest(req) };
    return jsonResponse(body);
  });
}
