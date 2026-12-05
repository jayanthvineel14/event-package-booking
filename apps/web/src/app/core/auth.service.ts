import { HttpClient } from '@angular/common/http';
import { computed, inject, Injectable, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { Customer } from './api.types';

const STORAGE_KEY = 'epb.session';

interface Session {
  token: string;
  expiresAt: string;
  customer: Customer;
}

/** Holds the signed-in customer. The token lives in sessionStorage, so it ends with the tab. */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly session = signal<Session | null>(this.restore());

  readonly customer = computed(() => this.session()?.customer ?? null);
  readonly isAdmin = computed(() => this.session()?.customer.role === 'ADMIN');

  token(): string | null {
    const session = this.session();
    if (!session || Date.parse(session.expiresAt) <= Date.now()) {
      return null;
    }
    return session.token;
  }

  async signIn(email: string): Promise<Customer> {
    const session = await firstValueFrom(
      this.http.post<Session>('/api/auth/demo-login', { email }),
    );
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    this.session.set(session);
    return session.customer;
  }

  updateCustomer(customer: Customer): void {
    const session = this.session();
    if (session) {
      const next = { ...session, customer };
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      this.session.set(next);
    }
  }

  signOut(): void {
    sessionStorage.removeItem(STORAGE_KEY);
    this.session.set(null);
  }

  private restore(): Session | null {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      const session = raw ? (JSON.parse(raw) as Session) : null;
      return session && Date.parse(session.expiresAt) > Date.now() ? session : null;
    } catch {
      return null;
    }
  }
}
