/**
 * Compact, per-user snapshot for the assistant. Notes, emails, account names
 * and secrets never enter it. Amounts stay in centavos until the prompt
 * renders them.
 */

import { query } from '../../db/pool.js';
import type { FinancialContext } from '../../domain/chat.js';
import { goalProgress, monthlyPaceCents } from '../../domain/goals.js';
import { monthLabel } from '../../domain/narration.js';
import { monthInsights } from '../insights.js';

function previousMonth(yearMonth: string): string {
  const [year, month] = yearMonth.split('-').map(Number);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
}

function isoDate(value: string | Date | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function usagePercent(spentCents: number, limitCents: number): number {
  if (limitCents <= 0) return 0;
  return Math.round((spentCents / limitCents) * 1000) / 10;
}

export async function loadFinancialContext(
  userId: number,
  yearMonth: string,
  todayIso: string = new Date().toISOString().slice(0, 10)
): Promise<FinancialContext> {
  const previous = previousMonth(yearMonth);
  const [{ metrics, facts }, balance, expenses, goals] = await Promise.all([
    monthInsights(userId, yearMonth, todayIso),
    query<{ balance: string }>(
      `SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount_cents ELSE -amount_cents END), 0)::text
         AS balance
       FROM transactions
       WHERE user_id = $1`,
      [userId]
    ),
    query<{ category_name: string; amount_cents: number; occurred_on: string | Date }>(
      `SELECT c.name AS category_name, t.amount_cents, t.occurred_on
       FROM transactions t
       JOIN categories c ON c.id = t.category_id
       WHERE t.user_id = $1 AND t.type = 'expense' AND to_char(t.occurred_on, 'YYYY-MM') = $2
       ORDER BY t.amount_cents DESC, t.occurred_on DESC
       LIMIT 5`,
      [userId, yearMonth]
    ),
    query<{
      name: string;
      target_cents: number;
      deadline: string | Date | null;
      saved_cents: number;
      first_contribution_on: string | Date | null;
    }>(
      `SELECT g.name, g.target_cents, g.deadline,
              COALESCE(SUM(gc.amount_cents), 0)::int AS saved_cents,
              MIN(gc.occurred_on) AS first_contribution_on
       FROM goals g
       LEFT JOIN goal_contributions gc ON gc.goal_id = g.id AND gc.user_id = g.user_id
       WHERE g.user_id = $1
       GROUP BY g.id
       ORDER BY g.id
       LIMIT 8`,
      [userId]
    ),
  ]);

  const categories = [...facts.categories]
    .filter((category) => category.currentCents > 0 || category.previousCents > 0)
    .sort((a, b) => b.currentCents - a.currentCents)
    .slice(0, 8)
    .map((category) => ({
      name: category.name,
      currentCents: category.currentCents,
      previousCents: category.previousCents,
    }));

  return {
    yearMonth,
    monthLabel: monthLabel(yearMonth),
    previousMonthLabel: monthLabel(previous),
    balanceCents: Number(balance.rows[0]?.balance ?? 0),
    incomeCents: metrics.income_cents,
    expenseCents: metrics.expense_cents,
    netCents: metrics.net_cents,
    previousExpenseCents: metrics.previous_expense_cents,
    expenseChangePercent: metrics.expense_change_percent,
    savingRate: metrics.saving_rate,
    commitmentsDueCents: metrics.commitments_due_cents,
    categories,
    budgets: facts.budgets.slice(0, 12).map((budget) => ({
      categoryName: budget.categoryName,
      limitCents: budget.limitCents,
      spentCents: budget.spentCents,
      percentUsed: usagePercent(budget.spentCents, budget.limitCents),
    })),
    goals: goals.rows.map((goal) => {
      const deadline = isoDate(goal.deadline);
      const progress = goalProgress({
        targetCents: goal.target_cents,
        savedCents: goal.saved_cents,
        deadline,
        today: todayIso,
        paceCents: monthlyPaceCents(goal.saved_cents, isoDate(goal.first_contribution_on), todayIso),
      });
      return {
        name: goal.name,
        status: progress.status,
        percent: progress.percent,
        savedCents: goal.saved_cents,
        targetCents: goal.target_cents,
        remainingCents: progress.remainingCents,
      };
    }),
    topExpenses: expenses.rows.map((expense) => ({
      categoryName: expense.category_name,
      amountCents: expense.amount_cents,
      occurredOn: isoDate(expense.occurred_on) ?? '',
    })),
  };
}
