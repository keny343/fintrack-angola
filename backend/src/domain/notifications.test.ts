import { describe, expect, it } from 'vitest';
import { JUMP_RATIO, MIN_JUMP_CENTS } from './insights.js';
import { buildNotificationDrafts, type NotificationInput } from './notifications.js';

const period = '2026-10';

function input(overrides: Partial<NotificationInput> = {}): NotificationInput {
  return {
    yearMonth: period,
    expense: { currentCents: 0, previousCents: 0 },
    categories: [],
    budgets: [],
    goals: [],
    ...overrides,
  };
}

describe('notification drafts', () => {
  it('warns at 80% of a budget and not again as a second type', () => {
    const drafts = buildNotificationDrafts(
      input({
        budgets: [
          { categoryId: 4, categoryName: 'Alimentação', limitCents: 100_000, spentCents: 80_000 },
        ],
      })
    );
    expect(drafts.map((draft) => draft.type)).toEqual(['budget_near_limit']);
    expect(drafts[0].message).toContain('80%');
    expect(drafts[0].deduplicationKey).toBe('budget_near_limit:4:2026-10');
  });

  it('treats 100% as exceeded', () => {
    const drafts = buildNotificationDrafts(
      input({
        budgets: [
          { categoryId: 4, categoryName: 'Alimentação', limitCents: 100_000, spentCents: 100_000 },
        ],
      })
    );
    expect(drafts.map((draft) => draft.type)).toEqual(['budget_exceeded']);
    expect(drafts[0].severity).toBe('risk');
  });

  it('stays quiet below 80%', () => {
    const drafts = buildNotificationDrafts(
      input({
        budgets: [
          { categoryId: 4, categoryName: 'Alimentação', limitCents: 100_000, spentCents: 79_000 },
        ],
      })
    );
    expect(drafts).toEqual([]);
  });

  it('uses the same jump rule as the insights', () => {
    const previous = 2_500_000;
    const current = previous * JUMP_RATIO;
    expect(current - previous).toBeGreaterThanOrEqual(MIN_JUMP_CENTS);
    const drafts = buildNotificationDrafts(
      input({
        expense: { currentCents: current, previousCents: previous },
        categories: [{ name: 'Transporte', currentCents: current, previousCents: previous }],
      })
    );
    expect(drafts.map((draft) => draft.type)).toEqual(['expense_increase', 'category_increase']);
  });

  it('flags a goal that is close, at risk, or reached', () => {
    const near = buildNotificationDrafts(
      input({
        goals: [
          {
            id: 1,
            name: 'Viagem',
            status: 'em_dia',
            percent: 80,
            savedCents: 80_000,
            targetCents: 100_000,
            remainingCents: 20_000,
          },
        ],
      })
    );
    const risk = buildNotificationDrafts(
      input({
        goals: [
          {
            id: 2,
            name: 'Casa',
            status: 'em_risco',
            percent: 90,
            savedCents: 90_000,
            targetCents: 100_000,
            remainingCents: 10_000,
          },
        ],
      })
    );
    const reached = buildNotificationDrafts(
      input({
        goals: [
          {
            id: 3,
            name: 'Fundo',
            status: 'atingido',
            percent: 100,
            savedCents: 100_000,
            targetCents: 100_000,
            remainingCents: 0,
          },
        ],
      })
    );
    expect(near.map((draft) => draft.type)).toEqual(['goal_near']);
    expect(risk.map((draft) => draft.type)).toEqual(['goal_at_risk']);
    expect(reached.map((draft) => draft.type)).toEqual(['goal_reached']);
    expect(risk[0].deduplicationKey).not.toBe(near[0].deduplicationKey);
  });
});
