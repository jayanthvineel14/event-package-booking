import { addDays, CalendarDatePipe, formatInZone, MoneyPipe } from './formatting';

describe('formatting', () => {
  it('formats integer cents as currency', () => {
    const pipe = new MoneyPipe();
    expect(pipe.transform(129_900)).toBe('$1,299.00');
    expect(pipe.transform(-20_784)).toBe('-$207.84');
    expect(pipe.transform(5)).toBe('$0.05');
    expect(pipe.transform(null)).toBe('');
  });

  it('shows instants in the requested time zone', () => {
    // 02:30 UTC on 19 Nov is 6:30 PM on 18 Nov in Las Vegas.
    expect(formatInZone('2027-11-19T02:30:00.000Z', 'America/Los_Angeles')).toBe(
      'Thu, Nov 18, 6:30 PM',
    );
    expect(formatInZone('2027-11-17T12:00:00.000Z', 'America/Toronto', 'time')).toBe('7:00 AM');
  });

  it('shows calendar dates without shifting them across time zones', () => {
    expect(new CalendarDatePipe().transform('2027-11-20')).toBe('Sat, Nov 20');
    expect(addDays('2027-11-30', 1)).toBe('2027-12-01');
    expect(addDays('2027-11-18', -1)).toBe('2027-11-17');
  });
});
