import { TestBed } from '@angular/core/testing';
import { ViolationList } from './violation-list';

describe('ViolationList', () => {
  it('shows each message with its reason code and links to the step that fixes it', async () => {
    const fixture = TestBed.createComponent(ViolationList);
    fixture.componentRef.setInput('violations', [
      { code: 'AGE_RESTRICTED', message: 'Jamie is under 21.', field: 'travellers.0.dateOfBirth' },
      {
        code: 'HOTEL_MUST_COVER_RACE_NIGHT',
        message: 'Include race night.',
        field: 'hotel.checkIn',
      },
    ]);
    const goTo = vi.fn();
    fixture.componentInstance.goTo.subscribe(goTo);
    await fixture.whenStable();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('[role="alert"]')).not.toBeNull();
    expect(element.textContent).toContain('Jamie is under 21.');
    expect(element.textContent).toContain('AGE_RESTRICTED');
    const buttons = [...element.querySelectorAll('button')];
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([
      'Change travellers',
      'Change hotel',
    ]);
    buttons[1]?.click();
    expect(goTo).toHaveBeenCalledWith('hotel');
  });
});
