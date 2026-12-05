import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AdminController } from './admin/admin.controller.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthGuard } from './auth/auth.guard.js';
import { BookingParticipantsService } from './bookings/booking-participants.js';
import { BookingsController } from './bookings/bookings.controller.js';
import { BookingsRepository } from './bookings/bookings.repository.js';
import { BookingsService } from './bookings/bookings.service.js';
import { BookingSaga, type SagaOptions } from './bookings/saga/booking-saga.js';
import { CatalogController } from './catalog/catalog.controller.js';
import { CatalogRepository } from './catalog/catalog.repository.js';
import { CatalogService } from './catalog/catalog.service.js';
import { Clock, SystemClock } from './common/clock.js';
import { ApiExceptionFilter } from './common/http-exception.filter.js';
import { AppConfig } from './config/app-config.js';
import { CustomersController } from './customers/customers.controller.js';
import { CustomersRepository } from './customers/customers.repository.js';
import { Database } from './database/database.js';
import { EligibilityService } from './eligibility/eligibility.service.js';
import { HealthController } from './health/health.controller.js';
import { HoldsController } from './holds/holds.controller.js';
import { HoldsRepository } from './holds/holds.repository.js';
import { HoldsService } from './holds/holds.service.js';
import { IdempotencyInterceptor } from './idempotency/idempotency.interceptor.js';
import { IdempotencyRepository } from './idempotency/idempotency.repository.js';
import { InventoryRepository } from './inventory/inventory.repository.js';
import { MarketingController } from './marketing/marketing.controller.js';
import { MarketingService } from './marketing/marketing.service.js';
import { SegmentsRepository } from './marketing/segments.repository.js';
import { EventPublisher, WebhookEventPublisher } from './outbox/event-publisher.js';
import { OutboxPublisherService } from './outbox/outbox-publisher.service.js';
import { OutboxRepository } from './outbox/outbox.repository.js';
import { PackageEvaluator } from './packages/package-evaluator.js';
import { QuotesController } from './packages/quotes.controller.js';
import { QuotesService } from './packages/quotes.service.js';
import { FlightsController } from './suppliers/flights.controller.js';
import { HttpFlightSupplier } from './suppliers/http-flight-supplier.js';
import { HttpPaymentGateway } from './suppliers/http-payment-gateway.js';
import { FlightSupplier, PaymentGateway } from './suppliers/supplier.types.js';
import { QueueAdmissionGuard } from './traffic/queue-admission.guard.js';
import { RateLimitGuard } from './traffic/rate-limit.guard.js';
import { RateLimiter } from './traffic/rate-limiter.js';
import { WaitingRoomController } from './traffic/waiting-room.controller.js';
import { WaitingRoomService } from './traffic/waiting-room.service.js';
import { BackgroundWorkers } from './workers/background-workers.js';
import { StartupTasks } from './workers/startup-tasks.js';

/** Injection token for saga retry settings; tests shorten the backoff. */
export const SAGA_OPTIONS = 'SAGA_OPTIONS';

@Module({
  controllers: [
    HealthController,
    AuthController,
    CustomersController,
    CatalogController,
    FlightsController,
    QuotesController,
    HoldsController,
    BookingsController,
    WaitingRoomController,
    AdminController,
    MarketingController,
  ],
  providers: [
    { provide: AppConfig, useFactory: () => AppConfig.fromEnv(process.env) },
    { provide: Clock, useClass: SystemClock },
    { provide: FlightSupplier, useClass: HttpFlightSupplier },
    { provide: PaymentGateway, useClass: HttpPaymentGateway },
    { provide: EventPublisher, useClass: WebhookEventPublisher },
    { provide: SAGA_OPTIONS, useValue: {} satisfies Partial<SagaOptions> },
    {
      provide: BookingSaga,
      inject: [BookingsRepository, BookingParticipantsService, Clock, SAGA_OPTIONS],
      useFactory: (
        store: BookingsRepository,
        participants: BookingParticipantsService,
        clock: Clock,
        options: Partial<SagaOptions>,
      ) => new BookingSaga(store, participants, clock, options),
    },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
    Database,
    StartupTasks,
    BackgroundWorkers,
    CatalogRepository,
    CatalogService,
    CustomersRepository,
    EligibilityService,
    PackageEvaluator,
    QuotesService,
    InventoryRepository,
    HoldsRepository,
    HoldsService,
    BookingsRepository,
    BookingParticipantsService,
    BookingsService,
    OutboxRepository,
    OutboxPublisherService,
    IdempotencyRepository,
    IdempotencyInterceptor,
    RateLimiter,
    RateLimitGuard,
    WaitingRoomService,
    QueueAdmissionGuard,
    SegmentsRepository,
    MarketingService,
  ],
})
export class AppModule {}
