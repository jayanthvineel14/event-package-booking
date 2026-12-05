import { addDays, addMonthsClamped, ageOn, isIsoDate, localDate, nightsOfStay } from './dates.js';

describe('calendar dates', () => {
  it('validates real calendar dates only', () => {
    expect(isIsoDate('2027-11-20')).toBe(true);
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2027-02-29')).toBe(false);
    expect(isIsoDate('2027-13-01')).toBe(false);
    expect(isIsoDate('20271120')).toBe(false);
  });

  it('adds days across month and year boundaries', () => {
    expect(addDays('2027-11-30', 1)).toBe('2027-12-01');
    expect(addDays('2027-12-31', 1)).toBe('2028-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });

  it('adds months and clamps to the end of shorter months', () => {
    expect(addMonthsClamped('2027-11-21', 6)).toBe('2028-05-21');
    expect(addMonthsClamped('2027-08-31', 6)).toBe('2028-02-29');
    expect(addMonthsClamped('2026-08-31', 6)).toBe('2027-02-28');
  });

  it('lists the nights of a stay, excluding check-out day', () => {
    expect(nightsOfStay('2027-11-18', '2027-11-21')).toEqual([
      '2027-11-18',
      '2027-11-19',
      '2027-11-20',
    ]);
    expect(nightsOfStay('2027-11-20', '2027-11-20')).toEqual([]);
  });

  it('computes completed years of age', () => {
    expect(ageOn('2006-11-18', '2027-11-18')).toBe(21);
    expect(ageOn('2006-11-19', '2027-11-18')).toBe(20);
    // A leap-day birthday is reached on 1 March in non-leap years.
    expect(ageOn('2008-02-29', '2027-02-28')).toBe(18);
    expect(ageOn('2008-02-29', '2027-03-01')).toBe(19);
  });

  it('finds the local calendar date of an instant', () => {
    // 05:00 UTC on 21 Nov is still 20 Nov in Las Vegas (UTC-8).
    expect(localDate(new Date('2027-11-21T05:00:00Z'), 'America/Los_Angeles')).toBe('2027-11-20');
    expect(localDate(new Date('2027-11-21T09:00:00Z'), 'America/Los_Angeles')).toBe('2027-11-21');
  });
});
