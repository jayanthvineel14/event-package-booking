import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppConfig } from '../config/app-config.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { Clock } from '../common/clock.js';
import { addSeconds } from '../common/dates.js';
import { DomainError } from '../common/errors.js';
import { sha256Hex } from '../common/stable-json.js';
import { Database } from '../database/database.js';
import { OutboxRepository } from '../outbox/outbox.repository.js';
import {
  EXPORT_COLUMNS,
  toCsv,
  toExportRows,
  type ExportChannel,
  type MarketingSegment,
} from './export-rows.js';
import { SegmentsRepository } from './segments.repository.js';

export interface ExportSummary {
  id: string;
  eventId: string;
  segment: MarketingSegment;
  channel: ExportChannel;
  rowCount: number;
  sha256: string;
  columns: readonly string[];
  createdAt: Date;
}

const SUMMARY_COLUMNS = `id, event_id AS "eventId", segment, channel, row_count AS "rowCount", sha256,
  created_at AS "createdAt"`;

/**
 * Builds consent-only, PII-minimised audience files for the marketing team and announces each
 * one on the outbox. The event carries a reference to the file, never the rows themselves.
 */
@Injectable()
export class MarketingService {
  constructor(
    private readonly db: Database,
    private readonly segments: SegmentsRepository,
    private readonly outbox: OutboxRepository,
    private readonly catalog: CatalogService,
    private readonly config: AppConfig,
    private readonly clock: Clock,
  ) {}

  async createExport(
    adminId: string,
    request: {
      eventId: string;
      segment: MarketingSegment;
      channel: ExportChannel;
      lookbackDays: number;
    },
  ): Promise<ExportSummary> {
    const event = await this.catalog.requireEvent(request.eventId);
    const now = this.clock.now();
    const since = addSeconds(now, -request.lookbackDays * 86_400);
    const members = await this.segments.members(request.segment, event.id, now, since);
    const columns = EXPORT_COLUMNS[request.channel];
    const content = toCsv(
      columns,
      toExportRows(members, request.segment, request.channel, this.config.marketingPseudonymKey),
    );
    const summary: ExportSummary = {
      id: randomUUID(),
      eventId: event.id,
      segment: request.segment,
      channel: request.channel,
      rowCount: members.length,
      sha256: sha256Hex(content),
      columns,
      createdAt: now,
    };
    await this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO marketing_exports (id, event_id, segment, channel, row_count, sha256, content, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          summary.id,
          summary.eventId,
          summary.segment,
          summary.channel,
          summary.rowCount,
          summary.sha256,
          content,
          adminId,
          now,
        ],
      );
      await this.outbox.enqueue(
        client,
        [
          {
            topic: 'marketing.export_created',
            aggregateId: summary.id,
            payload: {
              exportId: summary.id,
              eventId: summary.eventId,
              segment: summary.segment,
              channel: summary.channel,
              rowCount: summary.rowCount,
              sha256: summary.sha256,
              downloadPath: `/api/admin/marketing/exports/${summary.id}/download`,
            },
          },
        ],
        now,
      );
    });
    return summary;
  }

  async list(eventId: string): Promise<ExportSummary[]> {
    const { rows } = await this.db.query<Omit<ExportSummary, 'columns'>>(
      `SELECT ${SUMMARY_COLUMNS} FROM marketing_exports WHERE event_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [eventId],
    );
    return rows.map((row) => ({ ...row, columns: EXPORT_COLUMNS[row.channel] }));
  }

  async download(exportId: string): Promise<{ filename: string; content: string }> {
    const { rows } = await this.db.query<{
      segment: string;
      channel: string;
      createdAt: Date;
      content: string;
    }>(
      `SELECT segment, channel, created_at AS "createdAt", content FROM marketing_exports WHERE id = $1`,
      [exportId],
    );
    const row = rows[0];
    if (!row) {
      throw new DomainError(404, 'NOT_FOUND', 'Export not found.');
    }
    const stamp = row.createdAt.toISOString().slice(0, 19).replace(/[-:T]/g, '');
    return {
      filename: `${row.segment.toLowerCase()}-${row.channel.toLowerCase()}-${stamp}.csv`,
      content: row.content,
    };
  }
}
