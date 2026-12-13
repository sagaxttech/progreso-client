import { createMonitoredFetch, SupabaseFailureReporter } from './monitored-fetch';

describe('createMonitoredFetch', () => {
  const url = 'https://ref.supabase.co/rest/v1/rpc/collector_list_portfolio?dni=eq.70000001';

  function setup(response: Response | Error | DOMException, enabled = true) {
    const reporter: SupabaseFailureReporter = {
      enabled,
      reportSupabaseFailure: vi.fn(),
    };
    const baseFetch = vi.fn<typeof fetch>(() =>
      response instanceof Response ? Promise.resolve(response) : Promise.reject(response),
    );
    return { reporter, baseFetch, monitoredFetch: createMonitoredFetch(reporter, baseFetch) };
  }

  function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  it('reports a statement timeout with the path only and still returns a readable response', async () => {
    const { reporter, monitoredFetch } = setup(
      json(500, { code: '57014', message: 'canceling statement due to statement timeout' }),
    );

    const response = await monitoredFetch(url, { method: 'POST' });

    await vi.waitFor(() => expect(reporter.reportSupabaseFailure).toHaveBeenCalled());
    expect(reporter.reportSupabaseFailure).toHaveBeenCalledWith({
      status: 500,
      method: 'POST',
      path: '/rest/v1/rpc/collector_list_portfolio',
      code: '57014',
      message: 'canceling statement due to statement timeout',
    });
    expect(await response.json()).toEqual({
      code: '57014',
      message: 'canceling statement due to statement timeout',
    });
  });

  it('reports a 5xx without a JSON body', async () => {
    const { reporter, monitoredFetch } = setup(
      new Response('<html>Bad gateway</html>', { status: 502 }),
    );

    await monitoredFetch(new Request(url));

    await vi.waitFor(() => expect(reporter.reportSupabaseFailure).toHaveBeenCalled());
    expect(reporter.reportSupabaseFailure).toHaveBeenCalledWith({
      status: 502,
      method: 'GET',
      path: '/rest/v1/rpc/collector_list_portfolio',
      code: null,
      message: null,
    });
  });

  it('does not report business rejections or successful responses', async () => {
    const business = setup(json(400, { code: 'P0001', message: 'Loan is not active' }));
    await business.monitoredFetch(url);
    const ok = setup(json(200, []));
    await ok.monitoredFetch(url);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(business.reporter.reportSupabaseFailure).not.toHaveBeenCalled();
    expect(ok.reporter.reportSupabaseFailure).not.toHaveBeenCalled();
  });

  it('does nothing when monitoring is disabled', async () => {
    const { reporter, monitoredFetch } = setup(json(500, { code: '57014' }), false);

    await monitoredFetch(url);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reporter.reportSupabaseFailure).not.toHaveBeenCalled();
  });

  it('rethrows network failures and aborts without reporting them', async () => {
    const abort = new DOMException('aborted', 'AbortError');
    const { reporter, monitoredFetch } = setup(abort);

    await expect(monitoredFetch(url)).rejects.toBe(abort);
    expect(reporter.reportSupabaseFailure).not.toHaveBeenCalled();
  });
});
