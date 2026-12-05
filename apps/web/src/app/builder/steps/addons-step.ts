import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import type { AddOn } from '../../core/api.types';
import { MoneyPipe } from '../../core/formatting';
import { PackageBuilderStore } from '../package-builder.store';

@Component({
  selector: 'app-addons-step',
  imports: [MoneyPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 data-step-heading tabindex="-1">Resort extras</h2>
    <p>
      Optional. Per-person extras can be booked for up to {{ store.partySize() }} people in your
      party.
    </p>
    <ul class="choices">
      @for (addOn of store.detail()?.addOns ?? []; track addOn.id) {
        <li class="choice extra">
          <span></span>
          <span>
            <label class="choice__title" [for]="'qty-' + addOn.id">{{ addOn.name }}</label>
            <br />
            <span class="choice__meta" [id]="'hint-' + addOn.id">
              {{ addOn.description }}
              {{ addOn.unit === 'PER_PERSON' ? 'Priced per person.' : 'Priced per booking.' }}
              @if (addOn.available < limit(addOn)) {
                Only {{ addOn.available }} left.
              }
            </span>
          </span>
          <span class="extra__controls">
            <span class="choice__price">{{ addOn.priceCents | money }}</span>
            <select
              [id]="'qty-' + addOn.id"
              [attr.aria-describedby]="'hint-' + addOn.id"
              [value]="store.addOns()[addOn.id] ?? 0"
              (change)="set(addOn, $event)"
            >
              @for (quantity of quantities(addOn); track quantity) {
                <option [value]="quantity">{{ quantity === 0 ? 'None' : quantity }}</option>
              }
            </select>
          </span>
        </li>
      }
    </ul>
    <div class="actions">
      <button type="button" class="button" (click)="store.goBack()">Back</button>
      <div class="actions__forward">
        <button type="button" class="button button--primary" (click)="store.goNext()">
          Continue to travellers
        </button>
      </div>
    </div>
  `,
  styles: `
    .extra {
      cursor: default;
    }
    .extra__controls {
      display: grid;
      gap: var(--space-2);
      justify-items: end;
    }
    select {
      min-height: 2.5rem;
      min-width: 5.5rem;
      border: 1px solid #8f95a6;
      border-radius: var(--radius);
      font: inherit;
      background: var(--surface);
    }
  `,
})
export class AddOnsStep {
  protected readonly store = inject(PackageBuilderStore);

  protected limit(addOn: AddOn): number {
    return addOn.unit === 'PER_PERSON'
      ? Math.min(addOn.maxQuantity, this.store.partySize())
      : addOn.maxQuantity;
  }

  protected quantities(addOn: AddOn): number[] {
    const max = Math.min(this.limit(addOn), addOn.available);
    return Array.from({ length: max + 1 }, (_, quantity) => quantity);
  }

  protected set(addOn: AddOn, event: Event): void {
    this.store.setAddOnQuantity(addOn.id, Number((event.target as HTMLSelectElement).value));
  }
}
