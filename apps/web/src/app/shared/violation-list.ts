import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { Violation } from '../core/api.types';
import { STEPS, stepForField, type StepId } from '../builder/package-builder.store';

/** Rule violations from the API, each with its reason code and a way to the step that fixes it. */
@Component({
  selector: 'app-violation-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="alert" role="alert">
      <h3>{{ heading() }}</h3>
      <ul class="violations">
        @for (item of items(); track $index) {
          <li>
            <span>{{ item.violation.message }}</span>
            <span class="violations__meta">
              <span
                >Reason code <code>{{ item.violation.code }}</code></span
              >
              @if (linkSteps()) {
                <button type="button" class="button button--quiet" (click)="goTo.emit(item.step)">
                  Change {{ item.stepLabel.toLowerCase() }}
                </button>
              }
            </span>
          </li>
        }
      </ul>
    </div>
  `,
  styles: `
    .violations {
      margin: 0;
      padding-left: var(--space-5);
    }
    .violations li + li {
      margin-top: var(--space-3);
    }
    .violations__meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-3);
      font-size: var(--step--1);
    }
    code {
      color: var(--muted);
      font-family: inherit;
      font-weight: 600;
      letter-spacing: 0.02em;
    }
  `,
})
export class ViolationList {
  readonly violations = input.required<Violation[]>();
  readonly heading = input('Some details need attention');
  readonly linkSteps = input(true);
  readonly goTo = output<StepId>();

  protected readonly items = computed(() =>
    this.violations().map((violation) => {
      const step = stepForField(violation.field);
      return { violation, step, stepLabel: STEPS.find((s) => s.id === step)?.label ?? 'Passes' };
    }),
  );
}
