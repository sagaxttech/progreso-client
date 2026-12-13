import type { ErrorEvent } from '@sentry/browser';
import { AppError } from '../errors/app-error';
import {
  isReportableAppError,
  isReportableSupabaseResponse,
  scrubEvent,
  scrubText,
} from './error-monitoring-rules';

describe('isReportableSupabaseResponse', () => {
  it('reports server failures such as statement timeouts', () => {
    expect(isReportableSupabaseResponse(500, '57014')).toBe(true);
    expect(isReportableSupabaseResponse(503, null)).toBe(true);
    expect(isReportableSupabaseResponse(522, null)).toBe(true);
  });

  it('reports schema errors that come back as 4xx', () => {
    expect(isReportableSupabaseResponse(404, '42883')).toBe(true);
    expect(isReportableSupabaseResponse(400, '42703')).toBe(true);
    expect(isReportableSupabaseResponse(404, 'PGRST202')).toBe(true);
  });

  it('drops business, auth and permission outcomes', () => {
    expect(isReportableSupabaseResponse(400, 'P0001')).toBe(false);
    expect(isReportableSupabaseResponse(409, '23505')).toBe(false);
    expect(isReportableSupabaseResponse(400, '23514')).toBe(false);
    expect(isReportableSupabaseResponse(400, '22023')).toBe(false);
    expect(isReportableSupabaseResponse(403, '42501')).toBe(false);
    expect(isReportableSupabaseResponse(400, 'invalid_credentials')).toBe(false);
    expect(isReportableSupabaseResponse(401, null)).toBe(false);
  });
});

describe('isReportableAppError', () => {
  it('drops expected user and business errors', () => {
    for (const code of [
      'AUTH_INVALID_CREDENTIALS',
      'AUTH_SESSION_EXPIRED',
      'AUTH_UNAUTHORIZED',
      'SUPABASE_RLS',
      'VALIDATION',
      'NETWORK',
    ] as const) {
      expect(isReportableAppError(new AppError(code, 'x'))).toBe(false);
    }
  });

  it('reports unexpected failures', () => {
    for (const code of ['SUPABASE_CONNECTION', 'SUPABASE_RPC', 'UNKNOWN'] as const) {
      expect(isReportableAppError(new AppError(code, 'x'))).toBe(true);
    }
  });
});

describe('scrubText', () => {
  it('redacts emails, long digit runs and credential assignments', () => {
    expect(scrubText('Login 70000001@auth.cobranzapro.local failed')).toBe('Login [email] failed');
    expect(scrubText('DNI 70000001 phone 987654321 pin 123456')).toBe(
      'DNI [number] phone [number] pin [number]',
    );
    expect(scrubText('password=abc apikey: sb_publishable_x')).toBe(
      'password=[redacted] apikey: [redacted]',
    );
  });

  it('keeps amounts, short numbers and uuids readable', () => {
    expect(scrubText('Saldo 12345.50 en 3 cuotas')).toBe('Saldo 12345.50 en 3 cuotas');
    expect(scrubText('loan 0b6f1d2e-1111-4222-8333-123456789abc')).toBe(
      'loan 0b6f1d2e-1111-4222-8333-123456789abc',
    );
  });

  it('redacts digit runs next to punctuation and JWTs', () => {
    expect(scrubText('DNI 70000001.')).toBe('DNI [number].');
    expect(scrubText('cliente_70000001')).toBe('cliente_[number]');
    expect(scrubText('DNI: 70000001-x')).toBe('DNI: [number]-x');
    expect(scrubText('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig-nature_1 end')).toBe(
      'jwt [token] end',
    );
  });
});

describe('scrubEvent', () => {
  it('removes query strings, request data and breadcrumbs, and scrubs messages', () => {
    const event = {
      type: undefined,
      message: 'Failed for 70000001',
      exception: { values: [{ type: 'Error', value: 'User ana@mail.com' }] },
      request: {
        url: 'https://progreso.site/admin/clientes?search=Nunez',
        query_string: 'search=Nunez',
        data: { dni: '70000001' },
        cookies: { a: 'b' },
        headers: {
          'User-Agent': 'Chrome',
          Referer: 'https://progreso.site/admin/auditoria?customer=70000001',
        },
      },
      breadcrumbs: [{ message: 'select from(customers)' }],
      extra: { body: '70000001' },
    } as unknown as ErrorEvent;

    const scrubbed = scrubEvent(event);

    expect(scrubbed.message).toBe('Failed for [number]');
    expect(scrubbed.exception?.values?.[0]?.value).toBe('User [email]');
    expect(scrubbed.request).toEqual({
      url: 'https://progreso.site/admin/clientes',
      headers: { 'User-Agent': 'Chrome', Referer: 'https://progreso.site/admin/auditoria' },
    });
    expect(scrubbed.breadcrumbs).toBeUndefined();
    expect(scrubbed.extra).toBeUndefined();
  });
});
