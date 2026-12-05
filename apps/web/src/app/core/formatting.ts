import { Pipe, type PipeTransform } from '@angular/core';

const money = new Map<string, Intl.NumberFormat>();

export function formatMoney(cents: number, currency = 'USD'): string {
  let formatter = money.get(currency);
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    money.set(currency, formatter);
  }
  return formatter.format(cents / 100);
}

/** Integer cents to a currency string: 129900 -> "$1,299.00". */
@Pipe({ name: 'money' })
export class MoneyPipe implements PipeTransform {
  transform(cents: number | null | undefined, currency = 'USD'): string {
    return cents === null || cents === undefined ? '' : formatMoney(cents, currency);
  }
}

export type TimeStyle = 'day' | 'time' | 'dayTime';

const OPTIONS: Record<TimeStyle, Intl.DateTimeFormatOptions> = {
  day: { weekday: 'short', day: 'numeric', month: 'short' },
  time: { hour: 'numeric', minute: '2-digit' },
  dayTime: { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' },
};

/** An instant shown in the event's time zone, which is what every schedule refers to. */
export function formatInZone(iso: string, timeZone: string, style: TimeStyle = 'dayTime'): string {
  return new Intl.DateTimeFormat('en-US', { ...OPTIONS[style], timeZone }).format(new Date(iso));
}

/** A calendar date (YYYY-MM-DD) such as a stay night or pass day. */
export function formatDate(date: string): string {
  return new Intl.DateTimeFormat('en-US', { ...OPTIONS.day, timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );
}

@Pipe({ name: 'inZone' })
export class InZonePipe implements PipeTransform {
  transform(
    iso: string | null | undefined,
    timeZone: string,
    style: TimeStyle = 'dayTime',
  ): string {
    return iso ? formatInZone(iso, timeZone, style) : '';
  }
}

@Pipe({ name: 'calendarDate' })
export class CalendarDatePipe implements PipeTransform {
  transform(date: string | null | undefined): string {
    return date ? formatDate(date) : '';
  }
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
