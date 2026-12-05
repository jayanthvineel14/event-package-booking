import { computed, Injectable, signal } from '@angular/core';
import type {
  Booking,
  EventDetail,
  FareClass,
  FlightOffer,
  Hold,
  PackageRequest,
  Quote,
  TravellerRequest,
} from '../core/api.types';

export const STEPS = [
  { id: 'passes', label: 'Passes' },
  { id: 'hotel', label: 'Hotel' },
  { id: 'flights', label: 'Flights' },
  { id: 'addons', label: 'Add-ons' },
  { id: 'travellers', label: 'Travellers' },
  { id: 'review', label: 'Review' },
  { id: 'pay', label: 'Pay' },
  { id: 'done', label: 'Confirmation' },
] as const;
export type StepId = (typeof STEPS)[number]['id'];

/** Which step fixes a violation reported for a request field. */
export function stepForField(field: string | undefined): StepId {
  const root = (field ?? '').split('.')[0];
  switch (root) {
    case 'hotel':
      return 'hotel';
    case 'flight':
      return 'flights';
    case 'addOns':
      return 'addons';
    case 'travellers':
      return 'travellers';
    default:
      return 'passes';
  }
}

export interface HotelSelection {
  roomTypeId: string;
  roomName: string;
  checkIn: string;
  checkOut: string;
  rooms: number;
  totalPerRoomCents: number;
}

export interface FlightSelection {
  origin: string;
  /** IANA zone of the departure airport, for showing local departure times. */
  originTimeZone: string;
  outbound: FlightOffer;
  inbound: FlightOffer;
  fareClass: FareClass;
}

export interface TravellerDraft {
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  passportNumber: string;
  passportCountry: string;
  passportExpiry: string;
}

export const emptyTraveller = (): TravellerDraft => ({
  firstName: '',
  lastName: '',
  dateOfBirth: '',
  passportNumber: '',
  passportCountry: '',
  passportExpiry: '',
});

export interface EstimateLine {
  label: string;
  amountCents: number;
}

const fare = (offer: FlightOffer, fareClass: FareClass) =>
  offer.fares.find((option) => option.fareClass === fareClass)?.priceCents ?? 0;

/**
 * State of one package being built. Provided by the builder page, so leaving the page discards it.
 * Selections stay editable until a hold exists; after that the hold's locked price is the truth.
 */
@Injectable()
export class PackageBuilderStore {
  readonly detail = signal<EventDetail | null>(null);
  readonly step = signal<StepId>('passes');
  readonly passProductId = signal<string | null>(null);
  readonly partySize = signal(2);
  readonly offerCode = signal('');
  readonly hotel = signal<HotelSelection | null>(null);
  readonly flight = signal<FlightSelection | null>(null);
  readonly addOns = signal<Readonly<Record<string, number>>>({});
  readonly travellers = signal<TravellerDraft[]>([emptyTraveller(), emptyTraveller()]);
  readonly travellersComplete = signal(false);
  readonly marketingOptIn = signal(false);
  readonly quote = signal<Quote | null>(null);
  readonly hold = signal<Hold | null>(null);
  readonly booking = signal<Booking | null>(null);

  readonly event = computed(() => this.detail()?.event ?? null);
  readonly passProduct = computed(
    () =>
      this.detail()?.passProducts.find((product) => product.id === this.passProductId()) ?? null,
  );
  readonly tier = computed(() => {
    const product = this.passProduct();
    return product
      ? (this.detail()?.passTiers.find((tier) => tier.code === product.tier) ?? null)
      : null;
  });
  /** Sessions on the days the chosen pass covers, in start order. */
  readonly bookedSessions = computed(() => {
    const days = new Set(this.passProduct()?.validDays ?? []);
    return (this.detail()?.sessions ?? []).filter((session) => days.has(session.eventDay));
  });
  readonly international = computed(() => {
    const flight = this.flight();
    return flight !== null && flight.outbound.originCountry !== flight.outbound.destinationCountry;
  });
  readonly locked = computed(() => this.hold() !== null);

  readonly request = computed<PackageRequest | null>(() => {
    const event = this.event();
    const product = this.passProduct();
    if (!event || !product) {
      return null;
    }
    const hotel = this.hotel();
    const flight = this.flight();
    const international = this.international();
    const code = this.offerCode().trim();
    return {
      eventId: event.id,
      ...(code ? { offerCode: code } : {}),
      passes: { productId: product.id, quantity: this.partySize() },
      ...(hotel
        ? {
            hotel: {
              roomTypeId: hotel.roomTypeId,
              checkIn: hotel.checkIn,
              checkOut: hotel.checkOut,
              rooms: hotel.rooms,
            },
          }
        : {}),
      ...(flight
        ? {
            flight: {
              outboundFlightId: flight.outbound.id,
              returnFlightId: flight.inbound.id,
              fareClass: flight.fareClass,
            },
          }
        : {}),
      addOns: Object.entries(this.addOns())
        .filter(([, quantity]) => quantity > 0)
        .map(([addOnId, quantity]) => ({ addOnId, quantity })),
      travellers: this.travellers().map((traveller) =>
        toTravellerRequest(traveller, international),
      ),
    };
  });

  /** Running estimate before the server prices the package (fees and taxes come with the quote). */
  readonly estimate = computed(() => {
    const lines: EstimateLine[] = [];
    const product = this.passProduct();
    const party = this.partySize();
    if (product) {
      lines.push({ label: `${party} x ${product.name}`, amountCents: product.priceCents * party });
    }
    const hotel = this.hotel();
    if (hotel) {
      lines.push({
        label: `${hotel.roomName}, ${hotel.rooms} room${hotel.rooms === 1 ? '' : 's'}`,
        amountCents: hotel.totalPerRoomCents * hotel.rooms,
      });
    }
    const flight = this.flight();
    if (flight) {
      lines.push({
        label: `Flights from ${flight.origin}`,
        amountCents:
          (fare(flight.outbound, flight.fareClass) + fare(flight.inbound, flight.fareClass)) *
          party,
      });
    }
    for (const addOn of this.detail()?.addOns ?? []) {
      const quantity = this.addOns()[addOn.id] ?? 0;
      if (quantity > 0) {
        lines.push({
          label: `${quantity} x ${addOn.name}`,
          amountCents: addOn.priceCents * quantity,
        });
      }
    }
    return { lines, totalCents: lines.reduce((sum, line) => sum + line.amountCents, 0) };
  });

  selectPass(productId: string): void {
    this.passProductId.set(productId);
    this.invalidateQuote();
  }

  setPartySize(size: number): void {
    this.partySize.set(size);
    this.travellers.update((current) =>
      Array.from({ length: size }, (_, index) => current[index] ?? emptyTraveller()),
    );
    this.travellersComplete.set(false);
    this.invalidateQuote();
  }

  setAddOnQuantity(addOnId: string, quantity: number): void {
    this.addOns.update((current) => ({ ...current, [addOnId]: quantity }));
    this.invalidateQuote();
  }

  setHotel(selection: HotelSelection | null): void {
    this.hotel.set(selection);
    this.invalidateQuote();
  }

  setFlight(selection: FlightSelection | null): void {
    const wasInternational = this.international();
    this.flight.set(selection);
    if (this.international() !== wasInternational) {
      // Passport details become required (or irrelevant); the travellers step must be revisited.
      this.travellersComplete.set(false);
    }
    this.invalidateQuote();
  }

  saveTravellers(travellers: TravellerDraft[]): void {
    this.travellers.set(travellers);
    this.travellersComplete.set(true);
    this.invalidateQuote();
  }

  /** Steps before review stay open until a hold exists; later steps need their prerequisites. */
  canVisit(step: StepId): boolean {
    if (this.booking()?.status === 'CONFIRMED') {
      return step === 'done';
    }
    if (this.locked()) {
      return step === 'pay';
    }
    switch (step) {
      case 'passes':
        return true;
      case 'hotel':
      case 'flights':
      case 'addons':
      case 'travellers':
        return this.passProduct() !== null;
      case 'review':
        return this.passProduct() !== null && this.travellersComplete();
      default:
        return false;
    }
  }

  goTo(step: StepId): void {
    if (this.canVisit(step)) {
      this.step.set(step);
    }
  }

  /** The next step in order, skipping nothing: optional steps offer their own skip action. */
  goNext(): void {
    const index = STEPS.findIndex((candidate) => candidate.id === this.step());
    const next = STEPS[index + 1];
    if (next) {
      this.step.set(next.id);
    }
  }

  goBack(): void {
    const index = STEPS.findIndex((candidate) => candidate.id === this.step());
    const previous = STEPS[index - 1];
    if (previous && this.canVisit(previous.id)) {
      this.step.set(previous.id);
    }
  }

  startOver(): void {
    this.hold.set(null);
    this.booking.set(null);
    this.quote.set(null);
    this.step.set('review');
  }

  private invalidateQuote(): void {
    this.quote.set(null);
  }
}

export function toTravellerRequest(
  traveller: TravellerDraft,
  international: boolean,
): TravellerRequest {
  return {
    firstName: traveller.firstName.trim(),
    lastName: traveller.lastName.trim(),
    dateOfBirth: traveller.dateOfBirth,
    ...(international
      ? {
          document: {
            type: 'PASSPORT' as const,
            number: traveller.passportNumber.trim().toUpperCase(),
            issuingCountry: traveller.passportCountry.trim().toUpperCase(),
            expiresOn: traveller.passportExpiry,
          },
        }
      : {}),
  };
}
