import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AdminOnly, CurrentCustomer } from '../auth/auth.decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { Customer } from '../customers/customers.repository.js';
import { EXPORT_CHANNELS, MARKETING_SEGMENTS } from './export-rows.js';
import { MarketingService, type ExportSummary } from './marketing.service.js';

const exportSchema = z
  .object({
    eventId: z.string().min(1),
    segment: z.enum(MARKETING_SEGMENTS),
    channel: z.enum(EXPORT_CHANNELS),
    lookbackDays: z.number().int().min(1).max(365).default(30),
  })
  .strict();

const listSchema = z.object({ eventId: z.string().min(1) });

@AdminOnly()
@Controller('admin/marketing/exports')
export class MarketingController {
  constructor(private readonly marketing: MarketingService) {}

  @Post()
  create(
    @CurrentCustomer() admin: Customer,
    @Body(new ZodValidationPipe(exportSchema)) body: z.output<typeof exportSchema>,
  ): Promise<ExportSummary> {
    return this.marketing.createExport(admin.id, body);
  }

  @Get()
  list(
    @Query(new ZodValidationPipe(listSchema)) query: z.output<typeof listSchema>,
  ): Promise<ExportSummary[]> {
    return this.marketing.list(query.eventId);
  }

  @Get(':exportId/download')
  @Header('content-type', 'text/csv; charset=utf-8')
  @Header('cache-control', 'no-store')
  async download(
    @Param('exportId', new ParseUUIDPipe()) exportId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    const file = await this.marketing.download(exportId);
    response.setHeader('content-disposition', `attachment; filename="${file.filename}"`);
    return file.content;
  }
}
