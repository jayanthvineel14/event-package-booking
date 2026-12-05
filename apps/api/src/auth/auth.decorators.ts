import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { Customer } from '../customers/customers.repository.js';

export const IS_PUBLIC = 'auth:isPublic';
export const REQUIRES_ADMIN = 'auth:requiresAdmin';

/** Allows a route without a bearer token. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Restricts a route to admin accounts. */
export const AdminOnly = () => SetMetadata(REQUIRES_ADMIN, true);

export interface AuthenticatedRequest extends Request {
  customer?: Customer;
}

export const CurrentCustomer = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!request.customer) {
    throw new Error('CurrentCustomer used on a public route');
  }
  return request.customer;
});
