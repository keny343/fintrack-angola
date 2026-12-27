/**
 * Notification drafts from figures the app already computed.
 * Wording is produced here, not by a model, so a stored sentence cannot
 * drift away from the number that triggered it.
 */

import { formatAOA } from './money.js';
import { BUDGET_NEAR_LIMIT, JUMP_RATIO, MIN_JUMP_CENTS } from './insights.js';
import type { GoalStatus } from './goals.js';

export const GOAL_NEAR_PERCENT = 80;

export type NotificationSeverity = 'risk' | 'warn' | 'info' | 'good';

export type NotificationDraft = {
  type:
    | 'budget_near_limit'
    | 'budget_exceeded'
    | 'expense_increase'
    | 'category_increase'
    | 'goal_near'
    | 'goal_at_risk'
    | 'goal_reached';
  title: string;
  message: string;
  severity: NotificationSeverity;
  referenceType: 'budget' | 'category' | 'goal' | 'month';
  referenceId: string;
  deduplicationKey: string;
};

export type NotificationInput = {
  yearMonth: string;
  expense: { currentCents: number; previousCents: number };
  categories: Array<{ name: string; currentCents: number; previousCents: number }>;
  budgets: Array<{
    categoryId: number;
    categoryName: string;
    limitCents: number;
    spentCents: number;
  }>;
  goals: Array<{
    id: number;
    name: string;
    status: GoalStatus;
    percent: number;
    savedCents: number;
    targetCents: number;
    remainingCents: number;
  }>;
};

function pct(value: number): string {
  return `${String(value).replace('.', ',')}%`;
}

function usagePercent(spentCents: number, limitCents: number): number {
  if (limitCents <= 0) return 0;
  return Math.round((spentCents / limitCents) * 1000) / 10;
}

function jumped(currentCents: number, previousCents: number): boolean {
  return (
    previousCents > 0 &&
    currentCents >= previousCents * JUMP_RATIO &&
    currentCents - previousCents >= MIN_JUMP_CENTS
  );
}

export function buildNotificationDrafts(input: NotificationInput): NotificationDraft[] {
  const drafts: NotificationDraft[] = [];
  const period = input.yearMonth;

  const budgets = [...input.budgets].sort(
    (a, b) => b.spentCents / b.limitCents - a.spentCents / a.limitCents
  );
  for (const budget of budgets) {
    if (budget.limitCents <= 0) continue;
    const ratio = budget.spentCents / budget.limitCents;
    const used = usagePercent(budget.spentCents, budget.limitCents);
    if (ratio >= 1) {
      const overCents = budget.spentCents - budget.limitCents;
      drafts.push({
        type: 'budget_exceeded',
        severity: 'risk',
        title: `${budget.categoryName} ultrapassou o orçamento`,
        message: `Gastaste ${formatAOA(budget.spentCents)} de um limite de ${formatAOA(budget.limitCents)} (${pct(used)}). São ${formatAOA(overCents)} acima.`,
        referenceType: 'budget',
        referenceId: String(budget.categoryId),
        deduplicationKey: `budget_exceeded:${budget.categoryId}:${period}`,
      });
    } else if (ratio >= BUDGET_NEAR_LIMIT) {
      drafts.push({
        type: 'budget_near_limit',
        severity: 'warn',
        title: `${budget.categoryName} está perto do limite`,
        message: `Já utilizaste ${pct(used)} do orçamento de ${budget.categoryName} este mês. Gastaste ${formatAOA(budget.spentCents)} de ${formatAOA(budget.limitCents)}.`,
        referenceType: 'budget',
        referenceId: String(budget.categoryId),
        deduplicationKey: `budget_near_limit:${budget.categoryId}:${period}`,
      });
    }
  }

  if (jumped(input.expense.currentCents, input.expense.previousCents)) {
    const delta = input.expense.currentCents - input.expense.previousCents;
    const change = usagePercent(delta, input.expense.previousCents);
    drafts.push({
      type: 'expense_increase',
      severity: 'warn',
      title: 'As despesas subiram face ao mês anterior',
      message: `As despesas passaram de ${formatAOA(input.expense.previousCents)} para ${formatAOA(input.expense.currentCents)}, mais ${formatAOA(delta)} (${pct(change)}).`,
      referenceType: 'month',
      referenceId: period,
      deduplicationKey: `expense_increase:${period}`,
    });
  }

  const categories = [...input.categories]
    .filter((category) => jumped(category.currentCents, category.previousCents))
    .sort((a, b) => b.currentCents - b.previousCents - (a.currentCents - a.previousCents))
    .slice(0, 3);
  for (const category of categories) {
    const delta = category.currentCents - category.previousCents;
    const change = usagePercent(delta, category.previousCents);
    drafts.push({
      type: 'category_increase',
      severity: 'warn',
      title: `${category.name} subiu este mês`,
      message: `${category.name} passou de ${formatAOA(category.previousCents)} para ${formatAOA(category.currentCents)}, mais ${formatAOA(delta)} (${pct(change)}).`,
      referenceType: 'category',
      referenceId: category.name,
      deduplicationKey: `category_increase:${category.name}:${period}`,
    });
  }

  for (const goal of input.goals) {
    if (goal.status === 'atingido' || goal.percent >= 100) {
      drafts.push({
        type: 'goal_reached',
        severity: 'good',
        title: `${goal.name} foi atingida`,
        message: `A meta ${goal.name} está completa: ${formatAOA(goal.savedCents)} de ${formatAOA(goal.targetCents)}.`,
        referenceType: 'goal',
        referenceId: String(goal.id),
        deduplicationKey: `goal_reached:${goal.id}:${goal.targetCents}`,
      });
      continue;
    }
    if (goal.status === 'em_risco') {
      drafts.push({
        type: 'goal_at_risk',
        severity: 'warn',
        title: `${goal.name} está em risco`,
        message: `${goal.name} está em risco ao ritmo actual. Faltam ${formatAOA(goal.remainingCents)} de ${formatAOA(goal.targetCents)} (${pct(goal.percent)} concluído).`,
        referenceType: 'goal',
        referenceId: String(goal.id),
        deduplicationKey: `goal_at_risk:${goal.id}:${period}`,
      });
      continue;
    }
    if (goal.percent >= GOAL_NEAR_PERCENT) {
      drafts.push({
        type: 'goal_near',
        severity: 'info',
        title: `${goal.name} está perto do objectivo`,
        message: `Já tens ${pct(goal.percent)} da meta ${goal.name}. Faltam ${formatAOA(goal.remainingCents)}.`,
        referenceType: 'goal',
        referenceId: String(goal.id),
        deduplicationKey: `goal_near:${goal.id}:${period}`,
      });
    }
  }

  return drafts.slice(0, 12);
}

export function notificationHref(referenceType: string | null): string {
  if (referenceType === 'budget') return '/app/budgets';
  if (referenceType === 'goal') return '/app/goals';
  if (referenceType === 'category') return '/app/transactions';
  return '/app';
}
