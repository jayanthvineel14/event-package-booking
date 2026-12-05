import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { toApiError } from '../../core/api-error';
import type { HotelOption } from '../../core/api.types';
import { addDays, CalendarDatePipe, formatDate, MoneyPipe } from '../../core/formatting';
import { PackageBuilderStore } from '../package-builder.store';

function value(event: Event): string {
  return (event.target as HTMLInputElement | HTMLSelectElement).value;
}

@Component({
  selector: 'app-hotel-step',
  imports: [MoneyPipe, CalendarDatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 data-step-heading tabindex="-1">Stay at the resort</h2>
    <p>
      Your stay must include race night ({{ store.event()?.raceDay | calendarDate }}) and every
      night your pass covers: {{ passNights() }}.
    </p>

    <form class="stay" (submit)="search($event)">
      <div class="field-row">
        <div class="field">
          <label for="check-in">Check in</label>
          <input
            id="check-in"
            type="date"
            [value]="checkIn()"
            (change)="changeDates('in', $event)"
          />
        </div>
        <div class="field">
          <label for="check-out">Check out</label>
          <input
            id="check-out"
            type="date"
            [value]="checkOut()"
            (change)="changeDates('out', $event)"
            [attr.aria-invalid]="datesInvalid()"
            aria-describedby="check-out-error"
          />
          @if (datesInvalid()) {
            <span id="check-out-error" class="field__error"
              >Check out after your check-in date.</span
            >
          }
        </div>
        <div class="field">
          <label for="rooms">Rooms</label>
          <select id="rooms" [value]="rooms()" (change)="changeRooms($event)">
            @for (count of roomCounts(); track count) {
              <option [value]="count">{{ count }}</option>
            }
          </select>
        </div>
      </div>
      <button type="submit" class="button" [disabled]="datesInvalid() || loading()">
        Show rooms
      </button>
    </form>

    @if (error()) {
      <p class="alert" role="alert">{{ error() }}</p>
    }
    @if (options(); as list) {
      <fieldset>
        <legend class="visually-hidden">Room type</legend>
        <ul class="choices">
          @for (option of list; track option.roomType.id) {
            <li>
              <label class="choice">
                <input
                  type="radio"
                  name="room"
                  [checked]="option.roomType.id === store.hotel()?.roomTypeId"
                  [disabled]="option.totalPerRoomCents === null || option.roomsAvailable < rooms()"
                  (change)="choose(option)"
                />
                <span>
                  <span class="choice__title">{{ option.roomType.name }}</span>
                  <br />
                  <span class="choice__meta"
                    >{{ option.roomType.description }} {{ availability(option) }}</span
                  >
                </span>
                <span class="choice__price">
                  @if (option.totalPerRoomCents !== null) {
                    {{ option.totalPerRoomCents | money
                    }}<span class="per"> per room, {{ option.nights.length }} nights</span>
                  }
                </span>
              </label>
            </li>
          }
        </ul>
      </fieldset>
    }

    <div class="actions">
      <button type="button" class="button" (click)="store.goBack()">Back</button>
      <div class="actions__forward">
        <button type="button" class="button button--quiet" (click)="skip()">Skip the hotel</button>
        <button
          type="button"
          class="button button--primary"
          [disabled]="!store.hotel()"
          (click)="store.goNext()"
        >
          Continue to flights
        </button>
      </div>
    </div>
  `,
  styles: `
    .stay {
      margin-bottom: var(--space-5);
    }
    .per {
      display: block;
      font-family: var(--font-body);
      font-size: var(--step--1);
      font-weight: 400;
      color: var(--muted);
    }
  `,
})
export class HotelStep {
  protected readonly store = inject(PackageBuilderStore);
  private readonly api = inject(ApiService);

  private readonly passDays = computed(() =>
    [...(this.store.passProduct()?.validDays ?? [])].sort(),
  );
  protected readonly checkIn = signal(this.store.hotel()?.checkIn ?? this.passDays()[0] ?? '');
  protected readonly checkOut = signal(
    this.store.hotel()?.checkOut ??
      addDays(this.store.event()?.raceDay ?? this.passDays().at(-1) ?? '', 1),
  );
  protected readonly rooms = signal(this.store.hotel()?.rooms ?? 1);
  protected readonly options = signal<HotelOption[] | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal('');

  protected readonly datesInvalid = computed(
    () => !this.checkIn() || !this.checkOut() || this.checkOut() <= this.checkIn(),
  );
  protected readonly roomCounts = computed(() =>
    Array.from({ length: Math.min(5, this.store.partySize()) }, (_, i) => i + 1),
  );
  protected readonly passNights = computed(() => this.passDays().map(formatDate).join(', '));

  constructor() {
    if (this.checkIn() && !this.datesInvalid()) {
      void this.load();
    }
  }

  protected changeDates(which: 'in' | 'out', event: Event): void {
    (which === 'in' ? this.checkIn : this.checkOut).set(value(event));
    this.options.set(null);
    this.store.setHotel(null);
  }

  protected changeRooms(event: Event): void {
    this.rooms.set(Number(value(event)));
    this.store.setHotel(null);
  }

  protected availability(option: HotelOption): string {
    if (option.totalPerRoomCents === null) {
      return 'Not sold for all of these nights.';
    }
    if (option.roomsAvailable < this.rooms()) {
      return option.roomsAvailable === 0
        ? 'Sold out for these nights.'
        : `Only ${option.roomsAvailable} left.`;
    }
    return `Sleeps ${option.roomType.maxOccupancy}.`;
  }

  protected search(event: Event): void {
    event.preventDefault();
    this.store.setHotel(null);
    void this.load();
  }

  protected choose(option: HotelOption): void {
    if (option.totalPerRoomCents === null) {
      return;
    }
    this.store.setHotel({
      roomTypeId: option.roomType.id,
      roomName: option.roomType.name,
      checkIn: this.checkIn(),
      checkOut: this.checkOut(),
      rooms: this.rooms(),
      totalPerRoomCents: option.totalPerRoomCents,
    });
  }

  protected skip(): void {
    this.store.setHotel(null);
    this.store.goNext();
  }

  private async load(): Promise<void> {
    const event = this.store.event();
    if (!event) {
      return;
    }
    this.loading.set(true);
    this.error.set('');
    try {
      this.options.set(
        await firstValueFrom(this.api.hotelAvailability(event.id, this.checkIn(), this.checkOut())),
      );
    } catch (error) {
      this.error.set(toApiError(error).message);
    } finally {
      this.loading.set(false);
    }
  }
}
