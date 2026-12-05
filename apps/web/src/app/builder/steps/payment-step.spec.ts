import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { eventDetail, hold } from '../../../testing/fixtures';
import { settle } from '../../../testing/settle';
import { PackageBuilderStore } from '../package-builder.store';
import { PaymentStep } from './payment-step';

describe('PaymentStep', () => {
  let store: PackageBuilderStore;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [PackageBuilderStore, provideHttpClient(), provideHttpClientTesting()],
    });
    store = TestBed.inject(PackageBuilderStore);
    http = TestBed.inject(HttpTestingController);
    store.detail.set(eventDetail());
    store.hold.set(hold());
    store.step.set('pay');
  });

  afterEach(() => http.verify());

  async function render() {
    const fixture = TestBed.createComponent(PaymentStep);
    await settle(fixture);
    const element = fixture.nativeElement as HTMLElement;
    const pay = () =>
      [...element.querySelectorAll('button')].find((b) => b.textContent?.includes('Pay'))!;
    return { fixture, element, pay };
  }

  const booking = (status: string, failure: { code: string; message: string } | null = null) => ({
    id: 'b1',
    reference: 'BK-ABCD-EFGH',
    status,
    holdId: hold().id,
    amountCents: 259_800,
    currency: 'USD',
    flightRecordLocator: null,
    failure,
  });

  it('shows the locked total on the pay button and confirms', async () => {
    const { fixture, pay } = await render();
    expect(pay().textContent).toContain('$2,598.00');
    pay().click();
    const call = http.expectOne('/api/bookings');
    expect(call.request.body).toEqual({ holdId: hold().id, paymentToken: 'tok_visa' });
    call.flush(booking('CONFIRMED'));
    await settle(fixture);
    expect(store.booking()?.reference).toBe('BK-ABCD-EFGH');
    expect(store.step()).toBe('done');
  });

  it('keeps the hold after a decline so another card can be tried', async () => {
    const { fixture, element, pay } = await render();
    pay().click();
    http
      .expectOne('/api/bookings')
      .flush(
        booking('FAILED', { code: 'PAYMENT_DECLINED', message: 'Your payment was declined.' }),
      );
    await settle(fixture);
    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      'Your payment was declined.',
    );
    expect(store.hold()).not.toBeNull();
    expect(pay().disabled).toBe(false);
  });

  it('reuses the Idempotency-Key when retrying after a network failure', async () => {
    const { fixture, pay } = await render();
    pay().click();
    const first = http.expectOne('/api/bookings');
    const key = first.request.headers.get('Idempotency-Key');
    first.error(new ProgressEvent('error'), { status: 0 });
    await settle(fixture);
    pay().click();
    const retry = http.expectOne('/api/bookings');
    expect(retry.request.headers.get('Idempotency-Key')).toBe(key);
    retry.flush(booking('CONFIRMED'));
    await settle(fixture);
  });

  it('asks the customer to start again when the airline step fails', async () => {
    const { fixture, element, pay } = await render();
    pay().click();
    http.expectOne('/api/bookings').flush(
      booking('FAILED', {
        code: 'FLIGHT_CONFIRMATION_FAILED',
        message: 'The airline could not confirm your flight.',
      }),
    );
    await settle(fixture);
    expect(element.textContent).toContain('Check availability again');
    expect(pay().disabled).toBe(true);
  });
});
