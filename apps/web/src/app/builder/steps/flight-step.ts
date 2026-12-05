import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, firstValueFrom, of } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { toApiError } from '../../core/api-error';
import type { Airport, FareClass, FlightOffer } from '../../core/api.types';
import { addDays, InZonePipe, MoneyPipe, formatInZone } from '../../core/formatting';
import { PackageBuilderStore } from '../package-builder.store';

const FARE_CLASSES: { code: FareClass; name: string }[] = [
  { code: 'Y', name: 'Economy' },
  { code: 'W', name: 'Premium Economy' },
  { code: 'J', name: 'Business' },
];

interface Option {
  offer: FlightOffer;
  priceCents: number | null;
  problem: string | null;
}

function value(event: Event): string {
  return (event.target as HTMLInputElement | HTMLSelectElement).value;
}

@Component({
  selector: 'app-flight-step',
  imports: [MoneyPipe, InZonePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './flight-step.html',
  styles: `
    .legs {
      display: grid;
      gap: var(--space-5);
    }
    .per {
      display: block;
      font-family: var(--font-body);
      font-size: var(--step--1);
      font-weight: 400;
      color: var(--muted);
    }
    .problem {
      color: var(--kerb);
    }
  `,
})
export class FlightStep {
  protected readonly store = inject(PackageBuilderStore);
  private readonly api = inject(ApiService);
  protected readonly fareClasses = FARE_CLASSES;

  protected readonly airports = toSignal(
    this.api.airports().pipe(catchError(() => of([] as Airport[]))),
    { initialValue: [] as Airport[] },
  );
  protected readonly origins = computed(() =>
    this.airports().filter((airport) => airport.code !== this.store.event()?.destinationAirport),
  );

  private readonly passDays = computed(() =>
    [...(this.store.passProduct()?.validDays ?? [])].sort(),
  );
  protected readonly origin = signal(this.store.flight()?.origin ?? '');
  protected readonly outboundDate = signal(
    this.store.flight()?.outbound.departAt.slice(0, 10) ?? addDays(this.passDays()[0] ?? '', -1),
  );
  protected readonly returnDate = signal(
    this.store.flight()?.inbound.departAt.slice(0, 10) ?? addDays(this.passDays().at(-1) ?? '', 1),
  );
  protected readonly fareClass = signal<FareClass>(this.store.flight()?.fareClass ?? 'Y');
  protected readonly outboundOffers = signal<FlightOffer[] | null>(null);
  protected readonly returnOffers = signal<FlightOffer[] | null>(null);
  protected readonly outboundId = signal(this.store.flight()?.outbound.id ?? '');
  protected readonly returnId = signal(this.store.flight()?.inbound.id ?? '');
  protected readonly loading = signal(false);
  protected readonly error = signal('');

  /** Latest arrival and earliest departure that fit the sessions on the pass, with buffers. */
  protected readonly window = computed(() => {
    const detail = this.store.detail();
    const sessions = this.store.bookedSessions();
    if (!detail || sessions.length === 0) {
      return null;
    }
    const first = sessions.reduce((a, b) =>
      Date.parse(a.startsAt) <= Date.parse(b.startsAt) ? a : b,
    );
    const last = sessions.reduce((a, b) => (Date.parse(a.endsAt) >= Date.parse(b.endsAt) ? a : b));
    return {
      firstSession: first.name,
      lastSession: last.name,
      arriveBy: Date.parse(first.startsAt) - detail.rules.flightArrivalBufferMinutes * 60_000,
      departAfter: Date.parse(last.endsAt) + detail.rules.flightDepartureBufferMinutes * 60_000,
    };
  });

  protected readonly outboundOptions = computed(() =>
    this.toOptions(this.outboundOffers(), 'outbound'),
  );
  protected readonly returnOptions = computed(() => this.toOptions(this.returnOffers(), 'return'));
  protected readonly legs = computed(() => [
    {
      direction: 'outbound' as const,
      title: 'Outbound',
      options: this.outboundOptions(),
      selected: this.outboundId(),
    },
    {
      direction: 'return' as const,
      title: 'Return',
      options: this.returnOptions(),
      selected: this.returnId(),
    },
  ]);
  protected readonly international = computed(() => {
    const airport = this.airports().find((candidate) => candidate.code === this.origin());
    return airport !== undefined && airport.country !== 'US';
  });

  constructor() {
    if (this.origin()) {
      void this.search();
    }
  }

  protected zone(): string {
    return this.store.event()?.timeZone ?? 'UTC';
  }

  /** Local time zone of an airport; falls back to the event's zone. */
  protected zoneOf(code: string): string {
    return this.airports().find((airport) => airport.code === code)?.timeZone ?? this.zone();
  }

  protected formatLimit(epochMs: number): string {
    return formatInZone(new Date(epochMs).toISOString(), this.zone());
  }

  protected setOrigin(event: Event): void {
    this.origin.set(value(event));
    this.clearResults();
  }

  protected setDate(which: 'outbound' | 'return', event: Event): void {
    (which === 'outbound' ? this.outboundDate : this.returnDate).set(value(event));
    this.clearResults();
  }

  protected setFareClass(event: Event): void {
    this.fareClass.set(value(event) as FareClass);
    this.outboundId.set('');
    this.returnId.set('');
    this.store.setFlight(null);
  }

  protected pick(direction: 'outbound' | 'return', offer: FlightOffer): void {
    (direction === 'outbound' ? this.outboundId : this.returnId).set(offer.id);
    const outbound = this.outboundOffers()?.find((o) => o.id === this.outboundId());
    const inbound = this.returnOffers()?.find((o) => o.id === this.returnId());
    this.store.setFlight(
      outbound && inbound
        ? {
            origin: this.origin(),
            originTimeZone: this.zoneOf(this.origin()),
            outbound,
            inbound,
            fareClass: this.fareClass(),
          }
        : null,
    );
  }

  protected skip(): void {
    this.store.setFlight(null);
    this.store.goNext();
  }

  protected async search(event?: Event): Promise<void> {
    event?.preventDefault();
    const eventId = this.store.event()?.id;
    if (!eventId || !this.origin()) {
      this.error.set('Choose the airport you are flying from.');
      return;
    }
    this.loading.set(true);
    this.error.set('');
    try {
      const query = { eventId, origin: this.origin(), passengers: this.store.partySize() };
      const [outbound, back] = await Promise.all([
        firstValueFrom(
          this.api.searchFlights({ ...query, date: this.outboundDate(), direction: 'outbound' }),
        ),
        firstValueFrom(
          this.api.searchFlights({ ...query, date: this.returnDate(), direction: 'return' }),
        ),
      ]);
      this.outboundOffers.set(outbound);
      this.returnOffers.set(back);
    } catch (error) {
      this.error.set(toApiError(error).message);
    } finally {
      this.loading.set(false);
    }
  }

  private clearResults(): void {
    this.outboundOffers.set(null);
    this.returnOffers.set(null);
    this.outboundId.set('');
    this.returnId.set('');
    this.store.setFlight(null);
  }

  private toOptions(
    offers: FlightOffer[] | null,
    direction: 'outbound' | 'return',
  ): Option[] | null {
    if (!offers) {
      return null;
    }
    const window = this.window();
    const party = this.store.partySize();
    return offers.map((offer) => {
      const fare = offer.fares.find((option) => option.fareClass === this.fareClass());
      let problem: string | null = null;
      if (!fare || fare.seatsAvailable < party) {
        problem = 'Not enough seats in this cabin.';
      } else if (
        window &&
        direction === 'outbound' &&
        Date.parse(offer.arriveAt) > window.arriveBy
      ) {
        problem = `Lands too late for ${window.firstSession}.`;
      } else if (
        window &&
        direction === 'return' &&
        Date.parse(offer.departAt) < window.departAfter
      ) {
        problem = `Leaves before ${window.lastSession} is over.`;
      }
      return { offer, priceCents: fare?.priceCents ?? null, problem };
    });
  }
}
