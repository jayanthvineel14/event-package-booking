import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { toApiError } from '../../core/api-error';
import { MoneyPipe } from '../../core/formatting';
import { newIdempotencyKey } from '../../core/idempotency';
import { PriceBreakdown } from '../../shared/price-breakdown';
import { PackageBuilderStore } from '../package-builder.store';

const TEST_CARDS = [
  { token: 'tok_visa', label: 'Test card that is approved' },
  { token: 'tok_declined', label: 'Test card that is declined' },
] as const;

@Component({
  selector: 'app-payment-step',
  imports: [MoneyPipe, PriceBreakdown],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 data-step-heading tabindex="-1">Pay for your package</h2>
    @if (store.hold(); as hold) {
      <p>Your selections are reserved at this price until the hold expires.</p>
      <app-price-breakdown [price]="hold.price" />

      <fieldset class="cards">
        <legend>Payment method</legend>
        <ul class="choices">
          @for (card of cards; track card.token) {
            <li>
              <label class="choice">
                <input
                  type="radio"
                  name="card"
                  [value]="card.token"
                  [checked]="card.token === paymentToken()"
                  (change)="paymentToken.set(card.token)"
                />
                <span class="choice__title">{{ card.label }}</span>
                <span></span>
              </label>
            </li>
          }
        </ul>
        <p class="field__hint">This demo uses a mock payment provider. No real card is charged.</p>
      </fieldset>

      @if (message(); as text) {
        <div class="alert" role="alert">
          <p>{{ text }}</p>
          @if (needsRestart()) {
            <button type="button" class="button" (click)="store.startOver()">
              Check availability again
            </button>
          }
        </div>
      }

      <div class="actions">
        <button
          type="button"
          class="button button--quiet"
          [disabled]="paying()"
          (click)="changePackage()"
        >
          Release hold and change package
        </button>
        <div class="actions__forward">
          <button
            type="button"
            class="button button--primary"
            [disabled]="paying() || expired() || needsRestart()"
            (click)="pay()"
          >
            {{ paying() ? 'Paying…' : 'Pay ' + (hold.price.totalCents | money) }}
          </button>
        </div>
      </div>
    }
  `,
  styles: `
    .cards {
      margin-top: var(--space-5);
    }
    .cards legend {
      font-weight: 600;
      margin-bottom: var(--space-2);
    }
  `,
})
export class PaymentStep {
  /** Set by the page when the hold clock reaches zero. */
  readonly expired = input(false);
  protected readonly store = inject(PackageBuilderStore);
  private readonly api = inject(ApiService);
  protected readonly cards = TEST_CARDS;
  protected readonly paymentToken = signal<string>('tok_visa');
  protected readonly paying = signal(false);
  protected readonly message = signal('');
  protected readonly needsRestart = signal(false);
  private attempt: { token: string; key: string } | null = null;

  /** Pays for the hold. A retry after a network failure reuses the same Idempotency-Key. */
  protected async pay(): Promise<void> {
    const hold = this.store.hold();
    if (!hold) {
      return;
    }
    if (!this.attempt || this.attempt.token !== this.paymentToken()) {
      this.attempt = { token: this.paymentToken(), key: newIdempotencyKey() };
    }
    this.paying.set(true);
    this.message.set('');
    try {
      const booking = await firstValueFrom(
        this.api.checkout(hold.id, this.attempt.token, this.attempt.key),
      );
      this.attempt = null;
      if (booking.status === 'CONFIRMED') {
        this.store.booking.set(booking);
        this.store.step.set('done');
        return;
      }
      this.message.set(booking.failure?.message ?? 'The booking could not be completed.');
      // A declined card keeps the hold; any other failure released it.
      this.needsRestart.set(
        booking.failure?.code !== 'PAYMENT_DECLINED' &&
          booking.failure?.code !== 'PAYMENT_UNAVAILABLE',
      );
    } catch (raw) {
      const error = toApiError(raw);
      if (error.status >= 400 && error.status < 500) {
        this.attempt = null;
      }
      this.message.set(error.message);
      this.needsRestart.set(
        ['HOLD_EXPIRED', 'HOLD_RELEASED', 'HOLD_NOT_FOUND'].includes(error.code),
      );
    } finally {
      this.paying.set(false);
    }
  }

  protected async changePackage(): Promise<void> {
    const hold = this.store.hold();
    if (hold) {
      try {
        await firstValueFrom(this.api.releaseHold(hold.id));
      } catch {
        // The hold may already have expired; either way it no longer blocks a new one.
      }
    }
    this.store.hold.set(null);
    this.store.quote.set(null);
    this.store.step.set('passes');
  }
}
