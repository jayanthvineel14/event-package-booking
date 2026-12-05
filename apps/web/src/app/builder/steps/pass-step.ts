import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import type { PassProduct } from '../../core/api.types';
import { formatDate, formatInZone, MoneyPipe } from '../../core/formatting';
import { PackageBuilderStore } from '../package-builder.store';

const PARTY_SIZES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

@Component({
  selector: 'app-pass-step',
  imports: [MoneyPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 data-step-heading tabindex="-1">Choose your passes</h2>
    @if (saleStatus(); as status) {
      <p class="notice">{{ status }}</p>
    }

    <div class="field party">
      <label for="party-size">How many people are going?</label>
      <select id="party-size" [value]="store.partySize()" (change)="setParty($event)">
        @for (size of partySizes; track size) {
          <option [value]="size" [selected]="size === store.partySize()">
            {{ size }} {{ size === 1 ? 'person' : 'people' }}
          </option>
        }
      </select>
      <span class="field__hint">Everyone needs the same pass. You'll add their details later.</span>
    </div>

    <div class="field offer">
      <label for="offer-code">Offer code <span class="muted">(optional)</span></label>
      <input
        id="offer-code"
        autocomplete="off"
        [value]="store.offerCode()"
        (input)="setOfferCode($event)"
        aria-describedby="offer-code-hint"
      />
      <span id="offer-code-hint" class="field__hint"
        >Partner codes unlock the pre-sale before general sale opens.</span
      >
    </div>

    @if (error()) {
      <p class="field__error" role="alert">{{ error() }}</p>
    }

    @for (group of groups(); track group.tier.code) {
      <fieldset class="tier">
        <legend>
          <span class="tier__name">{{ group.tier.name }}</span>
          @if (group.tier.minAge) {
            <span class="tag">{{ group.tier.minAge }}+</span>
          }
        </legend>
        <p class="tier__description">
          {{ group.tier.description }} Limit {{ group.tier.perCustomerLimit }} per customer.
        </p>
        <ul class="choices">
          @for (product of group.products; track product.id) {
            <li>
              <label class="choice">
                <input
                  type="radio"
                  name="pass"
                  [value]="product.id"
                  [checked]="product.id === store.passProductId()"
                  [disabled]="product.available < store.partySize()"
                  (change)="choose(product)"
                />
                <span>
                  <span class="choice__title">{{ product.name }}</span>
                  <br />
                  <span class="choice__meta">
                    {{ days(product) }}
                    @if (product.available < 50) {
                      <span class="stock">{{
                        product.available === 0 ? 'Sold out' : product.available + ' left'
                      }}</span>
                    }
                  </span>
                </span>
                <span class="choice__price"
                  >{{ product.priceCents | money }}<span class="per"> each</span></span
                >
              </label>
            </li>
          }
        </ul>
      </fieldset>
    }

    <div class="actions">
      <span></span>
      <div class="actions__forward">
        <button type="button" class="button button--primary" (click)="continue()">
          Continue to hotel
        </button>
      </div>
    </div>
  `,
  styles: `
    .party {
      max-width: 20rem;
    }
    .tier {
      margin-top: var(--space-5);
    }
    .tier legend {
      display: flex;
      gap: var(--space-3);
      align-items: center;
      font-family: var(--font-display);
      font-size: var(--step-2);
      font-weight: 700;
    }
    .tier__description {
      color: var(--muted);
      margin-bottom: var(--space-3);
    }
    .per {
      display: block;
      font-family: var(--font-body);
      font-size: var(--step--1);
      font-weight: 400;
      color: var(--muted);
    }
    .offer {
      max-width: 24rem;
    }
    .stock {
      margin-left: var(--space-3);
      color: var(--kerb);
      font-weight: 600;
    }
  `,
})
export class PassStep {
  protected readonly store = inject(PackageBuilderStore);
  protected readonly partySizes = PARTY_SIZES;
  protected readonly error = signal('');

  protected readonly groups = computed(() => {
    const detail = this.store.detail();
    if (!detail) {
      return [];
    }
    return detail.passTiers.map((tier) => ({
      tier,
      products: detail.passProducts.filter((product) => product.tier === tier.code),
    }));
  });

  /** Plain-language status of the sale windows, using the browser clock. */
  protected readonly saleStatus = computed(() => {
    const detail = this.store.detail();
    if (!detail) {
      return '';
    }
    const now = Date.now();
    const open = detail.saleWindows.filter(
      (w) => Date.parse(w.startsAt) <= now && (w.endsAt === null || now < Date.parse(w.endsAt)),
    );
    const general = detail.saleWindows.find((w) => w.audience === 'PUBLIC');
    if (open.some((w) => w.audience === 'PUBLIC')) {
      return '';
    }
    const names = open.map((w) => w.name).join(' and ');
    const opens = general
      ? ` General sale opens ${formatInZone(general.startsAt, detail.event.timeZone)}.`
      : '';
    return names
      ? `${names} ${open.length > 1 ? 'are' : 'is'} open now.${opens}`
      : `Sales are not open yet.${opens}`;
  });

  protected days(product: PassProduct): string {
    const days = [...product.validDays].sort();
    const first = days[0] ?? '';
    const last = days.at(-1) ?? '';
    return days.length > 1 ? `${formatDate(first)} to ${formatDate(last)}` : formatDate(first);
  }

  protected setParty(event: Event): void {
    this.store.setPartySize(Number((event.target as HTMLSelectElement).value));
  }

  protected setOfferCode(event: Event): void {
    this.store.offerCode.set((event.target as HTMLInputElement).value);
  }

  protected choose(product: PassProduct): void {
    this.error.set('');
    this.store.selectPass(product.id);
  }

  protected continue(): void {
    if (!this.store.passProduct()) {
      this.error.set('Choose a pass to continue.');
      return;
    }
    this.store.goNext();
  }
}
