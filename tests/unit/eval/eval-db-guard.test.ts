// P2-M5 M5-6 (PD-46-1): 평가 DB 가드 — 로컬 docker Postgres(54339)만, 평가 DB 이름은 dart_api_eval 로 고정한다.
// 접속하지 않는 순수 파싱만 검사한다 (register=false 로 비밀값 등록도 건드리지 않는다)
import { describe, expect, it } from 'vitest';
import {
  ADMIN_DB_NAME,
  EVAL_DB_NAME,
  EVAL_DB_PORT,
  cacheFileName,
  evalDbUrls,
} from '../../../scripts/eval/eval-db';
import { EvalGuardError } from '../../../scripts/eval/eval-lib';

const url = (over: { host?: string; port?: string; db?: string; auth?: string } = {}) =>
  `postgres://${over.auth ?? 'dart:dart'}@${over.host ?? 'localhost'}:${over.port ?? '54339'}/${over.db ?? 'dart_api'}`;

describe('evalDbUrls — 상수', () => {
  it('평가 DB 이름·관리 DB 이름·포트가 고정이다', () => {
    expect(EVAL_DB_NAME).toBe('dart_api_eval');
    expect(ADMIN_DB_NAME).toBe('postgres');
    expect(EVAL_DB_PORT).toBe('54339');
  });
});

describe('evalDbUrls — 허용', () => {
  it.each(['localhost', '127.0.0.1'])('%s:54339 는 허용하고 자격 증명을 그대로 쓴다', (host) => {
    const r = evalDbUrls(url({ host }), false);
    expect(r.user).toBe('dart');
    const e = new URL(r.eval);
    const a = new URL(r.admin);
    expect([e.hostname, e.port, e.username, e.password]).toEqual([host, '54339', 'dart', 'dart']);
    expect([a.hostname, a.port, a.username, a.password]).toEqual([host, '54339', 'dart', 'dart']);
  });

  it('입력 DB 이름이 무엇이든(dart_api·dart_api_test·dart_api_eval) 결과 경로는 dart_api_eval·postgres 뿐이다', () => {
    for (const db of ['dart_api', 'dart_api_test', 'dart_api_eval', 'postgres', 'other']) {
      const r = evalDbUrls(url({ db }), false);
      expect(new URL(r.eval).pathname).toBe('/dart_api_eval');
      expect(new URL(r.admin).pathname).toBe('/postgres');
      expect(r.eval).not.toMatch(/\/dart_api(_test)?($|\?)/);
      expect(r.admin).not.toMatch(/\/dart_api(_test)?($|\?)/);
    }
  });

  it('postgresql:// 스킴과 DB 이름 없는 URL 도 처리하고, 앞뒤 공백은 무시한다', () => {
    expect(new URL(evalDbUrls('postgresql://dart:dart@localhost:54339', false).eval).pathname).toBe(
      '/dart_api_eval',
    );
    expect(new URL(evalDbUrls(`  ${url()}  `, false).eval).pathname).toBe('/dart_api_eval');
  });

  it('쿼리 문자열(sslmode 등)은 유지하고, 인코딩된 사용자 이름을 풀어서 돌려준다', () => {
    const r = evalDbUrls(
      'postgres://dart_user:p%40ss@localhost:54339/dart_api?sslmode=disable',
      false,
    );
    expect(r.user).toBe('dart_user');
    expect(new URL(r.eval).search).toBe('?sslmode=disable');
    expect(new URL(r.eval).pathname).toBe('/dart_api_eval');
  });
});

describe('evalDbUrls — 거부', () => {
  it.each([
    ['원격 호스트', url({ host: 'db.example.com' })],
    ['사설 IP', url({ host: '192.168.0.10' })],
    ['0.0.0.0', url({ host: '0.0.0.0' })],
    ['IPv6 loopback', 'postgres://dart:dart@[::1]:54339/dart_api'],
    ['localhost 로 시작하는 다른 호스트', url({ host: 'localhost.evil.com' })],
    ['userinfo 속임수(호스트는 원격)', 'postgres://dart:dart@evil.com:54339@localhost/dart_api'],
    ['기본 포트 5432', url({ port: '5432' })],
    ['다른 로컬 포트', url({ port: '54340' })],
    ['포트 없음', 'postgres://dart:dart@localhost/dart_api'],
  ])('%s 는 EvalGuardError', (_name, raw) => {
    expect(() => evalDbUrls(raw, false)).toThrow(EvalGuardError);
  });

  it.each([undefined, '', '   '])('DATABASE_URL 이 없으면(%j) EvalGuardError', (raw) => {
    expect(() => evalDbUrls(raw, false)).toThrow(/설정되지 않았습니다/);
  });

  it.each(['not a url', 'mysql://dart:dart@localhost:54339/x', 'http://localhost:54339/x'])(
    '형식·스킴이 틀린 %j 는 EvalGuardError',
    (raw) => {
      expect(() => evalDbUrls(raw, false)).toThrow(EvalGuardError);
    },
  );

  it.each([
    '?host=evil',
    '?host=evil&port=5432',
    '?hostaddr=10.0.0.5',
    '?hostaddr=',
    '?port=5432',
    '?port=',
    '?dbname=dart_api',
    '?dbname=',
    '?db=other',
    '?db=',
    '?user=root',
    '?options=-c%20default_transaction_read_only%3Doff',
    '?sslmode=disable&host=evil',
  ])('허용 목록 밖의 쿼리 매개변수 %s 는 EvalGuardError', (q) => {
    expect(() => evalDbUrls(`${url()}${q}`, false)).toThrow(EvalGuardError);
  });

  it.each(['?sslmode=disable', '?application_name=x', '?sslmode=disable&application_name=x'])(
    '허용 목록 안의 쿼리 매개변수 %s 는 허용하고 유지한다',
    (q) => {
      const r = evalDbUrls(`${url()}${q}`, false);
      expect(new URL(r.eval).search).toBe(q);
      expect(new URL(r.admin).search).toBe(q);
    },
  );

  it('쿼리 매개변수 거부 메시지는 비밀번호·값을 담지 않는다', () => {
    const secret = 'S3cretPw-do-not-leak';
    try {
      evalDbUrls(
        `postgres://dart:${secret}@localhost:54339/dart_api?host=evil-host.example`,
        false,
      );
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(EvalGuardError);
      expect((e as Error).message).not.toContain(secret);
      expect((e as Error).message).not.toContain('evil-host');
    }
  });

  it('사용자 이름이 식별자 형식이 아니면 거부한다 (pg_dump -U 인자 주입 방어)', () => {
    expect(() => evalDbUrls(url({ auth: '-rf:dart' }), false)).toThrow(EvalGuardError);
    expect(() => evalDbUrls(url({ auth: 'a%20b:dart' }), false)).toThrow(EvalGuardError);
  });

  it('거부 메시지는 접속 문자열·비밀번호를 담지 않는다', () => {
    const secret = 'S3cretPw-do-not-leak';
    for (const raw of [
      `postgres://dart:${secret}@db.example.com:54339/dart_api`,
      `postgres://dart:${secret}@localhost:5432/dart_api`,
    ]) {
      try {
        evalDbUrls(raw, false);
        expect.unreachable();
      } catch (e) {
        expect((e as Error).message).not.toContain(secret);
        expect((e as Error).message).not.toContain('example.com');
      }
    }
  });
});

describe('cacheFileName', () => {
  const base = {
    rceptNo: '20260310002820',
    chunkerVersion: 1,
    embedModel: 'bge-m3',
    migrationTag: '0009_p2_qa',
  };

  it('rcept + 청커 버전 + 임베딩 모델 + 마이그레이션 번호로 만든다', () => {
    expect(cacheFileName(base)).toBe('dart_api_eval-20260310002820-c1-bge-m3-m0009.dump');
  });

  it('모델 이름의 특수 문자는 _ 로 바꿔 경로 조작을 막는다', () => {
    expect(cacheFileName({ ...base, embedModel: '../x/y z:v2' })).toBe(
      'dart_api_eval-20260310002820-c1-.._x_y_z_v2-m0009.dump',
    );
    expect(cacheFileName({ ...base, embedModel: '../x' })).not.toContain('/');
  });

  it('rcept_no 나 마이그레이션 태그 형식이 틀리면 던진다', () => {
    expect(() => cacheFileName({ ...base, rceptNo: '123' })).toThrow();
    expect(() => cacheFileName({ ...base, rceptNo: '2026031000282x' })).toThrow();
    expect(() => cacheFileName({ ...base, migrationTag: 'p2_qa' })).toThrow();
  });
});
