import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppConfig } from '../config/app-config.js';
import { Clock } from '../common/clock.js';
import { DomainError } from '../common/errors.js';
import { CustomersRepository } from '../customers/customers.repository.js';
import { IS_PUBLIC, REQUIRES_ADMIN, type AuthenticatedRequest } from './auth.decorators.js';
import { verifyToken } from './signed-token.js';

export const ACCESS_TOKEN_TYPE = 'access';

/**
 * Global guard: verifies the bearer token and loads the customer, so loyalty tier and role are
 * always current. Routes opt out with `@Public()` and opt in to admin checks with `@AdminOnly()`.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly customers: CustomersRepository,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) {
      return true;
    }
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    const claims = token
      ? verifyToken(token, this.config.tokenSecret, ACCESS_TOKEN_TYPE, this.clock.now())
      : null;
    const customer = claims ? await this.customers.findById(claims.sub) : null;
    if (!customer) {
      throw new DomainError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    }
    if (
      this.reflector.getAllAndOverride<boolean>(REQUIRES_ADMIN, targets) &&
      customer.role !== 'ADMIN'
    ) {
      throw new DomainError(403, 'FORBIDDEN', 'This area is for administrators.');
    }
    request.customer = customer;
    return true;
  }
}
