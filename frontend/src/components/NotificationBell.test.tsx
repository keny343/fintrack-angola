/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotificationBell } from './NotificationBell';
import { api } from '../services/api';

vi.mock('../services/api', () => ({
  api: {
    notifications: vi.fn(),
    markNotificationRead: vi.fn(async () => ({ ok: true })),
    markAllNotificationsRead: vi.fn(async () => ({ ok: true, updated: 1 })),
  },
}));

const notice = {
  id: 3,
  type: 'budget_near_limit',
  title: 'Alimentação está perto do limite',
  message: 'Já utilizaste 80% do orçamento de Alimentação este mês.',
  severity: 'warn' as const,
  read_at: null,
  reference_type: 'budget',
  reference_id: '4',
  created_at: '2026-10-01T00:00:00.000Z',
  href: '/app/budgets',
};

describe('NotificationBell', () => {
  afterEach(() => cleanup());

  it('shows the unread count, the notice, and marks them all read', async () => {
    vi.mocked(api.notifications).mockResolvedValue({ notifications: [notice], unread_count: 1 });
    render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Notificações, 1 por ler' }));
    expect(await screen.findByText('Alimentação está perto do limite')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Marcar todas' }));
    await waitFor(() => expect(api.markAllNotificationsRead).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Notificações' })).toBeTruthy();
  });

  it('shows an empty state', async () => {
    vi.mocked(api.notifications).mockResolvedValue({ notifications: [], unread_count: 0 });
    render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Notificações' }));
    expect(await screen.findByText('Sem notificações por agora.')).toBeTruthy();
  });

  it('shows an error without taking down the page', async () => {
    vi.mocked(api.notifications).mockRejectedValue(new Error('Pedido falhou'));
    render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Notificações' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Pedido falhou');
  });
});
