import { buildCatalog, raceWeekendFor } from './demo-catalog.js';

describe('demo catalog', () => {
  it('schedules race night on the third Saturday of November, at least 120 days out', () => {
    expect(raceWeekendFor(new Date('2026-12-05T00:00:00Z'))).toBe('2027-11-20');
    expect(raceWeekendFor(new Date('2027-03-01T00:00:00Z'))).toBe('2027-11-20');
    expect(raceWeekendFor(new Date('2027-08-01T00:00:00Z'))).toBe('2028-11-18');
  });

  it('places sessions at local Las Vegas times', () => {
    const { sessions, event } = buildCatalog({
      now: new Date('2027-01-10T00:00:00Z'),
      raceDay: '2027-11-20',
    });
    expect(event.firstDay).toBe('2027-11-18');
    const race = sessions.find((session) => session.kind === 'RACE');
    // 22:00 PST on Saturday is 06:00 UTC on Sunday.
    expect(race?.startsAt.toISOString()).toBe('2027-11-21T06:00:00.000Z');
    expect(race?.endsAt.toISOString()).toBe('2027-11-21T08:00:00.000Z');
  });

  it('opens a loyalty and a partner pre-sale before general sale', () => {
    const now = new Date('2027-01-10T00:00:00Z');
    const { saleWindows, offerCodes } = buildCatalog({ now, raceDay: '2027-11-20' });
    expect(saleWindows.map((window) => window.audience)).toEqual([
      'LOYALTY',
      'OFFER_CODE',
      'PUBLIC',
    ]);
    expect(
      saleWindows.filter((window) => window.startsAt <= now).map((window) => window.audience),
    ).toEqual(['LOYALTY', 'OFFER_CODE']);
    expect(offerCodes).toHaveLength(1);
  });

  it('sells rooms on every night around the weekend with a race-night premium', () => {
    const { roomNights, roomTypes } = buildCatalog({
      now: new Date('2027-01-10T00:00:00Z'),
      raceDay: '2027-11-20',
    });
    const king = roomNights.filter((night) => night.roomTypeId === roomTypes[0]?.id);
    expect(king.map((night) => night.night)).toEqual([
      '2027-11-16',
      '2027-11-17',
      '2027-11-18',
      '2027-11-19',
      '2027-11-20',
      '2027-11-21',
    ]);
    const rate = (night: string) => king.find((n) => n.night === night)?.rateCents ?? 0;
    expect(rate('2027-11-20')).toBeGreaterThan(rate('2027-11-17'));
    expect(king.every((night) => Number.isInteger(night.rateCents))).toBe(true);
  });
});
