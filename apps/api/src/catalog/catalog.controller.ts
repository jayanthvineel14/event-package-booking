import { Controller, Get, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../auth/auth.decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { isoDateSchema } from '../packages/package.types.js';
import { CatalogService } from './catalog.service.js';

const staySchema = z.object({ checkIn: isoDateSchema, checkOut: isoDateSchema });

@Public()
@Controller('events')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  list() {
    return this.catalog.listEvents();
  }

  @Get(':eventId')
  detail(@Param('eventId') eventId: string) {
    return this.catalog.eventDetail(eventId);
  }

  @Get(':eventId/hotel-availability')
  hotel(
    @Param('eventId') eventId: string,
    @Query(new ZodValidationPipe(staySchema)) stay: z.output<typeof staySchema>,
  ) {
    return this.catalog.hotelAvailability(eventId, stay.checkIn, stay.checkOut);
  }
}
