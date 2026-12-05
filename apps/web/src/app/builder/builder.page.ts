import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  effect,
  ElementRef,
  inject,
  Injector,
  signal,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../core/api.service';
import { toApiError } from '../core/api-error';
import { CalendarDatePipe } from '../core/formatting';
import { PackageBuilderStore, STEPS } from './package-builder.store';
import { AddOnsStep } from './steps/addons-step';
import { ConfirmationStep } from './steps/confirmation-step';
import { FlightStep } from './steps/flight-step';
import { HotelStep } from './steps/hotel-step';
import { PassStep } from './steps/pass-step';
import { PaymentStep } from './steps/payment-step';
import { ReviewStep } from './steps/review-step';
import { TravellersStep } from './steps/travellers-step';
import { TimingTower } from './timing-tower';

@Component({
  selector: 'app-builder',
  imports: [
    CalendarDatePipe,
    TimingTower,
    PassStep,
    HotelStep,
    FlightStep,
    AddOnsStep,
    TravellersStep,
    ReviewStep,
    PaymentStep,
    ConfirmationStep,
  ],
  providers: [PackageBuilderStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './builder.page.html',
  styleUrl: './builder.page.css',
})
export class BuilderPage {
  protected readonly store = inject(PackageBuilderStore);
  protected readonly steps = STEPS;
  protected readonly loadError = signal('');
  protected readonly holdExpired = signal(false);
  private readonly api = inject(ApiService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private firstRender = true;

  constructor() {
    void this.load();
    // Move focus to the new step's heading so keyboard and screen-reader users land in context.
    effect(() => {
      this.store.step();
      if (this.firstRender) {
        this.firstRender = false;
        return;
      }
      afterNextRender(
        () => this.host.nativeElement.querySelector<HTMLElement>('[data-step-heading]')?.focus(),
        { injector: this.injector },
      );
    });
  }

  protected stepIndex(id: string): number {
    return this.steps.findIndex((step) => step.id === id);
  }

  protected onHoldExpired(): void {
    this.holdExpired.set(true);
  }

  protected restartAfterExpiry(): void {
    this.holdExpired.set(false);
    this.store.startOver();
  }

  private async load(): Promise<void> {
    try {
      const events = await firstValueFrom(this.api.events());
      const first = events[0];
      if (!first) {
        this.loadError.set('No race weekends are on sale right now.');
        return;
      }
      this.store.detail.set(await firstValueFrom(this.api.eventDetail(first.id)));
    } catch (error) {
      this.loadError.set(toApiError(error).message);
    }
  }
}
