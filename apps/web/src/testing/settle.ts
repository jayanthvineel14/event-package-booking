import type { ComponentFixture } from '@angular/core/testing';

/**
 * Lets awaited HTTP responses resolve and change detection run. Components await
 * `firstValueFrom(...)`, so a flushed response lands a few microtasks after `flush()`.
 */
export async function settle(fixture: ComponentFixture<unknown>, rounds = 3): Promise<void> {
  for (let round = 0; round < rounds; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
  }
}
