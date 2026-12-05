import { ChangeDetectionStrategy, Component, inject, output } from '@angular/core';
import { MoneyPipe } from '../core/formatting';
import { HoldCountdown } from '../shared/hold-countdown';
import { PackageBuilderStore } from './package-builder.store';

/**
 * The running order of the package, styled after a race timing tower: selections stack top to
 * bottom with the total at the foot, and the hold clock takes the top once stock is reserved.
 */
@Component({
  selector: 'app-timing-tower',
  imports: [MoneyPipe, HoldCountdown],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <aside class="tower" aria-labelledby="tower-heading">
      <h2 id="tower-heading" class="visually-hidden">Your package</h2>
      @if (store.hold(); as hold) {
        @if (store.booking()?.status !== 'CONFIRMED') {
          <app-hold-countdown
            [expiresAt]="hold.expiresAt"
            [serverTime]="hold.serverTime"
            (expired)="expired.emit()"
          />
        }
        <ol class="tower__lines">
          @for (line of hold.price.items; track $index) {
            <li>
              <span>{{ line.label }}</span><span class="amount">{{
                line.amountCents | money
              }}</span>
            </li>
          }
          @if (hold.price.discountCents > 0) {
            <li class="tower__saving">
              <span>Bundle saving</span
              ><span class="amount">-{{ hold.price.discountCents | money }}</span>
            </li>
          }
          @if (hold.price.feesCents + hold.price.taxesCents > 0) {
            <li>
              <span>Fees and taxes</span
              ><span class="amount">{{
                hold.price.feesCents + hold.price.taxesCents | money
              }}</span>
            </li>
          }
        </ol>
        <p class="tower__total">
          <span>{{ store.booking()?.status === 'CONFIRMED' ? 'Paid' : 'Locked price' }}</span>
          <span class="amount">{{ hold.price.totalCents | money }}</span>
        </p>
      } @else {
        <ol class="tower__lines">
          @for (line of store.estimate().lines; track $index) {
            <li>
              <span>{{ line.label }}</span><span class="amount">{{
                line.amountCents | money
              }}</span>
            </li>
          } @empty {
            <li class="tower__empty">Choose a pass to start your package.</li>
          }
        </ol>
        <p class="tower__total">
          <span>Estimate</span>
          <span class="amount">{{ store.estimate().totalCents | money }}</span>
        </p>
        <p class="tower__note">
          Before resort fees, room tax and bundle savings, which are added at review.
        </p>
      }
    </aside>
  `,
  styleUrl: './timing-tower.css',
})
export class TimingTower {
  protected readonly store = inject(PackageBuilderStore);
  readonly expired = output();
}
