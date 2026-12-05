import { TestBed } from '@angular/core/testing';
import { eventDetail, flightOffer } from '../../../testing/fixtures';
import { PackageBuilderStore } from '../package-builder.store';
import { TravellersStep } from './travellers-step';

describe('TravellersStep', () => {
  let store: PackageBuilderStore;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [PackageBuilderStore] });
    store = TestBed.inject(PackageBuilderStore);
    store.detail.set(eventDetail());
    store.selectPass('club-3day');
    store.setPartySize(1);
    store.step.set('travellers');
  });

  async function render() {
    const fixture = TestBed.createComponent(TravellersStep);
    await fixture.whenStable();
    return { fixture, element: fixture.nativeElement as HTMLElement };
  }

  function type(element: HTMLElement, selector: string, value: string) {
    const input = element.querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }

  it('explains the age rule for 21+ tiers', async () => {
    const { element } = await render();
    expect(element.textContent).toContain(
      'Hospitality Club guests must be 21 or older on Thu, Nov 18.',
    );
  });

  it('asks for passports only on international trips', async () => {
    expect((await render()).element.querySelector('#passport-0')).toBeNull();
    store.setFlight({
      origin: 'YYZ',
      originTimeZone: 'America/Toronto',
      outbound: flightOffer(),
      inbound: flightOffer({
        origin: 'LAS',
        originCountry: 'US',
        destination: 'YYZ',
        destinationCountry: 'CA',
      }),
      fareClass: 'Y',
    });
    expect((await render()).element.querySelector('#passport-0')).not.toBeNull();
  });

  it('shows field errors and stays on the step until the form is valid', async () => {
    const { fixture, element } = await render();
    element.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await fixture.whenStable();
    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      'Check the highlighted details',
    );
    expect(element.querySelector('#first-0')?.getAttribute('aria-invalid')).toBe('true');
    expect(element.querySelector('#first-0-error')?.textContent).toContain('This is required.');
    expect(store.step()).toBe('travellers');

    type(element, '#first-0', 'Alex');
    type(element, '#last-0', 'Morgan');
    type(element, '#dob-0', '1985-03-14');
    element.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await fixture.whenStable();
    expect(store.travellers()[0]).toEqual(
      expect.objectContaining({ firstName: 'Alex', lastName: 'Morgan', dateOfBirth: '1985-03-14' }),
    );
    expect(store.travellersComplete()).toBe(true);
    expect(store.step()).toBe('review');
  });

  it('rejects a date of birth in the future', async () => {
    const { fixture, element } = await render();
    type(element, '#dob-0', '2999-01-01');
    element.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await fixture.whenStable();
    expect(element.querySelector('#dob-0-error')?.textContent).toContain(
      'Enter a date in the past.',
    );
  });
});
