import { PipeTransform } from '@nestjs/common';
import { z } from 'zod';
import { DomainError, type Violation } from './errors.js';

export function zodIssuesToViolations(issues: readonly z.core.$ZodIssue[]): Violation[] {
  return issues.map((issue) => ({
    code: 'INVALID_FIELD',
    message: issue.message,
    field: issue.path.map(String).join('.'),
  }));
}

/** Parses request input with a zod schema and reports every problem as a violation. */
export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform<unknown, z.output<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.output<T> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new DomainError(
        400,
        'VALIDATION_FAILED',
        'The request is not valid.',
        zodIssuesToViolations(result.error.issues),
      );
    }
    return result.data;
  }
}
