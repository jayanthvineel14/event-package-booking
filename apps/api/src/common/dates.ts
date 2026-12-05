/**
 * Calendar-date helpers. Calendar dates (stay nights, pass days, birthdays, document expiry)
 * are ISO `YYYY-MM-DD` strings and are compared lexically; instants are `Date` objects.
 */
export type IsoDate = string;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

export function isIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (!match) {
    return false;
  }
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return toIsoDate(date) === value;
}

export function parseIsoDate(value: IsoDate): Date {
  if (!isIsoDate(value)) {
    throw new RangeError(`Invalid calendar date: ${value}`);
  }
  return new Date(`${value}T00:00:00.000Z`);
}

export function toIsoDate(date: Date): IsoDate {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return toIsoDate(new Date(parseIsoDate(date).getTime() + days * DAY_MS));
}

/** Adds calendar months, clamping to the last day of the target month (31 Aug + 6 months = 28/29 Feb). */
export function addMonthsClamped(date: IsoDate, months: number): IsoDate {
  const start = parseIsoDate(date);
  const targetMonthIndex = start.getUTCMonth() + months;
  const target = new Date(Date.UTC(start.getUTCFullYear(), targetMonthIndex, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0));
  target.setUTCDate(Math.min(start.getUTCDate(), lastDay.getUTCDate()));
  return toIsoDate(target);
}

/** The nights of a stay: every date from check-in (inclusive) to check-out (exclusive). */
export function nightsOfStay(checkIn: IsoDate, checkOut: IsoDate): IsoDate[] {
  const nights: IsoDate[] = [];
  for (let night = checkIn; night < checkOut; night = addDays(night, 1)) {
    nights.push(night);
  }
  return nights;
}

/**
 * Completed years of age on a given date. Someone born on 29 February turns a year older on
 * 1 March in non-leap years.
 */
export function ageOn(dateOfBirth: IsoDate, on: IsoDate): number {
  const birth = parseIsoDate(dateOfBirth);
  const day = parseIsoDate(on);
  let age = day.getUTCFullYear() - birth.getUTCFullYear();
  const beforeBirthday =
    day.getUTCMonth() < birth.getUTCMonth() ||
    (day.getUTCMonth() === birth.getUTCMonth() && day.getUTCDate() < birth.getUTCDate());
  if (beforeBirthday) {
    age -= 1;
  }
  return age;
}

/** The calendar date of an instant in an IANA time zone. */
export function localDate(instant: Date, timeZone: string): IsoDate {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function addMinutes(instant: Date, minutes: number): Date {
  return new Date(instant.getTime() + minutes * 60_000);
}

export function addSeconds(instant: Date, seconds: number): Date {
  return new Date(instant.getTime() + seconds * 1_000);
}
