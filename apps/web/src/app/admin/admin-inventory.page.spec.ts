import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { settle } from '../../testing/settle';
import { AdminInventoryPage } from './admin-inventory.page';

describe('AdminInventoryPage', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  async function render() {
    const fixture = TestBed.createComponent(AdminInventoryPage);
    await settle(fixture);
    http.expectOne('/api/events').flush([{ id: 'lvnr', name: 'Las Vegas Night Race Weekend' }]);
    await settle(fixture);
    http.expectOne('/api/admin/events/lvnr/inventory').flush({
      event: { id: 'lvnr', name: 'Las Vegas Night Race Weekend', waitingRoomEnabled: false },
      rows: [
        {
          sku: 'PASS:ga',
          kind: 'PASS',
          label: 'General Grandstand, race night',
          night: null,
          capacity: 100,
          held: 10,
          sold: 90,
          available: 0,
        },
        {
          sku: 'ROOM:tq:2027-11-20',
          kind: 'ROOM_NIGHT',
          label: 'Two Queen',
          night: '2027-11-20',
          capacity: 50,
          held: 2,
          sold: 3,
          available: 45,
        },
      ],
      holdsByStatus: { ACTIVE: 10 },
    });
    http.expectOne('/api/admin/events/lvnr/waiting-room').flush({
      enabled: false,
      capacity: 200,
      admissionTtlSeconds: 900,
      entries: { WAITING: 0, ADMITTED: 0, EXPIRED: 0, COMPLETED: 0 },
    });
    http.expectOne((req) => req.url === '/api/admin/marketing/exports').flush([]);
    await settle(fixture);
    return { fixture, element: fixture.nativeElement as HTMLElement };
  }

  it('lists stock with held, sold and available counts', async () => {
    const { element } = await render();
    const rows = [...element.querySelectorAll('tbody tr')].map((row) =>
      [...row.querySelectorAll('th, td')].map((cell) =>
        cell.textContent?.replace(/\s+/g, ' ').trim(),
      ),
    );
    expect(rows[0]?.slice(0, 6)).toEqual([
      'General Grandstand, race night',
      '',
      '100',
      '10',
      '90',
      '0',
    ]);
    expect(rows[1]?.slice(0, 2)).toEqual(['Two Queen', 'Sat, Nov 20']);
    expect(element.textContent).toContain('active 10');
  });

  it('shows why a capacity change was refused', async () => {
    const { fixture, element } = await render();
    element
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Change capacity of General Grandstand, race night"]',
      )!
      .click();
    await settle(fixture);
    const input = element.querySelector<HTMLInputElement>('input[type="number"][name="capacity"]')!;
    input.value = '50';
    input.dispatchEvent(new Event('input'));
    element.querySelector<HTMLButtonElement>('form.capacity button[type="submit"]')!.click();
    await settle(fixture);
    const patch = http.expectOne('/api/admin/inventory/PASS%3Aga');
    expect(patch.request.body).toEqual({ capacity: 50 });
    patch.flush(
      {
        error: {
          code: 'CAPACITY_BELOW_COMMITTED',
          message: 'Capacity cannot be lower than the 100 units already held or sold.',
        },
      },
      { status: 409, statusText: 'Conflict' },
    );
    await settle(fixture);
    expect(element.querySelector('[role="alert"]')?.textContent).toContain('already held or sold');
  });
});
