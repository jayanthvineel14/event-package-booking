import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentCustomer } from '../auth/auth.decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { Customer } from '../customers/customers.repository.js';
import { Idempotent } from '../idempotency/idempotency.interceptor.js';
import { packageRequestSchema, type PackageRequest } from '../packages/package.types.js';
import { QueueAdmissionGuard } from '../traffic/queue-admission.guard.js';
import { RateLimit, RateLimitGuard } from '../traffic/rate-limit.guard.js';
import { HoldsService, type HoldView } from './holds.service.js';

@Controller('holds')
export class HoldsController {
  constructor(private readonly holds: HoldsService) {}

  /** Reserves the whole package with a TTL and locks its price. */
  @Post()
  @RateLimit('write')
  @UseGuards(RateLimitGuard, QueueAdmissionGuard)
  @Idempotent('holds.create')
  create(
    @CurrentCustomer() customer: Customer,
    @Body(new ZodValidationPipe(packageRequestSchema)) body: PackageRequest,
  ): Promise<HoldView> {
    return this.holds.create(customer, body);
  }

  @Get(':holdId')
  get(
    @CurrentCustomer() customer: Customer,
    @Param('holdId', new ParseUUIDPipe()) holdId: string,
  ): Promise<HoldView> {
    return this.holds.get(customer.id, holdId);
  }

  @Delete(':holdId')
  release(
    @CurrentCustomer() customer: Customer,
    @Param('holdId', new ParseUUIDPipe()) holdId: string,
  ): Promise<HoldView> {
    return this.holds.release(customer.id, holdId);
  }
}
