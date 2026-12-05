import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  signal,
} from '@angular/core';
import {
  type AbstractControl,
  FormArray,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  type ValidationErrors,
  Validators,
} from '@angular/forms';
import { formatDate } from '../../core/formatting';
import { PackageBuilderStore, type TravellerDraft } from '../package-builder.store';

type TravellerForm = FormGroup<{ [K in keyof TravellerDraft]: FormControl<string> }>;

const today = () => new Date().toISOString().slice(0, 10);

function pastDate(control: AbstractControl<string>): ValidationErrors | null {
  return control.value && control.value >= today() ? { pastDate: true } : null;
}

function futureDate(control: AbstractControl<string>): ValidationErrors | null {
  return control.value && control.value <= today() ? { futureDate: true } : null;
}

const MESSAGES: Record<string, string> = {
  required: 'This is required.',
  maxlength: 'Use 80 characters or fewer.',
  pastDate: 'Enter a date in the past.',
  futureDate: 'This passport has already expired.',
  passportNumber: 'Use 5 to 20 letters or digits, as printed in the passport.',
  country: 'Use the two-letter country code, for example CA or GB.',
};

@Component({
  selector: 'app-travellers-step',
  imports: [ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './travellers-step.html',
  styles: `
    .traveller {
      margin-bottom: var(--space-5);
      padding: var(--space-4) var(--space-5) var(--space-2);
      border: 1px solid var(--line);
      border-radius: var(--radius);
      background: var(--surface);
    }
    .traveller legend {
      padding: 0 var(--space-2);
      font-family: var(--font-display);
      font-size: var(--step-1);
      font-weight: 700;
    }
  `,
})
export class TravellersStep {
  protected readonly store = inject(PackageBuilderStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly submitted = signal(false);
  protected readonly international = this.store.international();

  protected readonly form = new FormArray<TravellerForm>(
    this.store.travellers().map((traveller) => this.group(traveller)),
  );

  protected readonly rules = computed(() => {
    const tier = this.store.tier();
    const detail = this.store.detail();
    const firstDay = [...(this.store.passProduct()?.validDays ?? [])].sort()[0];
    if (!tier || !detail || !firstDay) {
      return '';
    }
    if (tier.minAge) {
      return `${tier.name} guests must be ${tier.minAge} or older on ${formatDate(firstDay)}.`;
    }
    return tier.minorsRequireAdult
      ? `Guests under ${detail.rules.adultAge} need an adult on the same booking.`
      : '';
  });

  protected error(control: AbstractControl): string | null {
    if (!control.invalid || !(control.touched || this.submitted())) {
      return null;
    }
    const key = Object.keys(control.errors ?? {})[0] ?? 'required';
    return MESSAGES[key === 'pattern' ? 'passportNumber' : key] ?? MESSAGES['required'] ?? null;
  }

  protected continue(): void {
    this.submitted.set(true);
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      queueMicrotask(() =>
        this.host.nativeElement.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    this.store.saveTravellers(this.form.getRawValue());
    this.store.goNext();
  }

  private group(traveller: TravellerDraft): TravellerForm {
    const passport = (validators: ((c: AbstractControl) => ValidationErrors | null)[]) =>
      this.international ? [Validators.required, ...validators] : [];
    return new FormGroup({
      firstName: new FormControl(traveller.firstName, {
        nonNullable: true,
        validators: [Validators.required, Validators.maxLength(80)],
      }),
      lastName: new FormControl(traveller.lastName, {
        nonNullable: true,
        validators: [Validators.required, Validators.maxLength(80)],
      }),
      dateOfBirth: new FormControl(traveller.dateOfBirth, {
        nonNullable: true,
        validators: [Validators.required, pastDate],
      }),
      passportNumber: new FormControl(traveller.passportNumber, {
        nonNullable: true,
        validators: passport([
          (c) => (/^[A-Za-z0-9]{5,20}$/.test(String(c.value)) ? null : { passportNumber: true }),
        ]),
      }),
      passportCountry: new FormControl(traveller.passportCountry, {
        nonNullable: true,
        validators: passport([
          (c) => (/^[A-Za-z]{2}$/.test(String(c.value)) ? null : { country: true }),
        ]),
      }),
      passportExpiry: new FormControl(traveller.passportExpiry, {
        nonNullable: true,
        validators: passport([futureDate]),
      }),
    });
  }
}
