import request from 'supertest';
import type { SuperAgentTest } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { startTestDb } from '../testing/testDb.js';
import { DEMO_EMAIL, demoPlan, seedDemo } from './demo.js';
import { query } from './pool.js';

process.env.JWT_SECRET = 'test-secret-with-enough-length-0123456789';

const app = createApp();
let db: Awaited<ReturnType<typeof startTestDb>>;
const TODAY = '2026-12-20';

beforeAll(async () => { db = await startTestDb(); });
afterAll(async () => { await db.stop(); });

describe('demo plan', () => {
  it('covers three months and never dates anything after today', () => {
    const p = demoPlan(TODAY);
    const months = new Set(p.transactions.map((t) => t.occurred_on.slice(0, 7)));
    expect([...months].sort()).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(p.transactions.every((t) => t.occurred_on <= TODAY)).toBe(true);
    expect(p.recurring.map((r) => r.start_date)).toEqual(['2026-10-01', '2026-10-01', '2026-10-01']);
  });

  it('the food budget of the current month is broken', () => {
    const p = demoPlan(TODAY);
    const food = p.transactions.filter((t) => t.category === 'Alimentação' && t.occurred_on.startsWith('2026-12'));
    const spent = food.reduce((s, t) => s + t.amount_cents, 0);
    const limit = p.budgets.find((b) => b.category === 'Alimentação')!.limit_cents;
    expect(spent).toBeGreaterThan(limit);
  });

  it('works across a year boundary', () => {
    const p = demoPlan('2027-01-15');
    expect(new Set(p.transactions.map((t) => t.occurred_on.slice(0, 7)))).toEqual(new Set(['2026-11', '2026-12', '2027-01']));
    expect(p.goals[0].deadline).toBe('2027-07-28');
  });
});

describe('seedDemo', () => {
  it('creates a usable account and resets it without touching other users', async () => {
    const other = request.agent(app) as unknown as SuperAgentTest;
    await other.post('/api/auth/register').send({ name: 'Outra', email: 'outra@example.ao', password: 'senha1234' }).expect(201);

    const first = await seedDemo('senha-de-teste-123', TODAY);
    const again = await seedDemo('senha-de-teste-123', TODAY);
    expect(again.transactions).toBe(first.transactions);

    const users = await query<{ email: string }>('SELECT email FROM users ORDER BY email');
    expect(users.rows.map((u) => u.email)).toEqual([DEMO_EMAIL, 'outra@example.ao']);

    const agent = request.agent(app) as unknown as SuperAgentTest;
    await agent.post('/api/auth/login').send({ email: DEMO_EMAIL, password: 'senha-de-teste-123' }).expect(200);
    const goals = await agent.get('/api/goals').expect(200);
    const fundo = goals.body.goals.find((g: { name: string }) => g.name === 'Fundo de emergência');
    expect(fundo).toBeTruthy();
    expect(fundo.progress?.status ?? fundo.status).toBe('em_risco');
    const tx = await query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM transactions t JOIN users u ON u.id = t.user_id WHERE u.email = $1 AND t.recurring_id IS NOT NULL`,
      [DEMO_EMAIL]
    );
    expect(tx.rows[0].n).toBe(9); // salário, renda e propinas em 3 meses
  });
});

describe('ensureDemo', () => {
  it('does nothing without a password, creates when missing or incomplete, keeps a complete one', async () => {
    const { ensureDemo } = await import('./demo.js');
    expect(await ensureDemo(undefined)).toBe('skipped');
    await query('DELETE FROM users WHERE email = $1', [DEMO_EMAIL]);
    expect(await ensureDemo('senha-de-teste-123')).toBe('created');
    expect(await ensureDemo('senha-de-teste-123')).toBe('present');
    await query('DELETE FROM goals WHERE user_id = (SELECT id FROM users WHERE email = $1)', [DEMO_EMAIL]);
    expect(await ensureDemo('senha-de-teste-123')).toBe('created');
  });
});
