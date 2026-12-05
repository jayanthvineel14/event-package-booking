import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { CatalogService } from '../catalog/catalog.service.js';
import { DomainError } from '../common/errors.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { isoDateSchema } from '../packages/package.types.js';
import { FlightSupplier, SupplierUnavailableError } from './supplier.types.js';

const searchSchema = z.object({
  eventId: z.string().min(1),
  origin: z
    .string()
    .regex(/^[A-Za-z]{3}$/, 'Use a three-letter airport code')
    .transform((code) => code.toUpperCase()),
  date: isoDateSchema,
  direction: z.enum(['outbound', 'return']),
  passengers: z.coerce.number().int().min(1).max(10),
});

async function fromSupplier<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof SupplierUnavailableError) {
      throw new DomainError(
        502,
        'SUPPLIER_UNAVAILABLE',
        'Flight search is temporarily unavailable.',
      );
    }
    throw error;
  }
}

/** Flight search proxied to the airline supplier, scoped to the event's destination airport. */
@Controller('flights')
export class FlightsController {
  constructor(
    private readonly supplier: FlightSupplier,
    private readonly catalog: CatalogService,
  ) {}

  @Get('airports')
  airports() {
    return fromSupplier(() => this.supplier.airports());
  }

  @Get('search')
  async search(@Query(new ZodValidationPipe(searchSchema)) query: z.output<typeof searchSchema>) {
    const event = await this.catalog.requireEvent(query.eventId);
    const outbound = query.direction === 'outbound';
    return fromSupplier(() =>
      this.supplier.search({
        origin: outbound ? query.origin : event.destinationAirport,
        destination: outbound ? event.destinationAirport : query.origin,
        date: query.date,
        passengers: query.passengers,
      }),
    );
  }
}
