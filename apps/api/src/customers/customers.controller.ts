import { Body, Controller, Get, Put } from '@nestjs/common';
import { z } from 'zod';
import { CurrentCustomer } from '../auth/auth.decorators.js';
import { Clock } from '../common/clock.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { CustomersRepository, type Customer } from './customers.repository.js';

const consentSchema = z.object({
  optIn: z.boolean(),
  source: z.enum(['BOOKING_REVIEW', 'ACCOUNT_SETTINGS']).default('ACCOUNT_SETTINGS'),
});

@Controller('me')
export class CustomersController {
  constructor(
    private readonly customers: CustomersRepository,
    private readonly clock: Clock,
  ) {}

  @Get()
  me(@CurrentCustomer() customer: Customer): Customer {
    return customer;
  }

  /** Marketing consent is opt-in only and changes are logged with their source. */
  @Put('marketing-consent')
  async setConsent(
    @CurrentCustomer() customer: Customer,
    @Body(new ZodValidationPipe(consentSchema)) body: z.output<typeof consentSchema>,
  ): Promise<Customer | null> {
    return this.customers.setMarketingConsent(
      customer.id,
      body.optIn,
      body.source,
      this.clock.now(),
    );
  }
}
