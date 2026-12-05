import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { type ApiError, toApiError } from '../../core/api-error';
import type { QueueStatus } from '../../core/api.types';
import { AuthService } from '../../core/auth.service';
import { CalendarDatePipe, InZonePipe } from '../../core/formatting';
import { newIdempotencyKey } from '../../core/idempotency';
import { PriceBreakdown } from '../../shared/price-breakdown';
import { ViolationList } from '../../shared/violation-list';
import { PackageBuilderStore } from '../package-builder.store';

const QUEUE_CODES = new Set([
  'QUEUE_TOKEN_REQUIRED',
  'QUEUE_NOT_ADMITTED',
  'QUEUE_ADMISSION_EXPIRED',
]);
const QUEUE_POLL_MS = 5_000;

@Component({
  selector: 'app-review-step',
  imports: [PriceBreakdown, ViolationList, CalendarDatePipe, InZonePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './review-step.html',
  styles: `
    .summary {
      display: grid;
      grid-template-columns: minmax(7rem, max-content) 1fr;
      gap: var(--space-2) var(--space-5);
      margin: 0 0 var(--space-5);
    }
    .summary dt {
      font-weight: 600;
    }
    .summary dd {
      margin: 0;
    }
    .consent {
      display: flex;
      gap: var(--space-3);
      align-items: flex-start;
      max-width: var(--measure);
      margin: var(--space-5) 0 0;
    }
    .consent input {
      width: 1.25rem;
      height: 1.25rem;
      margin-top: 0.2rem;
      accent-color: var(--night);
    }
  `,
})
export class ReviewStep {
  protected readonly store = inject(PackageBuilderStore);
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);

  protected readonly quoting = signal(true);
  protected readonly holding = signal(false);
  protected readonly error = signal<ApiError | null>(null);
  protected readonly queue = signal<QueueStatus | null>(null);
  private holdAttempt: { payload: string; key: string } | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly holdMinutes = computed(() =>
    Math.round((this.store.detail()?.rules.holdTtlSeconds ?? 600) / 60),
  );
  protected readonly addOnLines = computed(() =>
    (this.store.detail()?.addOns ?? [])
      .filter((addOn) => (this.store.addOns()[addOn.id] ?? 0) > 0)
      .map((addOn) => `${this.store.addOns()[addOn.id]} x ${addOn.name}`),
  );
  protected readonly travellerNames = computed(() =>
    this.store
      .travellers()
      .map((traveller) => `${traveller.firstName} ${traveller.lastName}`.trim())
      .join(', '),
  );
  protected readonly canHold = computed(
    () =>
      this.store.quote()?.valid === true && !this.holding() && this.queue()?.status !== 'WAITING',
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopPolling());
    void this.refreshQuote();
  }

  protected async refreshQuote(): Promise<void> {
    const request = this.store.request();
    if (!request) {
      return;
    }
    this.quoting.set(true);
    this.error.set(null);
    try {
      this.store.quote.set(await firstValueFrom(this.api.quote(request)));
    } catch (error) {
      this.error.set(toApiError(error));
    } finally {
      this.quoting.set(false);
    }
  }

  protected setConsent(event: Event): void {
    this.store.marketingOptIn.set((event.target as HTMLInputElement).checked);
  }

  /** Reserves the package. A retry of the same package reuses its Idempotency-Key. */
  protected async hold(): Promise<void> {
    const request = this.store.request();
    if (!request) {
      return;
    }
    const payload = JSON.stringify(request);
    if (!this.holdAttempt || this.holdAttempt.payload !== payload) {
      this.holdAttempt = { payload, key: newIdempotencyKey() };
    }
    this.holding.set(true);
    this.error.set(null);
    try {
      const hold = await firstValueFrom(
        this.api.createHold(request, this.holdAttempt.key, this.queue()?.queueToken),
      );
      this.holdAttempt = null;
      this.stopPolling();
      if (this.store.marketingOptIn()) {
        await this.recordConsent();
      }
      this.store.hold.set(hold);
      this.store.step.set('pay');
    } catch (raw) {
      const error = toApiError(raw);
      if (QUEUE_CODES.has(error.code)) {
        await this.joinQueue();
        return;
      }
      if (error.status >= 400 && error.status < 500) {
        // A definitive answer: the next attempt is a new request with a new key.
        this.holdAttempt = null;
      }
      this.error.set(error);
    } finally {
      this.holding.set(false);
    }
  }

  protected async releaseEarlierHold(holdId: string): Promise<void> {
    try {
      await firstValueFrom(this.api.releaseHold(holdId));
      await this.hold();
    } catch (error) {
      this.error.set(toApiError(error));
    }
  }

  protected earlierHoldId(): string | null {
    const id = this.error()?.details['holdId'];
    return typeof id === 'string' ? id : null;
  }

  private async joinQueue(): Promise<void> {
    const eventId = this.store.event()?.id;
    if (!eventId) {
      return;
    }
    try {
      const status = await firstValueFrom(this.api.joinQueue(eventId));
      this.queue.set(status);
      if (status.status === 'ADMITTED') {
        await this.hold();
      } else {
        this.schedulePoll(eventId);
      }
    } catch (error) {
      this.error.set(toApiError(error));
    }
  }

  private schedulePoll(eventId: string): void {
    this.stopPolling();
    this.pollTimer = setTimeout(() => void this.poll(eventId), QUEUE_POLL_MS);
  }

  private async poll(eventId: string): Promise<void> {
    try {
      const status = await firstValueFrom(this.api.queueStatus(eventId));
      this.queue.set(status);
      if (status.status === 'ADMITTED') {
        await this.hold();
        return;
      }
      if (status.status === 'EXPIRED' || status.status === 'NOT_JOINED') {
        await this.joinQueue();
        return;
      }
    } catch {
      // Keep waiting; the next poll will try again.
    }
    this.schedulePoll(eventId);
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async recordConsent(): Promise<void> {
    try {
      this.auth.updateCustomer(await firstValueFrom(this.api.setMarketingConsent(true)));
    } catch {
      // Consent is optional; a failure here must not block the booking.
    }
  }
}
