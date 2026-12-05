import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { CurrentCustomer } from '../auth/auth.decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { Customer } from '../customers/customers.repository.js';
import { Idempotent } from '../idempotency/idempotency.interceptor.js';
import { RateLimit, RateLimitGuard } from '../traffic/rate-limit.guard.js';
import { BookingsService, type BookingView } from './bookings.service.js';

const checkoutSchema = z
  .object({
    holdId: z.uuid(),
    paymentToken: z
      .string()
      .regex(/^tok_[A-Za-z0-9_]{1,60}$/, 'Use a payment token from the payment form'),
  })
  .strict();

@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  /** Pays for a hold. Returns 201 with the booking whether it was CONFIRMED or FAILED. */
  @Post()
  @RateLimit('write')
  @UseGuards(RateLimitGuard)
  @Idempotent('bookings.create')
  checkout(
    @CurrentCustomer() customer: Customer,
    @Body(new ZodValidationPipe(checkoutSchema)) body: z.output<typeof checkoutSchema>,
  ): Promise<BookingView> {
    return this.bookings.checkout(customer, body.holdId, body.paymentToken);
  }

  @Get(':bookingId')
  get(
    @CurrentCustomer() customer: Customer,
    @Param('bookingId', new ParseUUIDPipe()) bookingId: string,
  ): Promise<BookingView> {
    return this.bookings.get(customer.id, bookingId);
  }
}
