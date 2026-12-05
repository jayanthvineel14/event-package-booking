import { Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentCustomer } from '../auth/auth.decorators.js';
import { CatalogService } from '../catalog/catalog.service.js';
import type { Customer } from '../customers/customers.repository.js';
import { RateLimit, RateLimitGuard } from './rate-limit.guard.js';
import { WaitingRoomService, type QueueStatus } from './waiting-room.service.js';

@Controller('events/:eventId/queue')
export class WaitingRoomController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly waitingRoom: WaitingRoomService,
  ) {}

  /** Joining is idempotent: a shopper keeps their place if they join again. */
  @Post()
  @HttpCode(200)
  @RateLimit('write')
  @UseGuards(RateLimitGuard)
  async join(
    @Param('eventId') eventId: string,
    @CurrentCustomer() customer: Customer,
  ): Promise<QueueStatus> {
    const event = await this.catalog.requireEvent(eventId);
    return this.waitingRoom.join(event, customer.id);
  }

  @Get()
  @UseGuards(RateLimitGuard)
  async status(
    @Param('eventId') eventId: string,
    @CurrentCustomer() customer: Customer,
  ): Promise<QueueStatus> {
    const event = await this.catalog.requireEvent(eventId);
    return this.waitingRoom.status(event, customer.id);
  }
}
