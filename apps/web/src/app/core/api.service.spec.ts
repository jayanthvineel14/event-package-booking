import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { ApiService } from './api.service';
import type { PackageRequest } from './api.types';

const request: PackageRequest = {
  eventId: 'lvnr',
  passes: { productId: 'premium-3day', quantity: 1 },
  addOns: [],
  travellers: [{ firstName: 'Alex', lastName: 'Morgan', dateOfBirth: '1985-03-14' }],
};

describe('ApiService', () => {
  let api: ApiService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(ApiService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('sends the Idempotency-Key and queue token when creating a hold', async () => {
    const result = firstValueFrom(api.createHold(request, 'key-12345678', 'queue-token'));
    const call = http.expectOne('/api/holds');
    expect(call.request.method).toBe('POST');
    expect(call.request.headers.get('Idempotency-Key')).toBe('key-12345678');
    expect(call.request.headers.get('X-Queue-Token')).toBe('queue-token');
    expect(call.request.body).toEqual(request);
    call.flush({ id: 'hold-1' });
    expect(await result).toEqual({ id: 'hold-1' });
  });

  it('omits the queue header when there is no token', () => {
    api.createHold(request, 'key-12345678').subscribe();
    expect(http.expectOne('/api/holds').request.headers.has('X-Queue-Token')).toBe(false);
  });

  it('sends the Idempotency-Key with checkout', () => {
    api.checkout('hold-1', 'tok_visa', 'pay-key-1234').subscribe();
    const call = http.expectOne('/api/bookings');
    expect(call.request.body).toEqual({ holdId: 'hold-1', paymentToken: 'tok_visa' });
    expect(call.request.headers.get('Idempotency-Key')).toBe('pay-key-1234');
  });

  it('encodes SKUs that contain separators', () => {
    api.setCapacity('PASS:lvnr:ga-race', 10).subscribe();
    http.expectOne('/api/admin/inventory/PASS%3Alvnr%3Aga-race').flush({});
  });

  it('builds flight search parameters', () => {
    api
      .searchFlights({
        eventId: 'lvnr',
        origin: 'YYZ',
        date: '2027-11-17',
        direction: 'outbound',
        passengers: 2,
      })
      .subscribe();
    const call = http.expectOne((req) => req.url === '/api/flights/search');
    expect(call.request.params.get('passengers')).toBe('2');
    expect(call.request.params.get('direction')).toBe('outbound');
  });
});
