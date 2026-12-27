import request from 'supertest';
import type { SuperAgentTest } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { startTestDb } from '../testing/testDb.js';

process.env.JWT_SECRET = 'test-secret-with-enough-length-0123456789';

const app = createApp();
let db: Awaited<ReturnType<typeof startTestDb>>;
const MONTH = '2026-03';
const PREVIOUS = '2026-02';

function monthsAhead(months: number): string {
  const date = new Date();
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 10);
}

async function signUp(email: string): Promise<SuperAgentTest> {
  const agent = request.agent(app) as unknown as SuperAgentTest;
  await agent
    .post('/api/auth/register')
    .send({ name: email.split('@')[0], email, password: 'senha1234' })
    .expect(201);
  return agent;
}

async function ids(agent: SuperAgentTest): Promise<{ account: number; category: (name: string) => number }> {
  const accounts = await agent.get('/api/accounts').expect(200);
  const categories = await agent.get('/api/categories').expect(200);
  return {
    account: accounts.body.accounts[0].id as number,
    category: (name: string) =>
      categories.body.categories.find((category: { name: string }) => category.name === name).id as number,
  };
}

async function spend(
  agent: SuperAgentTest,
  category: string,
  amountCents: number,
  occurredOn: string
): Promise<void> {
  const lookup = await ids(agent);
  await agent
    .post('/api/transactions')
    .send({
      account_id: lookup.account,
      category_id: lookup.category(category),
      type: 'expense',
      amount_cents: amountCents,
      occurred_on: occurredOn,
    })
    .expect(201);
}

describe('notifications', () => {
  beforeAll(async () => {
    db = await startTestDb();
  });

  afterAll(async () => {
    await db.stop();
  });

  it('requires a session', async () => {
    await request(app).get('/api/notifications').expect(401);
  });

  it('creates one notice at 80% and does not duplicate it', async () => {
    const agent = await signUp('perto@example.ao');
    const lookup = await ids(agent);
    await agent
      .put('/api/budgets')
      .send({ category_id: lookup.category('Alimentação'), year_month: MONTH, limit_cents: 50_000_00 })
      .expect(200);
    await spend(agent, 'Alimentação', 40_000_00, `${MONTH}-10`);

    const first = await agent.get(`/api/notifications?year_month=${MONTH}`).expect(200);
    const second = await agent.get(`/api/notifications?year_month=${MONTH}`).expect(200);
    const notices = second.body.notifications.filter(
      (notice: { type: string }) => notice.type === 'budget_near_limit'
    );
    expect(notices).toHaveLength(1);
    expect(notices[0].id).toBe(first.body.notifications[0].id);
    expect(notices[0].message).toContain('80%');
    expect(second.body.unread_count).toBe(1);

    await agent.post(`/api/notifications/${notices[0].id}/read`).expect(200);
    const read = await agent.get(`/api/notifications?year_month=${MONTH}`).expect(200);
    expect(read.body.unread_count).toBe(0);
    expect(read.body.notifications[0].read_at).toBeTruthy();
  });

  it('creates a notice when a budget is fully used', async () => {
    const agent = await signUp('estourou@example.ao');
    const lookup = await ids(agent);
    await agent
      .put('/api/budgets')
      .send({ category_id: lookup.category('Energia'), year_month: MONTH, limit_cents: 10_000_00 })
      .expect(200);
    await spend(agent, 'Energia', 10_000_00, `${MONTH}-04`);
    const res = await agent.get(`/api/notifications?year_month=${MONTH}`).expect(200);
    expect(res.body.notifications.some((notice: { type: string }) => notice.type === 'budget_exceeded')).toBe(
      true
    );
  });

  it('notices a real increase against the previous month', async () => {
    const agent = await signUp('subiu@example.ao');
    await spend(agent, 'Transporte', 20_000_00, `${PREVIOUS}-10`);
    await spend(agent, 'Transporte', 60_000_00, `${MONTH}-10`);
    const res = await agent.get(`/api/notifications?year_month=${MONTH}`).expect(200);
    const types = res.body.notifications.map((notice: { type: string }) => notice.type);
    expect(types).toContain('expense_increase');
    expect(types).toContain('category_increase');
  });

  it('notices a goal that is close and one that is off pace', async () => {
    const close = await signUp('meta-perto@example.ao');
    const today = new Date().toISOString().slice(0, 10);
    const created = await close
      .post('/api/goals')
      .send({ name: 'Viagem', target_cents: 100_000_00, deadline: monthsAhead(24) })
      .expect(201);
    await close
      .post(`/api/goals/${created.body.goal.id}/contributions`)
      .send({ amount_cents: 85_000_00, occurred_on: today })
      .expect(201);
    const near = await close.get(`/api/notifications?year_month=${MONTH}`).expect(200);
    expect(near.body.notifications.some((notice: { type: string }) => notice.type === 'goal_near')).toBe(true);

    const risk = await signUp('meta-risco@example.ao');
    const late = await risk
      .post('/api/goals')
      .send({ name: 'Casa', target_cents: 100_000_00, deadline: today })
      .expect(201);
    await risk
      .post(`/api/goals/${late.body.goal.id}/contributions`)
      .send({ amount_cents: 10_000_00, occurred_on: today })
      .expect(201);
    const behind = await risk.get(`/api/notifications?year_month=${MONTH}`).expect(200);
    expect(behind.body.notifications.some((notice: { type: string }) => notice.type === 'goal_at_risk')).toBe(
      true
    );
  });

  it('marks every unread notice and hides other people', async () => {
    const ana = await signUp('ana-aviso@example.ao');
    const lookup = await ids(ana);
    await ana
      .put('/api/budgets')
      .send({ category_id: lookup.category('Saúde'), year_month: MONTH, limit_cents: 10_000_00 })
      .expect(200);
    await spend(ana, 'Saúde', 9_000_00, `${MONTH}-08`);
    const hers = await ana.get(`/api/notifications?year_month=${MONTH}`).expect(200);
    expect(hers.body.unread_count).toBeGreaterThan(0);
    const id = hers.body.notifications[0].id as number;

    const bruno = await signUp('bruno-aviso@example.ao');
    await bruno.post(`/api/notifications/${id}/read`).expect(404);
    const his = await bruno.get(`/api/notifications?year_month=${MONTH}`).expect(200);
    expect(his.body.notifications).toEqual([]);

    await ana.post('/api/notifications/read-all').expect(200);
    const cleared = await ana.get(`/api/notifications?year_month=${MONTH}`).expect(200);
    expect(cleared.body.unread_count).toBe(0);
    expect(cleared.body.notifications[0].title).toContain('Saúde');
  });
});
