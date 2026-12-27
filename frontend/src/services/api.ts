import { parseSseBuffer } from '../utils/sse';

// In production the API lives behind /api on this same origin (Vercel rewrites
// it to the Render service), which keeps the session cookie first-party.
const API_URL =
  import.meta.env.VITE_API_URL ?? (import.meta.env.DEV ? 'http://localhost:4000' : '');

export type User = { id: number; email: string; name: string };

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || 'Pedido falhou');
  }
  return data as T;
}

export const api = {
  register: (body: { name: string; email: string; password: string }) =>
    request<{ user: User }>('/api/auth/register', { method: 'POST', body: JSON.stringify(body) }),
  login: (body: { email: string; password: string }) =>
    request<{ user: User }>('/api/auth/login', { method: 'POST', body: JSON.stringify(body) }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  // Answers 200 with a null user when there is no session, so a plain visit to
  // a public page does not log a failed request.
  me: () => request<{ user: User | null }>('/api/auth/me'),
  accounts: () => request<{ accounts: Array<{ id: number; name: string; kind: string }> }>('/api/accounts'),
  categories: () =>
    request<{ categories: Array<{ id: number; name: string; kind: string }> }>('/api/categories'),
  transactions: (q: string) =>
    request<{ transactions: Transaction[] }>(`/api/transactions${q}`),
  createTransaction: (body: unknown) =>
    request<{ transaction: Transaction }>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteTransaction: (id: number) =>
    request<{ ok: boolean }>(`/api/transactions/${id}`, { method: 'DELETE' }),
  importTransactions: async (csv: string, dryRun: boolean): Promise<ImportReport> => {
    const res = await fetch(`${API_URL}/api/transactions/import`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csv, dry_run: dryRun }),
    });
    const data = await res.json().catch(() => ({}));
    // 422 carries the per-line report the UI needs to show, so it is not an error here.
    if (!res.ok && res.status !== 422) {
      throw new Error((data as { error?: string }).error || 'Importação falhou');
    }
    return data as ImportReport;
  },
  downloadTransactionsCsv: async (q: string): Promise<void> => {
    const res = await fetch(`${API_URL}/api/transactions/export${q}`, {
      credentials: 'include',
    });
    if (!res.ok) throw new Error('Não foi possível exportar os movimentos.');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `fintrack-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  },
  dashboard: (yearMonth: string) =>
    request<Dashboard>(`/api/dashboard?year_month=${encodeURIComponent(yearMonth)}`),
  insights: (yearMonth: string) =>
    request<InsightsResponse>(`/api/insights?year_month=${encodeURIComponent(yearMonth)}`),
  narration: (yearMonth: string) =>
    request<Narration>(`/api/insights/narration?year_month=${encodeURIComponent(yearMonth)}`),
  budgets: (yearMonth: string) =>
    request<BudgetsResponse>(`/api/budgets?year_month=${encodeURIComponent(yearMonth)}`),
  upsertBudget: (body: unknown) =>
    request<{ budget: unknown }>('/api/budgets', { method: 'PUT', body: JSON.stringify(body) }),
  recurring: () => request<{ rules: RecurringRule[] }>('/api/recurring'),
  createRecurring: (body: {
    name: string;
    account_id: number;
    category_id: number;
    type: 'income' | 'expense';
    amount_cents: number;
    day_of_month: number;
    start_date: string;
    end_date: string | null;
  }) =>
    request<{ rule: { id: number } }>('/api/recurring', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  toggleRecurring: (id: number, active: boolean) =>
    request<{ rule: { id: number; active: boolean } }>(`/api/recurring/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    }),
  deleteRecurring: (id: number) =>
    request<{ ok: boolean }>(`/api/recurring/${id}`, { method: 'DELETE' }),
  runRecurring: () => request<{ created: number }>('/api/recurring/run', { method: 'POST' }),
  goals: () => request<{ goals: Goal[] }>('/api/goals'),
  createGoal: (body: { name: string; target_cents: number; deadline: string | null }) =>
    request<{ goal: { id: number } }>('/api/goals', { method: 'POST', body: JSON.stringify(body) }),
  addGoalContribution: (
    goalId: number,
    body: { amount_cents: number; occurred_on: string }
  ) =>
    request<{ contribution: unknown }>(`/api/goals/${goalId}/contributions`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteGoal: (id: number) => request<{ ok: boolean }>(`/api/goals/${id}`, { method: 'DELETE' }),
  reportByCategory: (from: string, to: string) =>
    request<{ rows: Array<{ name: string; type: string; total_cents: number }> }>(
      `/api/reports/by-category?from=${from}&to=${to}`
    ),
  conversations: () =>
    request<{ conversations: ChatConversation[] }>('/api/ai/conversations'),
  conversationMessages: (id: number) =>
    request<{ messages: ChatMessage[] }>(`/api/ai/conversations/${id}/messages`),
  notifications: () =>
    request<{ notifications: AppNotification[]; unread_count: number }>('/api/notifications'),
  markNotificationRead: (id: number) =>
    request<{ ok: boolean }>(`/api/notifications/${id}/read`, { method: 'POST' }),
  markAllNotificationsRead: () =>
    request<{ ok: boolean; updated: number }>('/api/notifications/read-all', { method: 'POST' }),
  streamChat: (
    body: { message: string; conversation_id?: number },
    onEvent: (event: ChatStreamEvent) => void,
    signal?: AbortSignal
  ) => streamChat(body, onEvent, signal),
};

export type InsightSeverity = 'risk' | 'warn' | 'info' | 'good';

export type Insight = {
  id: string;
  severity: InsightSeverity;
  title: string;
  detail: string;
  facts: Record<string, string | number>;
};

export type InsightsResponse = {
  year_month: string;
  metrics: {
    income_cents: number;
    expense_cents: number;
    net_cents: number;
    saving_rate: number | null;
    previous_expense_cents: number;
    expense_change_percent: number | null;
    commitments_due_cents: number;
    available_after_commitments_cents: number;
    top_category: { name: string; amount_cents: number; share_percent: number } | null;
  };
  insights: Insight[];
};

export type Narration = {
  year_month: string;
  text: string;
  /** 'model' when a language model wrote it, 'deterministic' when the API did. */
  source: 'model' | 'deterministic';
  provider: string | null;
};

export type ChatConversation = {
  id: number;
  title: string;
  created_at: string;
  last_message_at: string | null;
};

export type ChatMessage = {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
};

export type ChatStreamEvent =
  | { event: 'meta'; conversation_id: number }
  | { event: 'status'; text: string }
  | { event: 'delta'; text: string }
  | { event: 'replace'; text: string }
  | { event: 'done'; conversation_id: number; source: string }
  | { event: 'error'; error: string };

export type AppNotification = {
  id: number;
  type: string;
  title: string;
  message: string;
  severity: InsightSeverity;
  read_at: string | null;
  reference_type: string | null;
  reference_id: string | null;
  created_at: string;
  href: string;
};

const ASSISTANT_UNAVAILABLE =
  'Não foi possível obter uma resposta da assistente neste momento. Tenta novamente dentro de alguns instantes.';

async function streamChat(
  body: { message: string; conversation_id?: number },
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`${API_URL}/api/ai/chat`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || ASSISTANT_UNAVAILABLE);
  }
  if (!res.body) throw new Error(ASSISTANT_UNAVAILABLE);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSseBuffer(buffer);
    buffer = parsed.rest;
    for (const frame of parsed.events) {
      const data = JSON.parse(frame.data) as Record<string, unknown>;
      onEvent({ event: frame.event, ...data } as ChatStreamEvent);
    }
  }
}

export type ImportIssue = { line: number; message: string };

export type ImportReport = {
  total: number;
  valid: number;
  imported: number;
  issues: ImportIssue[];
  max_rows?: number;
  dry_run?: boolean;
};

export type Transaction = {
  id: number;
  type: 'income' | 'expense';
  amount_cents: number;
  occurred_on: string;
  notes: string | null;
  category_name: string;
  account_name: string;
  category_id: number;
  account_id: number;
};

export type Dashboard = {
  year_month: string;
  balance_cents: number;
  income_cents: number;
  expense_cents: number;
  net_cents: number;
  by_category: Array<{ name: string; total_cents: number }>;
  recent: Array<{
    id: number;
    type: string;
    amount_cents: number;
    occurred_on: string;
    notes: string | null;
    category_name: string;
  }>;
};

export type RecurringRule = {
  id: number;
  name: string;
  type: 'income' | 'expense';
  amount_cents: number;
  day_of_month: number;
  start_date: string;
  end_date: string | null;
  active: boolean;
  last_run_on: string | null;
  category_name: string;
  account_name: string;
  next_occurrence: string | null;
};

export type GoalStatus = 'atingido' | 'em_dia' | 'em_risco' | 'sem_prazo';

export type Goal = {
  id: number;
  name: string;
  target_cents: number;
  deadline: string | null;
  saved_cents: number;
  pace_cents: number | null;
  percent: number;
  remainingCents: number;
  monthsRemaining: number | null;
  requiredMonthlyCents: number | null;
  status: GoalStatus;
};

export type BudgetsResponse = {
  year_month: string;
  budgets: Array<{
    id: number;
    category_id: number;
    category_name: string;
    limit_cents: number;
    spent_cents: number;
    remaining_cents: number;
    percent_used: number;
  }>;
};
