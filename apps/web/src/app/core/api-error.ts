import { HttpErrorResponse } from '@angular/common/http';
import type { Violation } from './api.types';

/** The API's error envelope, normalised so components never inspect raw HTTP errors. */
export interface ApiError {
  status: number;
  code: string;
  message: string;
  violations: Violation[];
  details: Record<string, unknown>;
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof HttpErrorResponse) {
    const body: unknown = error.error;
    const envelope =
      typeof body === 'object' && body !== null && 'error' in body
        ? (body as { error: Partial<ApiError> }).error
        : null;
    if (envelope?.code) {
      return {
        status: error.status,
        code: envelope.code,
        message: envelope.message ?? 'The request failed.',
        violations: envelope.violations ?? [],
        details: envelope.details ?? {},
      };
    }
    if (error.status === 0) {
      return {
        status: 0,
        code: 'NETWORK_ERROR',
        message: 'The booking service could not be reached. Check your connection and try again.',
        violations: [],
        details: {},
      };
    }
  }
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: 'Something went wrong. Please try again.',
    violations: [],
    details: {},
  };
}
