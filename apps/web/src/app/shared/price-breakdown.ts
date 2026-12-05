import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { PriceBreakdown as Breakdown, PriceLine } from '../core/api.types';
import { MoneyPipe } from '../core/formatting';

/** Server-computed price with every line visible: items, bundle saving, fees, taxes, total. */
@Component({
  selector: 'app-price-breakdown',
  imports: [MoneyPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <table class="breakdown">
      <caption class="visually-hidden">
        Price breakdown
      </caption>
      <tbody>
        @for (line of lines(); track $index) {
          <tr [class.breakdown__saving]="line.amountCents < 0">
            <th scope="row">
              {{ line.label }}
              @if (line.unitCents !== null && line.quantity > 1) {
                <span class="muted"
                  >{{ line.quantity }} x {{ line.unitCents | money: price().currency }}</span
                >
              }
            </th>
            <td class="amount">{{ line.amountCents | money: price().currency }}</td>
          </tr>
        }
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">Total</th>
          <td class="amount breakdown__total">
            {{ price().totalCents | money: price().currency }}
          </td>
        </tr>
      </tfoot>
    </table>
  `,
  styles: `
    .breakdown th {
      color: var(--ink);
      font-size: var(--step-0);
      font-weight: 400;
    }
    .breakdown th .muted {
      display: block;
      font-size: var(--step--1);
    }
    .breakdown__saving td {
      color: var(--go);
    }
    .breakdown tfoot th,
    .breakdown .breakdown__total {
      font-family: var(--font-display);
      font-size: var(--step-2);
      font-weight: 700;
      border-bottom: 0;
    }
  `,
})
export class PriceBreakdown {
  readonly price = input.required<Breakdown>();

  protected readonly lines = computed<PriceLine[]>(() => {
    const price = this.price();
    return [...price.items, ...price.discounts, ...price.fees, ...price.taxes];
  });
}
