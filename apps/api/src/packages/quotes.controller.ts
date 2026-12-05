import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { CurrentCustomer } from '../auth/auth.decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { Customer } from '../customers/customers.repository.js';
import { RateLimit, RateLimitGuard } from '../traffic/rate-limit.guard.js';
import { packageRequestSchema, type PackageRequest } from './package.types.js';
import { QuotesService, type QuoteView } from './quotes.service.js';

@Controller('quotes')
export class QuotesController {
  constructor(private readonly quotes: QuotesService) {}

  @Post()
  @HttpCode(200)
  @RateLimit('default')
  @UseGuards(RateLimitGuard)
  quote(
    @CurrentCustomer() customer: Customer,
    @Body(new ZodValidationPipe(packageRequestSchema)) body: PackageRequest,
  ): Promise<QuoteView> {
    return this.quotes.quote(customer, body);
  }
}
