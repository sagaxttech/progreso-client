import type { ErrorEvent } from '@sentry/browser';
import { AppError, AppErrorCode } from '../errors/app-error';

const SCHEMA_ERROR_CODES = new Set([
  '42883',
  '42703',
  '42P01',
  'PGRST200',
  'PGRST202',
  'PGRST204',
  'PGRST205',
]);

const EXPECTED_APP_ERROR_CODES = new Set<AppErrorCode>([
  'AUTH_INVALID_CREDENTIALS',
  'AUTH_SESSION_EXPIRED',
  'AUTH_UNAUTHORIZED',
  'SUPABASE_RLS',
  'VALIDATION',
  'NETWORK',
]);

/**
 * Server failures (statement timeouts, exhausted connections, gateway errors) and schema drift
 * are reported. Any other 4xx is a business, auth or permission outcome the UI already handles.
 */
export function isReportableSupabaseResponse(status: number, code: string | null): boolean {
  if (status >= 500) return true;
  return code !== null && SCHEMA_ERROR_CODES.has(code);
}

export function isReportableAppError(error: AppError): boolean {
  return !EXPECTED_APP_ERROR_CODES.has(error.code);
}

export function scrubText(text: string): string {
  return (
    text
      .replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, '[email]')
      .replace(/\beyJ[\w-]*\.[\w-]+\.[\w-]+/g, '[token]')
      .replace(/\b(pin|password|token|apikey|authorization)(\s*[:=]\s*)\S+/gi, '$1$2[redacted]')
      // DNI and phone-like runs; letters around them (uuid segments) or a decimal part keep them.
      .replace(/(?<![A-Za-z0-9])\d{6,}(?![A-Za-z0-9]|\.\d)/g, '[number]')
  );
}

function withoutQuery(url: string): string {
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  if (event.message) event.message = scrubText(event.message);

  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = scrubText(exception.value);
  }

  if (event.request) {
    const headers: Record<string, string> = {};
    const userAgent = event.request.headers?.['User-Agent'];
    const referer = event.request.headers?.['Referer'];
    if (userAgent) headers['User-Agent'] = userAgent;
    if (referer) headers['Referer'] = withoutQuery(referer);

    event.request = {
      ...(event.request.url ? { url: withoutQuery(event.request.url) } : {}),
      headers,
    };
  }

  delete event.breadcrumbs;
  delete event.extra;
  return event;
}
