import { TestBed } from '@angular/core/testing';
import { ErrorMonitoringService } from '../monitoring/error-monitoring';
import { ToastService } from '../services/toast.service';
import { AppError } from './app-error';
import { GlobalErrorHandler } from './global-error-handler';

describe('GlobalErrorHandler', () => {
  it('reports the normalized error to monitoring and still shows the toast', () => {
    const reportError = vi.fn();
    const toastError = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        GlobalErrorHandler,
        { provide: ErrorMonitoringService, useValue: { reportError } },
        { provide: ToastService, useValue: { error: toastError } },
      ],
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const handler = TestBed.inject(GlobalErrorHandler);

    handler.handleError({ rejection: new TypeError('x is undefined') });

    expect(reportError).toHaveBeenCalledWith(expect.any(AppError));
    expect(reportError.mock.calls[0][0]).toMatchObject({
      code: 'UNKNOWN',
      message: 'x is undefined',
    });
    expect(toastError).toHaveBeenCalledWith('Ocurrió un error inesperado.');
  });
});
