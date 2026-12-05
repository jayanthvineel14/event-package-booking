import { eventDetail, flightOffer } from '../../testing/fixtures';
import { PackageBuilderStore, stepForField } from './package-builder.store';

function store(): PackageBuilderStore {
  const s = new PackageBuilderStore();
  s.detail.set(eventDetail());
  return s;
}

const outbound = flightOffer();
const inbound = flightOffer({
  id: 'MA241-20271121',
  flightNumber: 'MA241',
  origin: 'LAS',
  originCountry: 'US',
  destination: 'YYZ',
  destinationCountry: 'CA',
  departAt: '2027-11-21T16:00:00.000Z',
  arriveAt: '2027-11-21T21:00:00.000Z',
});

describe('PackageBuilderStore', () => {
  it('needs a pass before it can build a request', () => {
    const s = store();
    expect(s.request()).toBeNull();
    s.selectPass('premium-3day');
    expect(s.request()).toEqual(
      expect.objectContaining({
        eventId: 'lvnr',
        passes: { productId: 'premium-3day', quantity: 2 },
        addOns: [],
      }),
    );
  });

  it('keeps one traveller per pass when the party size changes', () => {
    const s = store();
    s.travellers.update(([first, ...rest]) => [{ ...first!, firstName: 'Alex' }, ...rest]);
    s.setPartySize(3);
    expect(s.travellers()).toHaveLength(3);
    expect(s.travellers()[0]?.firstName).toBe('Alex');
    s.setPartySize(1);
    expect(s.travellers()).toHaveLength(1);
  });

  it('builds hotel, flight, add-on and passport details into the request', () => {
    const s = store();
    s.selectPass('premium-3day');
    s.setHotel({
      roomTypeId: 'two-queen',
      roomName: 'Two Queen',
      checkIn: '2027-11-17',
      checkOut: '2027-11-21',
      rooms: 1,
      totalPerRoomCents: 200_000,
    });
    s.setFlight({
      origin: 'YYZ',
      originTimeZone: 'America/Toronto',
      outbound,
      inbound,
      fareClass: 'Y',
    });
    s.setAddOnQuantity('spa', 2);
    s.setAddOnQuantity('dining', 0);
    s.offerCode.set('  partner ');
    s.saveTravellers([
      {
        firstName: ' Alex ',
        lastName: 'Morgan',
        dateOfBirth: '1985-03-14',
        passportNumber: 'ab123456',
        passportCountry: 'ca',
        passportExpiry: '2030-01-01',
      },
      {
        firstName: 'Sam',
        lastName: 'Rivera',
        dateOfBirth: '1990-07-01',
        passportNumber: 'CD654321',
        passportCountry: 'CA',
        passportExpiry: '2030-01-01',
      },
    ]);
    const request = s.request();
    expect(request?.offerCode).toBe('partner');
    expect(request?.hotel).toEqual({
      roomTypeId: 'two-queen',
      checkIn: '2027-11-17',
      checkOut: '2027-11-21',
      rooms: 1,
    });
    expect(request?.flight).toEqual({
      outboundFlightId: 'MA240-20271117',
      returnFlightId: 'MA241-20271121',
      fareClass: 'Y',
    });
    expect(request?.addOns).toEqual([{ addOnId: 'spa', quantity: 2 }]);
    expect(request?.travellers[0]).toEqual({
      firstName: 'Alex',
      lastName: 'Morgan',
      dateOfBirth: '1985-03-14',
      document: {
        type: 'PASSPORT',
        number: 'AB123456',
        issuingCountry: 'CA',
        expiresOn: '2030-01-01',
      },
    });
  });

  it('estimates the running total from catalog prices', () => {
    const s = store();
    s.selectPass('premium-3day');
    s.setFlight({
      origin: 'YYZ',
      originTimeZone: 'America/Toronto',
      outbound,
      inbound,
      fareClass: 'Y',
    });
    s.setAddOnQuantity('dining', 1);
    expect(s.estimate().totalCents).toBe(2 * 129_900 + 2 * (34_900 + 34_900) + 15_000);
  });

  it('asks for travellers again when passports become required', () => {
    const s = store();
    s.selectPass('premium-3day');
    s.saveTravellers(s.travellers());
    expect(s.canVisit('review')).toBe(true);
    s.setFlight({
      origin: 'YYZ',
      originTimeZone: 'America/Toronto',
      outbound,
      inbound,
      fareClass: 'Y',
    });
    expect(s.international()).toBe(true);
    expect(s.canVisit('review')).toBe(false);
  });

  it('locks earlier steps once a hold exists', () => {
    const s = store();
    s.selectPass('premium-3day');
    expect(s.canVisit('hotel')).toBe(true);
    expect(s.canVisit('pay')).toBe(false);
    s.hold.set({ id: 'h1' } as never);
    expect(s.canVisit('hotel')).toBe(false);
    expect(s.canVisit('pay')).toBe(true);
  });

  it('maps violation fields to the step that fixes them', () => {
    expect(stepForField('travellers.1.document.expiresOn')).toBe('travellers');
    expect(stepForField('hotel.checkIn')).toBe('hotel');
    expect(stepForField('flight.returnFlightId')).toBe('flights');
    expect(stepForField('addOns.0.quantity')).toBe('addons');
    expect(stepForField('offerCode')).toBe('passes');
    expect(stepForField(undefined)).toBe('passes');
  });
});
