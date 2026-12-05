import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

/**
 * Counts down to the hold's expiry. The server's clock is the reference: the offset between the
 * response's `serverTime` and the browser clock is applied, so a skewed device still shows the
 * right time. Screen readers get one announcement per minute rather than every second.
 */
@Component({
  selector: 'app-hold-countdown',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="countdown"
      [class.countdown--low]="lowTime()"
      [class.countdown--over]="remainingMs() === 0"
    >
      <span class="countdown__label">{{
        remainingMs() === 0 ? 'Hold expired' : 'Hold expires in'
      }}</span>
      <span class="countdown__clock" role="timer" [attr.aria-label]="ariaLabel()">{{
        clock()
      }}</span>
    </div>
    <p class="visually-hidden" aria-live="polite">{{ announcement() }}</p>
  `,
  styleUrl: './hold-countdown.css',
})
export class HoldCountdown {
  readonly expiresAt = input.required<string>();
  readonly serverTime = input.required<string>();
  readonly expired = output();

  private readonly now = signal(Date.now());
  private readonly clockOffsetMs = signal(0);
  private emitted = false;

  readonly remainingMs = computed(() =>
    Math.max(0, Date.parse(this.expiresAt()) - (this.now() + this.clockOffsetMs())),
  );
  protected readonly lowTime = computed(
    () => this.remainingMs() > 0 && this.remainingMs() <= 120_000,
  );
  protected readonly clock = computed(() => {
    const total = Math.ceil(this.remainingMs() / 1000);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  });
  protected readonly ariaLabel = computed(() => {
    const total = Math.ceil(this.remainingMs() / 1000);
    return `${Math.floor(total / 60)} minutes ${total % 60} seconds left on your hold`;
  });
  readonly announcement = computed(() => {
    const seconds = Math.ceil(this.remainingMs() / 1000);
    if (seconds === 0) {
      return 'Your hold has expired.';
    }
    if (seconds <= 30) {
      return 'Less than 30 seconds left on your hold.';
    }
    if (seconds <= 60) {
      return 'Less than a minute left on your hold.';
    }
    const minutes = Math.ceil(seconds / 60);
    return `${minutes} minutes left on your hold.`;
  });

  constructor() {
    effect(() => {
      // Re-anchor whenever a fresh server time arrives.
      this.clockOffsetMs.set(Date.parse(this.serverTime()) - Date.now());
      this.emitted = false;
    });
    effect(() => {
      if (this.remainingMs() === 0 && !this.emitted) {
        this.emitted = true;
        this.expired.emit();
      }
    });
    const timer = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }
}
