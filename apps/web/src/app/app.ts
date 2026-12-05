import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TitleCasePipe } from '@angular/common';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { AuthService } from './core/auth.service';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, TitleCasePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a class="skip-link" href="#main">Skip to main content</a>
    <header class="masthead">
      <div class="masthead__inner">
        <a class="masthead__brand" routerLink="/book">Night Race Packages</a>
        @if (auth.customer(); as customer) {
          <nav class="masthead__nav" aria-label="Account">
            @if (auth.isAdmin()) {
              <a routerLink="/admin" routerLinkActive="is-active" ariaCurrentWhenActive="page"
                >Inventory</a
              >
            }
            <a routerLink="/book" routerLinkActive="is-active" ariaCurrentWhenActive="page">Book</a>
            <span class="masthead__who">
              {{ customer.fullName }}
              @if (customer.loyaltyTier !== 'NONE') {
                <span class="masthead__tier">{{ customer.loyaltyTier | titlecase }} member</span>
              }
            </span>
            <button type="button" class="masthead__signout" (click)="signOut()">Sign out</button>
          </nav>
        }
      </div>
    </header>
    <main id="main" tabindex="-1">
      <router-outlet />
    </main>
  `,
  styleUrl: './app.css',
})
export class App {
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  protected signOut(): void {
    this.auth.signOut();
    void this.router.navigate(['/sign-in']);
  }
}
