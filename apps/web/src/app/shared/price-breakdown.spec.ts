import { TestBed } from '@angular/core/testing';
import { price } from '../../testing/fixtures';
import { PriceBreakdown } from './price-breakdown';

describe('PriceBreakdown', () => {
  it('lists items, savings, fees and taxes with the total', async () => {
    const fixture = TestBed.createComponent(PriceBreakdown);
    fixture.componentRef.setInput('price', {
      ...price(),
      discounts: [
        {
          code: 'BUNDLE_DISCOUNT',
          label: 'Bundle saving',
          quantity: 1,
          unitCents: null,
          amountCents: -12_990,
        },
      ],
      fees: [
        {
          code: 'RESORT_FEE',
          label: 'Resort fee',
          quantity: 4,
          unitCents: 4_500,
          amountCents: 18_000,
        },
      ],
      taxes: [
        { code: 'ROOM_TAX', label: 'Room tax', quantity: 1, unitCents: null, amountCents: 2_160 },
      ],
      totalCents: 266_970,
    });
    await fixture.whenStable();
    const text = (node: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim();
    const rows = [...(fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr')].map(
      (row) => [text(row.querySelector('th')), text(row.querySelector('td'))],
    );
    expect(rows).toEqual([
      ['Premium Grandstand, 3-day 2 x $1,299.00', '$2,598.00'],
      ['Bundle saving', '-$129.90'],
      ['Resort fee 4 x $45.00', '$180.00'],
      ['Room tax', '$21.60'],
    ]);
    expect(fixture.nativeElement.querySelector('tfoot')?.textContent).toContain('$2,669.70');
  });
});
