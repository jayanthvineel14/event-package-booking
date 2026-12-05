import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AppConfig } from '../config/app-config.js';
import { Clock } from '../common/clock.js';
import { DomainError } from '../common/errors.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { CustomersRepository } from '../customers/customers.repository.js';
import { RateLimit, RateLimitGuard } from '../traffic/rate-limit.guard.js';
import { Public } from './auth.decorators.js';
import { ACCESS_TOKEN_TYPE } from './auth.guard.js';
import { signToken } from './signed-token.js';

const TOKEN_TTL_SECONDS = 8 * 60 * 60;
const demoLoginSchema = z.object({ email: z.email() });

/**
 * Demo sign-in for seeded accounts. In production this is replaced by the client's identity
 * provider; the rest of the API only depends on the bearer token and the customer record.
 */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly customers: CustomersRepository,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  @Public()
  @Get('demo-accounts')
  async demoAccounts() {
    this.assertDemoEnabled();
    const accounts = await this.customers.demoAccounts();
    return accounts.map(({ email, fullName, loyaltyTier, role }) => ({
      email,
      fullName,
      loyaltyTier,
      role,
    }));
  }

  @Public()
  @Post('demo-login')
  @HttpCode(200)
  @RateLimit('default')
  @UseGuards(RateLimitGuard)
  async demoLogin(
    @Body(new ZodValidationPipe(demoLoginSchema)) body: z.output<typeof demoLoginSchema>,
  ) {
    this.assertDemoEnabled();
    const customer = await this.customers.findDemoAccount(body.email);
    if (!customer) {
      throw new DomainError(401, 'UNAUTHENTICATED', 'No demo account uses that email address.');
    }
    const expiresAt = Math.floor(this.clock.now().getTime() / 1000) + TOKEN_TTL_SECONDS;
    const token = signToken(
      { typ: ACCESS_TOKEN_TYPE, sub: customer.id, exp: expiresAt },
      this.config.tokenSecret,
    );
    return { token, expiresAt: new Date(expiresAt * 1000).toISOString(), customer };
  }

  private assertDemoEnabled(): void {
    if (!this.config.demoLoginEnabled) {
      throw new DomainError(404, 'NOT_FOUND', 'Demo sign-in is disabled.');
    }
  }
}
