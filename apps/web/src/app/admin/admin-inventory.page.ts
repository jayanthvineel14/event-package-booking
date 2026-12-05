import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../core/api.service';
import { toApiError } from '../core/api-error';
import type {
  AdminInventory,
  InventoryRow,
  MarketingExport,
  MarketingSegment,
  WaitingRoomSettings,
} from '../core/api.types';
import { CalendarDatePipe } from '../core/formatting';

type KindFilter = 'ALL' | InventoryRow['kind'];

export const SEGMENTS: { value: MarketingSegment; label: string }[] = [
  { value: 'ABANDONED_HOLD', label: 'Abandoned holds' },
  { value: 'HOTEL_UPSELL', label: 'Pass holders without a hotel' },
  { value: 'LOYALTY_PRESALE', label: 'Loyalty pre-sale invitations' },
];

@Component({
  selector: 'app-admin-inventory',
  imports: [FormsModule, CalendarDatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-inventory.page.html',
  styleUrl: './admin-inventory.page.css',
})
export class AdminInventoryPage {
  private readonly api = inject(ApiService);
  protected readonly segments = SEGMENTS;

  protected readonly inventory = signal<AdminInventory | null>(null);
  protected readonly waitingRoom = signal<WaitingRoomSettings | null>(null);
  protected readonly exports = signal<MarketingExport[]>([]);
  protected readonly filter = signal<KindFilter>('ALL');
  protected readonly editing = signal<string | null>(null);
  protected readonly draftCapacity = signal(0);
  protected readonly message = signal('');
  protected readonly error = signal('');
  protected readonly roomEnabled = signal(false);
  protected readonly roomCapacity = signal(200);
  protected readonly segment = signal<MarketingSegment>('ABANDONED_HOLD');
  protected readonly channel = signal<'EMAIL' | 'ADS'>('EMAIL');

  protected readonly rows = computed(() => {
    const rows = this.inventory()?.rows ?? [];
    const filter = this.filter();
    return filter === 'ALL' ? rows : rows.filter((row) => row.kind === filter);
  });
  protected readonly holdSummary = computed(
    () =>
      Object.entries(this.inventory()?.holdsByStatus ?? {})
        .map(([status, count]) => `${status.toLowerCase()} ${count}`)
        .join(', ') || 'none',
  );

  constructor() {
    void this.load();
  }

  protected percent(part: number, row: InventoryRow): number {
    return row.capacity === 0 ? 0 : Math.round((part / row.capacity) * 100);
  }

  protected startEdit(row: InventoryRow): void {
    this.editing.set(row.sku);
    this.draftCapacity.set(row.capacity);
    this.message.set('');
    this.error.set('');
  }

  protected async saveCapacity(row: InventoryRow): Promise<void> {
    try {
      await firstValueFrom(this.api.setCapacity(row.sku, Number(this.draftCapacity())));
      this.editing.set(null);
      this.message.set(`Capacity for ${row.label} set to ${this.draftCapacity()}.`);
      await this.load();
    } catch (error) {
      this.error.set(toApiError(error).message);
    }
  }

  protected async saveWaitingRoom(): Promise<void> {
    const eventId = this.inventory()?.event.id;
    if (!eventId) {
      return;
    }
    try {
      this.waitingRoom.set(
        await firstValueFrom(
          this.api.configureWaitingRoom(eventId, {
            enabled: this.roomEnabled(),
            capacity: Number(this.roomCapacity()),
          }),
        ),
      );
      this.message.set(this.roomEnabled() ? 'Waiting room is on.' : 'Waiting room is off.');
    } catch (error) {
      this.error.set(toApiError(error).message);
    }
  }

  protected async createExport(): Promise<void> {
    const eventId = this.inventory()?.event.id;
    if (!eventId) {
      return;
    }
    try {
      const created = await firstValueFrom(
        this.api.createMarketingExport(eventId, this.segment(), this.channel()),
      );
      this.message.set(
        `Export created with ${created.rowCount} ${created.rowCount === 1 ? 'row' : 'rows'}.`,
      );
      this.exports.set(await firstValueFrom(this.api.marketingExports(eventId)));
    } catch (error) {
      this.error.set(toApiError(error).message);
    }
  }

  protected async download(item: MarketingExport): Promise<void> {
    try {
      const blob = await firstValueFrom(this.api.downloadMarketingExport(item.id));
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${item.segment.toLowerCase()}-${item.channel.toLowerCase()}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      this.error.set(toApiError(error).message);
    }
  }

  protected segmentLabel(value: MarketingSegment): string {
    return SEGMENTS.find((segment) => segment.value === value)?.label ?? value;
  }

  protected async load(): Promise<void> {
    try {
      const events = await firstValueFrom(this.api.events());
      const event = events[0];
      if (!event) {
        this.error.set('No events found.');
        return;
      }
      const [inventory, room, exports] = await Promise.all([
        firstValueFrom(this.api.adminInventory(event.id)),
        firstValueFrom(this.api.waitingRoom(event.id)),
        firstValueFrom(this.api.marketingExports(event.id)),
      ]);
      this.inventory.set(inventory);
      this.waitingRoom.set(room);
      this.roomEnabled.set(room.enabled);
      this.roomCapacity.set(room.capacity);
      this.exports.set(exports);
    } catch (error) {
      this.error.set(toApiError(error).message);
    }
  }
}
