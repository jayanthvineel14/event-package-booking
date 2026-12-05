import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { eventDetail, hold, price } from '../../../testing/fixtures';
import { settle } from '../../../testing/settle';
import { PackageBuilderStore } from '../package-builder.store';
import { ReviewStep } from './review-step';

describe('ReviewStep', () => {
  let store: PackageBuilderStore;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [PackageBuilderStore, provideHttpClient(), provideHttpClientTesting()],
    });
    store = TestBed.inject(PackageBuilderStore);
    http = TestBed.inject(HttpTestingController);
    store.detail.set(eventDetail());
    store.selectPass('premium-3day');
    store.saveTravellers([
      {
        firstName: 'Alex',
        lastName: 'Morgan',
        dateOfBirth: '1985-03-14',
        passportNumber: '',
        passportCountry: '',
        passportExpiry: '',
      },
      {
        firstName: 'Sam',
        lastName: 'Rivera',
        dateOfBirth: '1990-07-01',
        passportNumber: '',
        passportCountry: '',
        passportExpiry: '',
      },
    ]);
    store.step.set('review');
  });

  afterEach(() => http.verify());

  async function render() {
    const fixture = TestBed.createComponent(ReviewStep);
    await fixture.whenStable();
    return { fixture, element: fixture.nativeElement as HTMLElement };
  }

  const holdButton = (element: HTMLElement) =>
    [...element.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Hold my package'),
    )!;

  it('quotes the package and shows violations with reason codes', async () => {
    const { fixture, element } = await render();
    http.expectOne('/api/quotes').flush({
      valid: false,
      violations: [
        { code: 'PURCHASE_LIMIT_EXCEEDED', message: 'Limit reached.', field: 'passes.quantity' },
      ],
      price: price(),
    });
    await settle(fixture);
    expect(element.textContent).toContain('Limit reached.');
    expect(element.textContent).toContain('PURCHASE_LIMIT_EXCEEDED');
    expect(holdButton(element).disabled).toBe(true);
  });

  it('holds the package with an Idempotency-Key and moves to payment', async () => {
    const { fixture, element } = await render();
    http.expectOne('/api/quotes').flush({ valid: true, violations: [], price: price() });
    await settle(fixture);
    holdButton(element).click();
    const call = http.expectOne('/api/holds');
    expect(call.request.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    call.flush(hold());
    await settle(fixture);
    expect(store.hold()?.id).toBe(hold().id);
    expect(store.step()).toBe('pay');
  });

  it('records marketing consent only when the box is ticked', async () => {
    const { fixture, element } = await render();
    http.expectOne('/api/quotes').flush({ valid: true, violations: [], price: price() });
    await settle(fixture);
    const consent = element.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(consent.checked).toBe(false);
    consent.click();
    holdButton(element).click();
    http.expectOne('/api/holds').flush(hold());
    await settle(fixture);
    const put = http.expectOne('/api/me/marketing-consent');
    expect(put.request.body).toEqual({ optIn: true, source: 'BOOKING_REVIEW' });
    put.flush({ id: 'c1', marketingOptIn: true });
    await settle(fixture);
    expect(store.step()).toBe('pay');
  });

  it('joins the waiting room when demand is high and shows the place in line', async () => {
    const { fixture, element } = await render();
    http.expectOne('/api/quotes').flush({ valid: true, violations: [], price: price() });
    await settle(fixture);
    holdButton(element).click();
    http
      .expectOne('/api/holds')
      .flush(
        { error: { code: 'QUEUE_TOKEN_REQUIRED', message: 'Join the waiting room.' } },
        { status: 403, statusText: 'Forbidden' },
      );
    await settle(fixture);
    http.expectOne('/api/events/lvnr/queue').flush({
      eventId: 'lvnr',
      waitingRoomEnabled: true,
      status: 'WAITING',
      position: 42,
      admittedUntil: null,
      queueToken: 'queue-token',
    });
    await settle(fixture);
    expect(element.textContent).toContain('You are number 42 in line');
    expect(holdButton(element).disabled).toBe(true);
  });

  it('offers to release an earlier hold', async () => {
    const { fixture, element } = await render();
    http.expectOne('/api/quotes').flush({ valid: true, violations: [], price: price() });
    await settle(fixture);
    holdButton(element).click();
    http.expectOne('/api/holds').flush(
      {
        error: {
          code: 'ACTIVE_HOLD_EXISTS',
          message: 'You already have a hold.',
          details: { holdId: 'old-hold' },
        },
      },
      { status: 409, statusText: 'Conflict' },
    );
    await settle(fixture);
    const release = [...element.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Release the earlier hold'),
    )!;
    release.click();
    http.expectOne('/api/holds/old-hold').flush(hold({ id: 'old-hold', status: 'RELEASED' }));
    await settle(fixture);
    const retry = http.expectOne('/api/holds');
    retry.flush(hold());
    await settle(fixture);
    expect(store.step()).toBe('pay');
  });
});
