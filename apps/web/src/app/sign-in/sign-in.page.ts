import { TitleCasePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { catchError, of } from 'rxjs';
import { ApiService } from '../core/api.service';
import { toApiError } from '../core/api-error';
import type { DemoAccount } from '../core/api.types';
import { AuthService } from '../core/auth.service';

@Component({
  selector: 'app-sign-in',
  imports: [FormsModule, TitleCasePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page sign-in">
      <h1>Sign in to book</h1>
      <p class="lede">
        Choose a demo account. Each one shows a different part of the pre-sale rules.
      </p>
      @if (expired()) {
        <p class="notice" role="status">Your session ended. Sign in again to continue.</p>
      }
      @if (error()) {
        <p class="alert" role="alert">{{ error() }}</p>
      }
      <form (ngSubmit)="signIn()">
        <fieldset>
          <legend class="visually-hidden">Demo account</legend>
          <ul class="choices">
            @for (account of accounts(); track account.email) {
              <li>
                <label class="choice">
                  <input
                    type="radio"
                    name="account"
                    [value]="account.email"
                    [(ngModel)]="selected"
                  />
                  <span>
                    <span class="choice__title">{{ account.fullName }}</span>
                    <span class="choice__meta"> {{ account.email }}</span>
                    <br />
                    <span class="choice__meta">{{ describe(account) }}</span>
                  </span>
                  <span class="tag">{{
                    account.role === 'ADMIN' ? 'Admin' : (account.loyaltyTier | titlecase)
                  }}</span>
                </label>
              </li>
            } @empty {
              <li class="muted">Loading accounts…</li>
            }
          </ul>
        </fieldset>
        <button class="button button--primary" type="submit" [disabled]="!selected() || busy()">
          Sign in
        </button>
      </form>
      <p class="muted sign-in__tip">
        During the pre-sale, accounts without Gold status can use the partner offer code
        <strong>NIGHTRACE-PARTNER</strong> on the passes step.
      </p>
    </div>
  `,
  styles: `
    .sign-in {
      max-width: 44rem;
    }
    .sign-in__tip {
      margin-top: var(--space-6);
    }
  `,
})
export class SignInPage {
  private readonly api = inject(ApiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  /** Bound from the `?expired=1` query parameter. */
  readonly expired = input<string | undefined>();

  protected readonly accounts = toSignal(
    this.api.demoAccounts().pipe(catchError(() => of([] as DemoAccount[]))),
    {
      initialValue: [] as DemoAccount[],
    },
  );
  protected readonly selected = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  protected describe(account: DemoAccount): string {
    if (account.role === 'ADMIN') {
      return 'Sees live inventory, the waiting room and marketing exports.';
    }
    switch (account.loyaltyTier) {
      case 'GOLD':
      case 'PLATINUM':
        return 'Can book during the loyalty pre-sale.';
      case 'SILVER':
        return 'Needs the partner code until general sale opens.';
      default:
        return 'No loyalty status; needs the partner code during the pre-sale.';
    }
  }

  protected async signIn(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      const customer = await this.auth.signIn(this.selected());
      await this.router.navigate([customer.role === 'ADMIN' ? '/admin' : '/book']);
    } catch (error) {
      this.error.set(toApiError(error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
