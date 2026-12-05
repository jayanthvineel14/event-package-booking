import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from '../auth/auth.decorators.js';
import { AppConfig } from '../config/app-config.js';
import { Clock } from '../common/clock.js';
import { DomainError } from '../common/errors.js';
import { RateLimiter } from './rate-limiter.js';

export type RateLimitPolicyName = 'default' | 'write';
const RATE_LIMIT_POLICY = 'traffic:rateLimitPolicy';

/** Selects the bucket policy for a route. Use together with `@UseGuards(RateLimitGuard)`. */
export const RateLimit = (policy: RateLimitPolicyName) => SetMetadata(RATE_LIMIT_POLICY, policy);

/**
 * Per-customer (or per-IP for anonymous routes) limit, keyed by route so a burst on one
 * endpoint does not starve another. Responds 429 with Retry-After.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly limiter: RateLimiter,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const policyName =
      this.reflector.get<RateLimitPolicyName | undefined>(
        RATE_LIMIT_POLICY,
        context.getHandler(),
      ) ?? 'default';
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const subject = request.customer
      ? `customer:${request.customer.id}`
      : `ip:${request.ip ?? 'unknown'}`;
    const route = `${context.getClass().name}.${context.getHandler().name}`;
    const result = await this.limiter.consume(
      `${policyName}:${route}:${subject}`,
      this.config.rateLimits[policyName],
      this.clock.now(),
    );
    if (!result.allowed) {
      throw new DomainError(
        429,
        'RATE_LIMITED',
        `Too many requests. Try again in ${result.retryAfterSeconds} seconds.`,
        [],
        { retryAfterSeconds: result.retryAfterSeconds },
      );
    }
    return true;
  }
}
