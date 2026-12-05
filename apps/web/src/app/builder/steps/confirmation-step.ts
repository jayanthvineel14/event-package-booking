import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MoneyPipe } from '../../core/formatting';
import { PackageBuilderStore } from '../package-builder.store';

@Component({
  selector: 'app-confirmation-step',
  imports: [MoneyPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (store.booking(); as booking) {
      <h2 data-step-heading tabindex="-1">You're going to the race</h2>
      <div class="success" role="status">
        <p>
          Booking <strong>{{ booking.reference }}</strong> is confirmed and
          {{ booking.amountCents | money: booking.currency }} has been charged.
        </p>
      </div>
      <dl class="facts">
        <dt>Booking reference</dt>
        <dd class="reference">{{ booking.reference }}</dd>
        @if (booking.flightRecordLocator) {
          <dt>Airline confirmation</dt>
          <dd class="reference">{{ booking.flightRecordLocator }}</dd>
        }
        <dt>Passes</dt>
        <dd>Ticket issuance has started. Each pass is issued to its traveller by name.</dd>
      </dl>
      <a class="button" href="/book">Book another package</a>
    }
  `,
  styles: `
    .facts {
      display: grid;
      grid-template-columns: minmax(9rem, max-content) 1fr;
      gap: var(--space-2) var(--space-5);
      margin: 0 0 var(--space-6);
    }
    .facts dt {
      font-weight: 600;
    }
    .facts dd {
      margin: 0;
    }
    .reference {
      font-family: var(--font-display);
      font-size: var(--step-2);
      font-weight: 700;
      letter-spacing: 0.04em;
    }
  `,
})
export class ConfirmationStep {
  protected readonly store = inject(PackageBuilderStore);
}
