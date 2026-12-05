import { HttpErrorResponse } from '@angular/common/http';
import { toApiError } from './api-error';

describe('toApiError', () => {
  it('reads the API error envelope', () => {
    const error = toApiError(
      new HttpErrorResponse({
        status: 422,
        error: {
          error: {
            code: 'PACKAGE_REJECTED',
            message: 'Fix these',
            violations: [
              { code: 'AGE_RESTRICTED', message: 'Too young', field: 'travellers.0.dateOfBirth' },
            ],
          },
        },
      }),
    );
    expect(error).toEqual({
      status: 422,
      code: 'PACKAGE_REJECTED',
      message: 'Fix these',
      violations: [
        { code: 'AGE_RESTRICTED', message: 'Too young', field: 'travellers.0.dateOfBirth' },
      ],
      details: {},
    });
  });

  it('explains network failures', () => {
    expect(toApiError(new HttpErrorResponse({ status: 0 })).code).toBe('NETWORK_ERROR');
  });

  it('falls back for anything unexpected', () => {
    expect(toApiError(new Error('boom'))).toEqual(
      expect.objectContaining({ status: 500, code: 'INTERNAL_ERROR' }),
    );
  });
});
