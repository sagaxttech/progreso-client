import { InjectionToken, Service, inject } from '@angular/core';
import type { ExhaustiveDataCollection } from '@sentry/browser';
import { appEnv } from '../config/app-env';
import { AppError } from '../errors/app-error';
import { isReportableAppError, scrubEvent, scrubText } from './error-monitoring-rules';
import { SupabaseFailure, SupabaseFailureReporter } from './monitored-fetch';

export type SentryModule = typeof import('@sentry/browser');

export interface ErrorMonitoringConfig {
  dsn: string | null;
  environment: string;
}

export interface MonitoredUser {
  id: string;
  role: string;
}

export const ERROR_MONITORING_CONFIG = new InjectionToken<ErrorMonitoringConfig>(
  'ERROR_MONITORING_CONFIG',
  {
    providedIn: 'root',
    factory: () => ({ dsn: appEnv.sentryDsn, environment: appEnv.sentryEnvironment }),
  },
);

export const SENTRY_LOADER = new InjectionToken<() => Promise<SentryModule>>('SENTRY_LOADER', {
  providedIn: 'root',
  factory: () => () => import('@sentry/browser'),
});

const REPEAT_WINDOW_MS = 60_000;

/**
 * Reports unexpected failures to Sentry. The SDK is downloaded on the first reportable error, so
 * sessions without errors (and builds without a DSN) never load it.
 */
@Service()
export class ErrorMonitoringService implements SupabaseFailureReporter {
  private readonly config = inject(ERROR_MONITORING_CONFIG);
  private readonly loadSentry = inject(SENTRY_LOADER);
  private sentry: Promise<SentryModule | null> | null = null;
  private user: MonitoredUser | null = null;
  private readonly lastReportAt = new Map<string, number>();

  get enabled(): boolean {
    return this.config.dsn !== null;
  }

  setUser(user: MonitoredUser | null): void {
    this.user = user ? { id: user.id, role: user.role } : null;
    void this.sentry?.then((sentry) => {
      if (sentry) this.applyUser(sentry);
    });
  }

  reportError(error: AppError): void {
    if (!isReportableAppError(error)) return;
    const fingerprint = ['app-error', error.code, scrubText(error.message)];
    this.capture(error, fingerprint, { error_code: error.code });
  }

  reportSupabaseFailure(failure: SupabaseFailure): void {
    const { status, method, path, code, message } = failure;
    const error = new Error(
      `${method} ${path} ${status}` + (code ? ` ${code}` : '') + (message ? `: ${message}` : ''),
    );
    error.name = 'SupabaseHttpError';
    this.capture(error, ['supabase-http', path, String(status), code ?? 'none'], {
      http_status: String(status),
      ...(code ? { pg_code: code } : {}),
      supabase_path: path,
    });
  }

  private capture(error: Error, fingerprint: string[], tags: Record<string, string>): void {
    if (!this.enabled || this.isRepeated(fingerprint.join('|'))) return;
    void this.load().then((sentry) => sentry?.captureException(error, { fingerprint, tags }));
  }

  private isRepeated(key: string): boolean {
    const now = Date.now();
    const last = this.lastReportAt.get(key);
    if (last !== undefined && now - last < REPEAT_WINDOW_MS) return true;
    this.lastReportAt.set(key, now);
    return false;
  }

  private load(): Promise<SentryModule | null> {
    this.sentry ??= this.loadSentry()
      .then((sentry) => {
        sentry.init({
          dsn: this.config.dsn ?? undefined,
          environment: this.config.environment,
          // Nothing about the user's device or requests is collected; `satisfies` makes an SDK
          // update that adds a new category fail the build until it is decided here.
          dataCollection: {
            userInfo: false,
            cookies: false,
            httpHeaders: { request: false, response: false },
            httpBodies: [],
            urlQueryParams: false,
            graphQL: { document: false, variables: false },
            genAI: { inputs: false, outputs: false },
            mcp: { inputs: false, outputs: false },
            databaseQueryData: false,
            queues: false,
            stackFrameVariables: false,
            frameContextLines: 0,
          } satisfies ExhaustiveDataCollection,
          // Default integrations add breadcrumbs with request URLs and console output, and global
          // handlers that Angular's ErrorHandler already covers.
          defaultIntegrations: false,
          integrations: [
            sentry.dedupeIntegration(),
            sentry.linkedErrorsIntegration(),
            sentry.httpContextIntegration(),
          ],
          maxBreadcrumbs: 0,
          beforeBreadcrumb: () => null,
          beforeSend: (event) => scrubEvent(event),
        });
        this.applyUser(sentry);
        return sentry;
      })
      .catch(() => null);
    return this.sentry;
  }

  private applyUser(sentry: SentryModule): void {
    sentry.setUser(this.user ? { id: this.user.id } : null);
    sentry.setTag('role', this.user?.role ?? 'anonymous');
  }
}
