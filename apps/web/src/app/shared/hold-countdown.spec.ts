import { TestBed } from '@angular/core/testing';
import { HoldCountdown } from './hold-countdown';

describe('HoldCountdown', () => {
  beforeEach(() => {
    // Leave setTimeout real so Angular's scheduler and whenStable keep working.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date('2027-06-01T12:00:00Z'));
  });

  afterEach(() => vi.useRealTimers());

  async function render(expiresAt: string, serverTime: string) {
    const fixture = TestBed.createComponent(HoldCountdown);
    fixture.componentRef.setInput('expiresAt', expiresAt);
    fixture.componentRef.setInput('serverTime', serverTime);
    await fixture.whenStable();
    return fixture;
  }

  const clock = (element: HTMLElement) =>
    element.querySelector('[role="timer"]')?.textContent?.trim();
  const announced = (element: HTMLElement) =>
    element.querySelector('[aria-live="polite"]')?.textContent?.trim();

  it('counts down every second', async () => {
    const fixture = await render('2027-06-01T12:10:00Z', '2027-06-01T12:00:00Z');
    expect(clock(fixture.nativeElement)).toBe('10:00');
    await vi.advanceTimersByTimeAsync(61_000);
    await fixture.whenStable();
    expect(clock(fixture.nativeElement)).toBe('8:59');
  });

  it('uses the server clock when the device clock is wrong', async () => {
    // The device is two minutes fast; the hold still has ten minutes on the server.
    vi.setSystemTime(new Date('2027-06-01T12:02:00Z'));
    const fixture = await render('2027-06-01T12:10:00Z', '2027-06-01T12:00:00Z');
    expect(clock(fixture.nativeElement)).toBe('10:00');
  });

  it('announces once a minute, then in the last minute, then at expiry', async () => {
    const fixture = await render('2027-06-01T12:02:00Z', '2027-06-01T12:00:00Z');
    expect(announced(fixture.nativeElement)).toBe('2 minutes left on your hold.');
    await vi.advanceTimersByTimeAsync(5_000);
    await fixture.whenStable();
    expect(announced(fixture.nativeElement)).toBe('2 minutes left on your hold.');
    await vi.advanceTimersByTimeAsync(60_000);
    await fixture.whenStable();
    expect(announced(fixture.nativeElement)).toBe('Less than a minute left on your hold.');
    await vi.advanceTimersByTimeAsync(31_000);
    await fixture.whenStable();
    expect(announced(fixture.nativeElement)).toBe('Less than 30 seconds left on your hold.');
  });

  it('emits once when the hold expires', async () => {
    const fixture = await render('2027-06-01T12:00:03Z', '2027-06-01T12:00:00Z');
    const expired = vi.fn();
    fixture.componentInstance.expired.subscribe(expired);
    await vi.advanceTimersByTimeAsync(10_000);
    await fixture.whenStable();
    expect(expired).toHaveBeenCalledTimes(1);
    expect(clock(fixture.nativeElement)).toBe('0:00');
    expect(fixture.nativeElement.textContent).toContain('Hold expired');
  });
});
