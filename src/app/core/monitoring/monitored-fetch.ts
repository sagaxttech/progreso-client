import { isReportableSupabaseResponse } from './error-monitoring-rules';

export interface SupabaseFailure {
  status: number;
  method: string;
  path: string;
  code: string | null;
  message: string | null;
}

export interface SupabaseFailureReporter {
  readonly enabled: boolean;
  reportSupabaseFailure(failure: SupabaseFailure): void;
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function requestMethod(input: RequestInfo | URL, init: RequestInit | undefined): string {
  if (init?.method) return init.method.toUpperCase();
  if (typeof input === 'object' && 'method' in input) return input.method.toUpperCase();
  return 'GET';
}

async function readErrorBody(
  response: Response,
): Promise<{ code: string | null; message: string | null }> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === 'object') {
      const { code, message } = body as Record<string, unknown>;
      return {
        code: typeof code === 'string' ? code : null,
        message: typeof message === 'string' ? message.slice(0, 300) : null,
      };
    }
  } catch {
    // Gateway pages (Cloudflare, load balancer) are HTML, not PostgREST JSON.
  }
  return { code: null, message: null };
}

/**
 * Wraps the fetch used by the Supabase client so failures that feature stores catch and turn
 * into toasts are still reported. Only the request path is kept: query strings and bodies carry
 * personal and financial data.
 */
export function createMonitoredFetch(
  reporter: SupabaseFailureReporter,
  baseFetch: typeof fetch = (...args) => fetch(...args),
): typeof fetch {
  return async (input, init) => {
    const response = await baseFetch(input, init);

    if (reporter.enabled && response.status >= 400) {
      const method = requestMethod(input, init);
      const path = new URL(requestUrl(input)).pathname;
      void readErrorBody(response.clone()).then(({ code, message }) => {
        if (isReportableSupabaseResponse(response.status, code)) {
          reporter.reportSupabaseFailure({ status: response.status, method, path, code, message });
        }
      });
    }

    return response;
  };
}
