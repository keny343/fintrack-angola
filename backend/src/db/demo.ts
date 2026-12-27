import bcrypt from 'bcryptjs';
import { query } from './pool.js';
import { runRecurring } from '../services/recurring.js';

/**
 * Demo account: three months of history (current month and the two before it),
 * a food budget already broken this month, an emergency fund behind the pace it
 * needs, and two fixed bills as recurring rules. Dates are relative to `today`,
 * so the demo always looks current.
 */

export const DEMO_EMAIL = 'adnircio@fintrack.ao';
export const DEMO_NAME = 'Adnírcio Inocêncio';

const kz = (amount: number) => amount * 100; // whole kwanzas → centavos

type DemoTx = {
  type: 'income' | 'expense';
  category: string;
  account: 'Numerário' | 'Conta bancária';
  amount_cents: number;
  occurred_on: string;
  notes: string;
};

export type DemoPlan = {
  transactions: DemoTx[];
  recurring: Array<{
    name: string;
    type: 'income' | 'expense';
    category: string;
    account: 'Numerário' | 'Conta bancária';
    amount_cents: number;
    day_of_month: number;
    start_date: string;
  }>;
  budgets: Array<{ category: string; year_month: string; limit_cents: number }>;
  goals: Array<{
    name: string;
    target_cents: number;
    deadline: string;
    contributions: Array<{ amount_cents: number; occurred_on: string; notes: string }>;
  }>;
};

function monthOffset(todayIso: string, offset: number): { y: number; m: number; ym: string } {
  const [y0, m0] = todayIso.slice(0, 7).split('-').map(Number);
  const idx = y0 * 12 + (m0 - 1) + offset;
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  return { y, m, ym: `${y}-${String(m).padStart(2, '0')}` };
}

/** A day of a month (offset from today's month), never after today. */
function day(todayIso: string, offset: number, d: number): string | null {
  const { y, m, ym } = monthOffset(todayIso, offset);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const iso = `${ym}-${String(Math.min(d, last)).padStart(2, '0')}`;
  return iso <= todayIso ? iso : null;
}

/** Pure description of the demo data for a given day. */
export function demoPlan(todayIso: string): DemoPlan {
  const transactions: DemoTx[] = [];
  const add = (offset: number, d: number, tx: Omit<DemoTx, 'occurred_on'>) => {
    const occurred_on = day(todayIso, offset, d);
    if (occurred_on) transactions.push({ ...tx, occurred_on });
  };

  for (const offset of [-2, -1, 0]) {
    const atual = offset === 0;
    add(offset, 2, { type: 'income', category: 'Freelance', account: 'Conta bancária', amount_cents: kz(offset === -1 ? 85000 : 60000), notes: 'Projecto de website' });
    // Food: the current month goes over the 70 000 Kz budget.
    const comida = atual ? [21500, 18900, 24300, 16800] : [17200, 15400, 19800, 12600];
    [1, 7, 12, 17].forEach((d, i) => add(offset, d, { type: 'expense', category: 'Alimentação', account: i % 2 ? 'Numerário' : 'Conta bancária', amount_cents: kz(comida[i]), notes: i % 2 ? 'Mercado' : 'Supermercado' }));
    [3, 10, 15].forEach((d) => add(offset, d, { type: 'expense', category: 'Transporte', account: 'Numerário', amount_cents: kz(6500), notes: 'Táxi e candongueiro' }));
    add(offset, 6, { type: 'expense', category: 'Telecomunicações', account: 'Conta bancária', amount_cents: kz(9500), notes: 'Dados móveis' });
    add(offset, 8, { type: 'expense', category: 'Energia', account: 'Conta bancária', amount_cents: kz(offset === -2 ? 14200 : 12800), notes: 'ENDE' });
    add(offset, 9, { type: 'expense', category: 'Água', account: 'Numerário', amount_cents: kz(5400), notes: 'EPAL' });
    add(offset, 14, { type: 'expense', category: 'Entretenimento', account: 'Numerário', amount_cents: kz(atual ? 8000 : 12500), notes: 'Saída de fim-de-semana' });
    if (offset === -1) add(offset, 20, { type: 'expense', category: 'Saúde', account: 'Conta bancária', amount_cents: kz(18000), notes: 'Consulta e farmácia' });
  }

  const inicio = monthOffset(todayIso, -2).ym;
  const recurring: DemoPlan['recurring'] = [
    { name: 'Salário', type: 'income', category: 'Salário', account: 'Conta bancária', amount_cents: kz(450000), day_of_month: 1, start_date: `${inicio}-01` },
    { name: 'Renda da casa', type: 'expense', category: 'Habitação', account: 'Conta bancária', amount_cents: kz(120000), day_of_month: 5, start_date: `${inicio}-01` },
    { name: 'Propinas da universidade', type: 'expense', category: 'Educação / Propinas', account: 'Conta bancária', amount_cents: kz(45000), day_of_month: 10, start_date: `${inicio}-01` },
  ];

  const mes = monthOffset(todayIso, 0).ym;
  const budgets = [
    { category: 'Alimentação', year_month: mes, limit_cents: kz(70000) },
    { category: 'Transporte', year_month: mes, limit_cents: kz(25000) },
    { category: 'Entretenimento', year_month: mes, limit_cents: kz(15000) },
  ];

  // Emergency fund: 600 000 Kz in 6 months needs ~100 000 a month; the user saves 30 000.
  const prazo = monthOffset(todayIso, 6);
  const goals: DemoPlan['goals'] = [
    {
      name: 'Fundo de emergência',
      target_cents: kz(600000),
      deadline: `${prazo.ym}-28`,
      contributions: [-2, -1, 0]
        .map((o) => day(todayIso, o, 3))
        .filter((d): d is string => !!d)
        .map((occurred_on) => ({ amount_cents: kz(30000), occurred_on, notes: 'Transferência mensal' })),
    },
    {
      name: 'Portátil novo',
      target_cents: kz(250000),
      deadline: `${monthOffset(todayIso, 4).ym}-15`,
      contributions: [-2, -1, 0]
        .map((o) => day(todayIso, o, 4))
        .filter((d): d is string => !!d)
        .map((occurred_on) => ({ amount_cents: kz(45000), occurred_on, notes: 'Poupança' })),
    },
  ];

  return { transactions, recurring, budgets, goals };
}

/**
 * Creates the demo account, or resets it if it exists: deletes only that user's
 * rows (cascade) and writes the plan again. Never touches other users.
 */
export async function seedDemo(password: string, todayIso = new Date().toISOString().slice(0, 10)) {
  if (!password || password.length < 8) throw new Error('A palavra-passe da demo precisa de pelo menos 8 caracteres.');
  const plan = demoPlan(todayIso);

  await query('DELETE FROM users WHERE email = $1', [DEMO_EMAIL]);
  const hash = await bcrypt.hash(password, 12);
  const user = (await query<{ id: number }>(
    'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id',
    [DEMO_NAME, DEMO_EMAIL, hash]
  )).rows[0];

  const accounts: Record<string, number> = {};
  for (const [name, kind] of [['Numerário', 'cash'], ['Conta bancária', 'bank']] as const) {
    const r = await query<{ id: number }>(
      'INSERT INTO accounts (user_id, name, kind) VALUES ($1, $2, $3) RETURNING id',
      [user.id, name, kind]
    );
    accounts[name] = r.rows[0].id;
  }

  const cats = await query<{ id: number; name: string; kind: string }>(
    'SELECT id, name, kind FROM categories WHERE user_id IS NULL'
  );
  const cat = (name: string, type: string) => {
    const c = cats.rows.find((x) => x.name === name && (x.kind === type || x.kind === 'both'));
    if (!c) throw new Error(`Categoria de sistema em falta: ${name}`);
    return c.id;
  };

  for (const t of plan.transactions) {
    await query(
      `INSERT INTO transactions (user_id, account_id, category_id, type, amount_cents, occurred_on, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [user.id, accounts[t.account], cat(t.category, t.type), t.type, t.amount_cents, t.occurred_on, t.notes]
    );
  }
  for (const r of plan.recurring) {
    await query(
      `INSERT INTO recurring_transactions
         (user_id, account_id, category_id, name, type, amount_cents, day_of_month, start_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [user.id, accounts[r.account], cat(r.category, r.type), r.name, r.type, r.amount_cents, r.day_of_month, r.start_date]
    );
  }
  // The recurring rules materialize their own transactions, exactly as on login.
  const { created } = await runRecurring(user.id, todayIso);

  for (const b of plan.budgets) {
    await query(
      'INSERT INTO budgets (user_id, category_id, year_month, limit_cents) VALUES ($1, $2, $3, $4)',
      [user.id, cat(b.category, 'expense'), b.year_month, b.limit_cents]
    );
  }
  for (const g of plan.goals) {
    const goal = (await query<{ id: number }>(
      'INSERT INTO goals (user_id, name, target_cents, deadline) VALUES ($1, $2, $3, $4) RETURNING id',
      [user.id, g.name, g.target_cents, g.deadline]
    )).rows[0];
    for (const c of g.contributions) {
      await query(
        'INSERT INTO goal_contributions (goal_id, user_id, amount_cents, occurred_on, notes) VALUES ($1, $2, $3, $4, $5)',
        [goal.id, user.id, c.amount_cents, c.occurred_on, c.notes]
      );
    }
  }

  return {
    userId: user.id,
    transactions: plan.transactions.length + created,
    recurring: plan.recurring.length,
    budgets: plan.budgets.length,
    goals: plan.goals.length,
  };
}

/**
 * On boot (when DEMO_PASSWORD is set): creates the demo account if it is missing
 * or incomplete. The goals are written last, so an account without them was cut
 * off half-way and is rebuilt. An existing, complete demo is left alone, so other
 * people's edits survive restarts.
 */
export async function ensureDemo(password: string | undefined): Promise<'skipped' | 'present' | 'created'> {
  if (!password) return 'skipped';
  const r = await query<{ goals: number }>(
    `SELECT COUNT(g.id)::int AS goals FROM users u LEFT JOIN goals g ON g.user_id = u.id WHERE u.email = $1`,
    [DEMO_EMAIL]
  );
  if (r.rows.length && r.rows[0].goals > 0) return 'present';
  await seedDemo(password);
  return 'created';
}
