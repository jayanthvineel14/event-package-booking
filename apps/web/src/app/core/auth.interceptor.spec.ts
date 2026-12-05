import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { authInterceptor } from './auth.interceptor';
import { AuthService } from './auth.service';

describe('authInterceptor', () => {
  let http: HttpTestingController;
  let client: HttpClient;
  let auth: AuthService;

  beforeEach(() => {
    sessionStorage.setItem(
      'epb.session',
      JSON.stringify({
        token: 'abc.def',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        customer: {
          id: 'c1',
          email: 'a@example.com',
          fullName: 'Avery',
          loyaltyTier: 'GOLD',
          role: 'CUSTOMER',
          marketingOptIn: false,
        },
      }),
    );
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    client = TestBed.inject(HttpClient);
    auth = TestBed.inject(AuthService);
  });

  afterEach(() => {
    sessionStorage.clear();
    http.verify();
  });

  it('adds the bearer token to API requests only', () => {
    client.get('/api/me').subscribe();
    client.get('/assets/config.json').subscribe();
    expect(http.expectOne('/api/me').request.headers.get('Authorization')).toBe('Bearer abc.def');
    expect(http.expectOne('/assets/config.json').request.headers.has('Authorization')).toBe(false);
  });

  it('signs out and returns to sign-in when the token is rejected', () => {
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    client.get('/api/me').subscribe({ error: () => undefined });
    http
      .expectOne('/api/me')
      .flush({ error: { code: 'UNAUTHENTICATED' } }, { status: 401, statusText: 'Unauthorized' });
    expect(auth.customer()).toBeNull();
    expect(navigate).toHaveBeenCalledWith(['/sign-in'], { queryParams: { expired: 1 } });
  });
});
