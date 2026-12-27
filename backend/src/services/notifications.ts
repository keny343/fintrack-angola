/**
 * Persists deterministic notices for the signed-in user.
 * The same event in the same month updates the unread copy instead of
 * inserting another row.
 */

import { query } from '../db/pool.js';
import { goalProgress, monthlyPaceCents, type GoalStatus } from '../domain/goals.js';
import {
  buildNotificationDrafts,
  notificationHref,
  type NotificationDraft,
  type NotificationInput,
} from '../domain/notifications.js';
import { audit } from '../middleware/auth.js';

function previousMonth(yearMonth: string): string {
  const [year, month] = yearMonth.split('-').map(Number);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
}

function isoDate(value: string | Date | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

export async function loadNotificationInput(
  userId: number,
  yearMonth: string,
  todayIso: string
): Promise<NotificationInput> {
  const previous = previousMonth(yearMonth);
  const [totals, categories, budgets, goals] = await Promise.all([
    query<{ month: string; total: string }>(
      `SELECT to_char(occurred_on, 'YYYY-MM') AS month,
              COALESCE(SUM(amount_cents), 0)::text AS total
       FROM transactions
       WHERE user_id = $1 AND type = 'expense' AND to_char(occurred_on, 'YYYY-MM') IN ($2, $3)
       GROUP BY month`,
      [userId, yearMonth, previous]
    ),
    query<{ name: string; current_cents: number; previous_cents: number }>(
      `SELECT c.name,
              COALESCE(SUM(t.amount_cents) FILTER (WHERE to_char(t.occurred_on, 'YYYY-MM') = $2), 0)::int
                AS current_cents,
              COALESCE(SUM(t.amount_cents) FILTER (WHERE to_char(t.occurred_on, 'YYYY-MM') = $3), 0)::int
                AS previous_cents
       FROM transactions t
       JOIN categories c ON c.id = t.category_id
       WHERE t.user_id = $1 AND t.type = 'expense'
         AND to_char(t.occurred_on, 'YYYY-MM') IN ($2, $3)
       GROUP BY c.name`,
      [userId, yearMonth, previous]
    ),
    query<{ category_id: number; category_name: string; limit_cents: number; spent_cents: string }>(
      `SELECT b.category_id, c.name AS category_name, b.limit_cents,
              COALESCE((
                SELECT SUM(t.amount_cents)
                FROM transactions t
                WHERE t.user_id = b.user_id AND t.category_id = b.category_id
                  AND t.type = 'expense' AND to_char(t.occurred_on, 'YYYY-MM') = b.year_month
              ), 0)::text AS spent_cents
       FROM budgets b
       JOIN categories c ON c.id = b.category_id
       WHERE b.user_id = $1 AND b.year_month = $2`,
      [userId, yearMonth]
    ),
    query<{
      id: number;
      name: string;
      target_cents: number;
      deadline: string | Date | null;
      saved_cents: number;
      first_contribution_on: string | Date | null;
    }>(
      `SELECT g.id, g.name, g.target_cents, g.deadline,
              COALESCE(SUM(gc.amount_cents), 0)::int AS saved_cents,
              MIN(gc.occurred_on) AS first_contribution_on
       FROM goals g
       LEFT JOIN goal_contributions gc ON gc.goal_id = g.id AND gc.user_id = g.user_id
       WHERE g.user_id = $1
       GROUP BY g.id`,
      [userId]
    ),
  ]);

  const total = (month: string) => Number(totals.rows.find((row) => row.month === month)?.total ?? 0);

  return {
    yearMonth,
    expense: { currentCents: total(yearMonth), previousCents: total(previous) },
    categories: categories.rows.map((category) => ({
      name: category.name,
      currentCents: category.current_cents,
      previousCents: category.previous_cents,
    })),
    budgets: budgets.rows.map((budget) => ({
      categoryId: budget.category_id,
      categoryName: budget.category_name,
      limitCents: budget.limit_cents,
      spentCents: Number(budget.spent_cents),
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
        id: goal.id,
        name: goal.name,
        status: progress.status as GoalStatus,
        percent: progress.percent,
        savedCents: goal.saved_cents,
        targetCents: goal.target_cents,
        remainingCents: progress.remainingCents,
      };
    }),
  };
}

async function upsertDraft(userId: number, draft: NotificationDraft): Promise<'created' | 'updated' | 'kept'> {
  const inserted = await query<{ id: number }>(
    `INSERT INTO notifications (
       user_id, type, title, message, severity, reference_type, reference_id, deduplication_key
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (user_id, deduplication_key) DO NOTHING
     RETURNING id`,
    [
      userId,
      draft.type,
      draft.title,
      draft.message,
      draft.severity,
      draft.referenceType,
      draft.referenceId,
      draft.deduplicationKey,
    ]
  );
  if (inserted.rows.length) return 'created';

  const updated = await query<{ id: number }>(
    `UPDATE notifications
     SET title = $3, message = $4, severity = $5
     WHERE user_id = $1 AND deduplication_key = $2 AND read_at IS NULL AND message IS DISTINCT FROM $4
     RETURNING id`,
    [userId, draft.deduplicationKey, draft.title, draft.message, draft.severity]
  );
  return updated.rows.length ? 'updated' : 'kept';
}

export async function syncNotifications(
  userId: number,
  yearMonth: string,
  todayIso: string = new Date().toISOString().slice(0, 10)
): Promise<void> {
  const input = await loadNotificationInput(userId, yearMonth, todayIso);
  const drafts = buildNotificationDrafts(input);
  for (const draft of drafts) {
    const outcome = await upsertDraft(userId, draft);
    if (outcome === 'created') {
      await audit(userId, 'notification.created', {
        type: draft.type,
        reference_type: draft.referenceType,
        reference_id: draft.referenceId,
      });
    }
  }
}

export type NotificationRow = {
  id: number;
  type: string;
  title: string;
  message: string;
  severity: string;
  read_at: string | null;
  reference_type: string | null;
  reference_id: string | null;
  created_at: string;
  href: string;
};

export async function listNotifications(userId: number, yearMonth: string, todayIso?: string) {
  await syncNotifications(userId, yearMonth, todayIso);
  const rows = await query<Omit<NotificationRow, 'href'>>(
    `SELECT id, type, title, message, severity, read_at, reference_type, reference_id, created_at
     FROM notifications
     WHERE user_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 50`,
    [userId]
  );
  const unread = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
    [userId]
  );
  return {
    notifications: rows.rows.map((row) => ({ ...row, href: notificationHref(row.reference_type) })),
    unread_count: Number(unread.rows[0]?.count ?? 0),
  };
}

export async function markNotificationRead(userId: number, id: number): Promise<boolean> {
  const owned = await query<{ id: number }>(
    'SELECT id FROM notifications WHERE id = $1 AND user_id = $2',
    [id, userId]
  );
  if (!owned.rows.length) return false;
  await query(
    `UPDATE notifications SET read_at = COALESCE(read_at, NOW()) WHERE id = $1 AND user_id = $2`,
    [id, userId]
  );
  await audit(userId, 'notification.read', { id });
  return true;
}

export async function markAllNotificationsRead(userId: number): Promise<number> {
  const updated = await query<{ id: number }>(
    `UPDATE notifications SET read_at = NOW()
     WHERE user_id = $1 AND read_at IS NULL
     RETURNING id`,
    [userId]
  );
  if (updated.rows.length) {
    await audit(userId, 'notification.read', { all: true, count: updated.rows.length });
  }
  return updated.rows.length;
}
