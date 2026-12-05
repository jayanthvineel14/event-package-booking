import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import type { Observable } from 'rxjs';
import type {
  AdminInventory,
  Airport,
  Booking,
  Customer,
  DemoAccount,
  EventDetail,
  FlightOffer,
  Hold,
  HotelOption,
  MarketingExport,
  MarketingSegment,
  PackageRequest,
  QueueStatus,
  Quote,
  RaceEvent,
  WaitingRoomSettings,
} from './api.types';

/** Typed client for the booking API. Writes that reserve or charge carry an Idempotency-Key. */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);

  demoAccounts(): Observable<DemoAccount[]> {
    return this.http.get<DemoAccount[]>('/api/auth/demo-accounts');
  }

  events(): Observable<RaceEvent[]> {
    return this.http.get<RaceEvent[]>('/api/events');
  }

  eventDetail(eventId: string): Observable<EventDetail> {
    return this.http.get<EventDetail>(`/api/events/${encodeURIComponent(eventId)}`);
  }

  hotelAvailability(eventId: string, checkIn: string, checkOut: string): Observable<HotelOption[]> {
    return this.http.get<HotelOption[]>(
      `/api/events/${encodeURIComponent(eventId)}/hotel-availability`,
      {
        params: { checkIn, checkOut },
      },
    );
  }

  airports(): Observable<Airport[]> {
    return this.http.get<Airport[]>('/api/flights/airports');
  }

  searchFlights(query: {
    eventId: string;
    origin: string;
    date: string;
    direction: 'outbound' | 'return';
    passengers: number;
  }): Observable<FlightOffer[]> {
    return this.http.get<FlightOffer[]>('/api/flights/search', {
      params: new HttpParams({ fromObject: { ...query, passengers: String(query.passengers) } }),
    });
  }

  quote(request: PackageRequest): Observable<Quote> {
    return this.http.post<Quote>('/api/quotes', request);
  }

  createHold(
    request: PackageRequest,
    idempotencyKey: string,
    queueToken?: string | null,
  ): Observable<Hold> {
    return this.http.post<Hold>('/api/holds', request, {
      headers: {
        'Idempotency-Key': idempotencyKey,
        ...(queueToken ? { 'X-Queue-Token': queueToken } : {}),
      },
    });
  }

  getHold(holdId: string): Observable<Hold> {
    return this.http.get<Hold>(`/api/holds/${holdId}`);
  }

  releaseHold(holdId: string): Observable<Hold> {
    return this.http.delete<Hold>(`/api/holds/${holdId}`);
  }

  checkout(holdId: string, paymentToken: string, idempotencyKey: string): Observable<Booking> {
    return this.http.post<Booking>(
      '/api/bookings',
      { holdId, paymentToken },
      { headers: { 'Idempotency-Key': idempotencyKey } },
    );
  }

  joinQueue(eventId: string): Observable<QueueStatus> {
    return this.http.post<QueueStatus>(`/api/events/${encodeURIComponent(eventId)}/queue`, {});
  }

  queueStatus(eventId: string): Observable<QueueStatus> {
    return this.http.get<QueueStatus>(`/api/events/${encodeURIComponent(eventId)}/queue`);
  }

  setMarketingConsent(optIn: boolean): Observable<Customer> {
    return this.http.put<Customer>('/api/me/marketing-consent', {
      optIn,
      source: 'BOOKING_REVIEW',
    });
  }

  adminInventory(eventId: string): Observable<AdminInventory> {
    return this.http.get<AdminInventory>(
      `/api/admin/events/${encodeURIComponent(eventId)}/inventory`,
    );
  }

  setCapacity(sku: string, capacity: number): Observable<{ sku: string; capacity: number }> {
    return this.http.patch<{ sku: string; capacity: number }>(
      `/api/admin/inventory/${encodeURIComponent(sku)}`,
      {
        capacity,
      },
    );
  }

  waitingRoom(eventId: string): Observable<WaitingRoomSettings> {
    return this.http.get<WaitingRoomSettings>(
      `/api/admin/events/${encodeURIComponent(eventId)}/waiting-room`,
    );
  }

  configureWaitingRoom(
    eventId: string,
    settings: { enabled: boolean; capacity: number },
  ): Observable<WaitingRoomSettings> {
    return this.http.put<WaitingRoomSettings>(
      `/api/admin/events/${encodeURIComponent(eventId)}/waiting-room`,
      settings,
    );
  }

  marketingExports(eventId: string): Observable<MarketingExport[]> {
    return this.http.get<MarketingExport[]>('/api/admin/marketing/exports', {
      params: { eventId },
    });
  }

  createMarketingExport(
    eventId: string,
    segment: MarketingSegment,
    channel: 'EMAIL' | 'ADS',
  ): Observable<MarketingExport> {
    return this.http.post<MarketingExport>('/api/admin/marketing/exports', {
      eventId,
      segment,
      channel,
    });
  }

  downloadMarketingExport(exportId: string): Observable<Blob> {
    return this.http.get(`/api/admin/marketing/exports/${exportId}/download`, {
      responseType: 'blob',
    });
  }
}
