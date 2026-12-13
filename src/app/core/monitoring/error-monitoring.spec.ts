import { TestBed } from '@angular/core/testing';
import { AppError } from '../errors/app-error';
import {
  ERROR_MONITORING_CONFIG,
  ErrorMonitoringService,
  SENTRY_LOADER,
  SentryModule,
} from './error-monitoring';

describe('ErrorMonitoringService', () => {
  let sentry: {
    init: ReturnType<typeof vi.fn>;
    captureException: ReturnType<typeof vi.fn>;
    setUser: ReturnType<typeof vi.fn>;
    setTag: ReturnType<typeof vi.fn>;
    dedupeIntegration: ReturnType<typeof vi.fn>;
    linkedErrorsIntegration: ReturnType<typeof vi.fn>;
    httpContextIntegration: ReturnType<typeof vi.fn>;
  };
  let loader: ReturnType<typeof vi.fn<() => Promise<SentryModule>>>;

  function setup(dsn: string | null): ErrorMonitoringService {
    TestBed.configureTestingModule({
      providers: [
        { provide: ERROR_MONITORING_CONFIG, useValue: { dsn, environment: 'test' } },
        { provide: SENTRY_LOADER, useValue: loader },
      ],
    });
    return TestBed.inject(ErrorMonitoringService);
  }

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const failure = {
    status: 500,
    method: 'POST',
    path: '/rest/v1/rpc/collector_list_portfolio',
    code: '57014',
    message: 'canceling statement due to statement timeout',
  };

  beforeEach(() => {
    sentry = {
      init: vi.fn(),
      captureException: vi.fn(),
      setUser: vi.fn(),
      setTag: vi.fn(),
      dedupeIntegration: vi.fn(() => ({ name: 'Dedupe' })),
      linkedErrorsIntegration: vi.fn(() => ({ name: 'LinkedErrors' })),
      httpContextIntegration: vi.fn(() => ({ name: 'HttpContext' })),
    };
    loader = vi.fn(() => Promise.resolve(sentry as unknown as SentryModule));
  });

  afterEach(() => vi.useRealTimers());

  it('never loads Sentry when no DSN is configured', async () => {
    const service = setup(null);

    service.reportError(new AppError('UNKNOWN', 'boom'));
    service.reportSupabaseFailure(failure);
    await flush();

    expect(service.enabled).toBe(false);
    expect(loader).not.toHaveBeenCalled();
  });

  it('does not load Sentry until something must be reported', async () => {
    const service = setup('https://key@o1.ingest.sentry.io/1');

    service.setUser({ id: 'user-1', role: 'collector' });
    service.reportError(new AppError('VALIDATION', 'bad input'));
    await flush();

    expect(loader).not.toHaveBeenCalled();
  });

  it('initializes Sentry without PII or tracing and applies the current user', async () => {
    const service = setup('https://key@o1.ingest.sentry.io/1');
    service.setUser({ id: 'user-1', role: 'collector' });

    service.reportError(new AppError('UNKNOWN', 'boom'));
    await flush();

    expect(loader).toHaveBeenCalledTimes(1);
    const options = sentry.init.mock.calls[0][0];
    expect(options).toMatchObject({
      dsn: 'https://key@o1.ingest.sentry.io/1',
      environment: 'test',
      defaultIntegrations: false,
      maxBreadcrumbs: 0,
    });
    expect(options.sendDefaultPii).toBeUndefined();
    expect(options.dataCollection).toMatchObject({
      userInfo: false,
      cookies: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
      urlQueryParams: false,
    });
    expect(options.tracesSampleRate).toBeUndefined();
    expect(options.beforeBreadcrumb()).toBeNull();
    expect(sentry.setUser).toHaveBeenCalledWith({ id: 'user-1' });
    expect(sentry.setTag).toHaveBeenCalledWith('role', 'collector');
    expect(sentry.captureException).toHaveBeenCalledWith(expect.any(AppError), {
      fingerprint: ['app-error', 'UNKNOWN', 'boom'],
      tags: { error_code: 'UNKNOWN' },
    });
  });

  it('reports a Supabase failure grouped by path, status and code', async () => {
    const service = setup('https://key@o1.ingest.sentry.io/1');

    service.reportSupabaseFailure(failure);
    await flush();

    const [error, context] = sentry.captureException.mock.calls[0];
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('SupabaseHttpError');
    expect(error.message).toBe(
      'POST /rest/v1/rpc/collector_list_portfolio 500 57014: canceling statement due to statement timeout',
    );
    expect(context).toEqual({
      fingerprint: ['supabase-http', '/rest/v1/rpc/collector_list_portfolio', '500', '57014'],
      tags: {
        http_status: '500',
        pg_code: '57014',
        supabase_path: '/rest/v1/rpc/collector_list_portfolio',
      },
    });
  });

  it('scrubs the message used in the fingerprint', async () => {
    const service = setup('https://key@o1.ingest.sentry.io/1');

    service.reportError(new AppError('UNKNOWN', 'Fallo para 70000001@auth.cobranzapro.local'));
    await flush();

    expect(sentry.captureException.mock.calls[0][1].fingerprint).toEqual([
      'app-error',
      'UNKNOWN',
      'Fallo para [email]',
    ]);
  });

  it('reports the same failure at most once per minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T12:00:00Z'));
    const service = setup('https://key@o1.ingest.sentry.io/1');

    service.reportSupabaseFailure(failure);
    service.reportSupabaseFailure(failure);
    vi.setSystemTime(new Date('2026-12-12T12:01:00Z'));
    service.reportSupabaseFailure(failure);
    await flush();

    expect(sentry.captureException).toHaveBeenCalledTimes(2);
  });

  it('clears the user on logout', async () => {
    const service = setup('https://key@o1.ingest.sentry.io/1');
    service.reportError(new AppError('UNKNOWN', 'boom'));
    await flush();

    service.setUser(null);
    await flush();

    expect(sentry.setUser).toHaveBeenLastCalledWith(null);
    expect(sentry.setTag).toHaveBeenLastCalledWith('role', 'anonymous');
  });

  it('stays silent when the Sentry chunk cannot be loaded', async () => {
    loader.mockRejectedValue(new Error('blocked by an ad blocker'));
    const service = setup('https://key@o1.ingest.sentry.io/1');

    service.reportError(new AppError('UNKNOWN', 'boom'));
    service.reportError(new AppError('UNKNOWN', 'other'));
    await flush();

    expect(loader).toHaveBeenCalledTimes(1);
  });
});
