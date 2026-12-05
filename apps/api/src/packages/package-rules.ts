import type { PackageRulePolicy } from '../config/app-config.js';
import type { EventSession } from '../catalog/catalog.types.js';
import { addMinutes, nightsOfStay } from '../common/dates.js';
import type { Violation } from '../common/errors.js';
import { formatDay, formatInstant, plural } from '../common/format.js';
import type { ResolvedFlight, ResolvedHotel, ResolvedPackage } from './package.types.js';
import { travellerFingerprint, travellerName } from './traveller.js';

/** Sessions on the days the selected pass is valid for. */
export function bookedSessions(
  pkg: Pick<ResolvedPackage, 'sessions' | 'passProduct'>,
): EventSession[] {
  const days = new Set(pkg.passProduct.validDays);
  return pkg.sessions
    .filter((session) => days.has(session.eventDay))
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

/**
 * Structural rules for a package: the pieces must fit together in time and party size.
 * Returns every violation rather than stopping at the first, so the UI can show them all.
 */
export function checkPackageRules(pkg: ResolvedPackage, policy: PackageRulePolicy): Violation[] {
  const partySize = pkg.travellers.length;
  const violations: Violation[] = [];

  if (pkg.passQuantity !== partySize) {
    violations.push({
      code: 'PARTY_SIZE_MISMATCH',
      field: 'passes.quantity',
      message: `You selected ${plural(pkg.passQuantity, 'pass', 'passes')} for ${plural(partySize, 'traveller')}. Each traveller needs exactly one pass.`,
    });
  }

  const seen = new Map<string, number>();
  pkg.travellers.forEach((traveller, index) => {
    const fingerprint = travellerFingerprint(traveller);
    const first = seen.get(fingerprint);
    if (first !== undefined) {
      violations.push({
        code: 'DUPLICATE_TRAVELLER',
        field: `travellers.${index}`,
        message: `${travellerName(traveller)} is listed more than once (travellers ${first + 1} and ${index + 1}).`,
      });
    } else {
      seen.set(fingerprint, index);
    }
  });

  if (pkg.hotel) {
    violations.push(...checkHotel(pkg, pkg.hotel, partySize));
  }
  if (pkg.flight) {
    violations.push(...checkFlight(pkg, pkg.flight, partySize, policy));
  }
  violations.push(...checkAddOns(pkg, partySize));
  return violations;
}

function checkHotel(pkg: ResolvedPackage, hotel: ResolvedHotel, partySize: number): Violation[] {
  const violations: Violation[] = [];
  if (hotel.checkOut <= hotel.checkIn) {
    return [
      {
        code: 'HOTEL_DATES_INVALID',
        field: 'hotel.checkOut',
        message: 'Check-out must be at least one night after check-in.',
      },
    ];
  }

  const nights = nightsOfStay(hotel.checkIn, hotel.checkOut);
  const sellable = new Set(hotel.nights.map((night) => night.night));
  const unavailable = nights.filter((night) => !sellable.has(night));
  if (unavailable.length > 0) {
    violations.push({
      code: 'HOTEL_DATES_UNAVAILABLE',
      field: 'hotel',
      message: `${hotel.roomType.name} is not available for ${unavailable.map(formatDay).join(', ')}.`,
    });
  }

  if (!nights.includes(pkg.event.raceDay)) {
    violations.push({
      code: 'HOTEL_MUST_COVER_RACE_NIGHT',
      field: 'hotel.checkIn',
      message: `Hotel stays in a race package must include race night (${formatDay(pkg.event.raceDay)}).`,
    });
  }

  const passDaysOutside = pkg.passProduct.validDays.filter(
    (day) => day < hotel.checkIn || day >= hotel.checkOut,
  );
  if (passDaysOutside.length > 0) {
    violations.push({
      code: 'PASS_DAYS_OUTSIDE_STAY',
      field: 'hotel',
      message: `Your pass is valid on ${passDaysOutside.map(formatDay).join(', ')}, which falls outside your stay (${formatDay(hotel.checkIn)} to ${formatDay(hotel.checkOut)}). Extend the stay or choose a different pass.`,
    });
  }

  const capacity = hotel.rooms * hotel.roomType.maxOccupancy;
  if (capacity < partySize) {
    violations.push({
      code: 'ROOM_OCCUPANCY_EXCEEDED',
      field: 'hotel.rooms',
      message: `${plural(hotel.rooms, 'room')} of ${hotel.roomType.name} sleep at most ${capacity}, but your party has ${plural(partySize, 'traveller')}.`,
    });
  }
  if (hotel.rooms > partySize) {
    violations.push({
      code: 'ROOM_COUNT_EXCEEDS_PARTY',
      field: 'hotel.rooms',
      message: `You selected ${plural(hotel.rooms, 'room')} for ${plural(partySize, 'traveller')}. Every room needs at least one guest.`,
    });
  }
  return violations;
}

function checkFlight(
  pkg: ResolvedPackage,
  flight: ResolvedFlight,
  partySize: number,
  policy: PackageRulePolicy,
): Violation[] {
  const violations: Violation[] = [];
  const { outbound, inbound } = flight;
  const destination = pkg.event.destinationAirport;
  if (
    outbound.destination !== destination ||
    inbound.origin !== destination ||
    inbound.destination !== outbound.origin
  ) {
    violations.push({
      code: 'FLIGHT_ROUTE_INVALID',
      field: 'flight',
      message: `Choose a round trip to ${destination}: out to ${destination} and back to your departure airport.`,
    });
  }

  for (const [leg, offer] of [
    ['outbound', outbound],
    ['return', inbound],
  ] as const) {
    const fare = offer.fares.find((option) => option.fareClass === flight.fareClass);
    if (!fare || fare.seatsAvailable < partySize) {
      violations.push({
        code: 'FLIGHT_SEATS_UNAVAILABLE',
        field: 'flight.fareClass',
        message: `The ${leg} flight ${offer.flightNumber} has ${fare ? `only ${plural(fare.seatsAvailable, 'seat')}` : 'no seats'} left in this cabin for ${plural(partySize, 'traveller')}.`,
      });
    }
  }

  const sessions = bookedSessions(pkg);
  const first = sessions[0];
  const last = sessions.reduce<EventSession | undefined>(
    (latest, session) => (!latest || session.endsAt > latest.endsAt ? session : latest),
    undefined,
  );
  const timeZone = pkg.event.timeZone;
  if (first) {
    const arriveBy = addMinutes(first.startsAt, -policy.flightArrivalBufferMinutes);
    if (new Date(outbound.arriveAt) > arriveBy) {
      violations.push({
        code: 'FLIGHT_ARRIVES_TOO_LATE',
        field: 'flight.outboundFlightId',
        message: `Flight ${outbound.flightNumber} lands ${formatInstant(new Date(outbound.arriveAt), timeZone)}. To make ${first.name}, arrive by ${formatInstant(arriveBy, timeZone)}.`,
      });
    }
  }
  if (last) {
    const departAfter = addMinutes(last.endsAt, policy.flightDepartureBufferMinutes);
    if (new Date(inbound.departAt) < departAfter) {
      violations.push({
        code: 'FLIGHT_DEPARTS_TOO_EARLY',
        field: 'flight.returnFlightId',
        message: `Flight ${inbound.flightNumber} departs ${formatInstant(new Date(inbound.departAt), timeZone)}, before ${last.name} is over. Choose a flight leaving after ${formatInstant(departAfter, timeZone)}.`,
      });
    }
  }
  return violations;
}

function checkAddOns(pkg: ResolvedPackage, partySize: number): Violation[] {
  const violations: Violation[] = [];
  const seen = new Set<string>();
  pkg.addOns.forEach(({ addOn, quantity }, index) => {
    if (seen.has(addOn.id)) {
      violations.push({
        code: 'ADDON_DUPLICATED',
        field: `addOns.${index}`,
        message: `${addOn.name} appears more than once. Adjust the quantity instead.`,
      });
      return;
    }
    seen.add(addOn.id);
    const limit =
      addOn.unit === 'PER_PERSON' ? Math.min(partySize, addOn.maxQuantity) : addOn.maxQuantity;
    if (quantity > limit) {
      violations.push({
        code: 'ADDON_QUANTITY_INVALID',
        field: `addOns.${index}.quantity`,
        message:
          addOn.unit === 'PER_PERSON'
            ? `${addOn.name} is booked per person: at most ${limit} for ${plural(partySize, 'traveller')}.`
            : `${addOn.name} is limited to ${limit} per booking.`,
      });
    }
  });
  return violations;
}
