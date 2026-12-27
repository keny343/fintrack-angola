/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../services/api';
import { AssistantPage } from './AssistantPage';

vi.mock('../services/api', () => ({
  api: {
    conversations: vi.fn(async () => ({ conversations: [] })),
    insights: vi.fn(async () => ({
      year_month: '2026-10',
      metrics: {},
      insights: [{ id: 'budget-near-Alimentação' }],
    })),
    conversationMessages: vi.fn(async () => ({ messages: [] })),
    streamChat: vi.fn(),
  },
}));

describe('AssistantPage', () => {
  beforeEach(() => {
    vi.mocked(api.streamChat).mockReset();
    vi.mocked(api.streamChat).mockImplementation(async (_body, onEvent) => {
      onEvent({ event: 'meta', conversation_id: 4 });
      onEvent({ event: 'status', text: 'A assistente está a responder…' });
      onEvent({ event: 'delta', text: 'Os orçamentos estão no painel.' });
      onEvent({ event: 'done', conversation_id: 4, source: 'model' });
    });
  });

  afterEach(() => cleanup());

  it('shows an empty state and streams a suggestion', async () => {
    render(<AssistantPage />);
    const suggestion = await screen.findByRole('button', { name: 'Como estão os meus orçamentos?' });
    fireEvent.click(suggestion);
    expect(await screen.findByText('Os orçamentos estão no painel.')).toBeTruthy();
    expect(api.streamChat).toHaveBeenCalledWith(
      { message: 'Como estão os meus orçamentos?' },
      expect.any(Function)
    );
  });

  it('sends with Enter and keeps Shift+Enter in the field', async () => {
    render(<AssistantPage />);
    const input = await screen.findByLabelText('Mensagem para a assistente');
    fireEvent.change(input, { target: { value: 'Quanto gastei este mês?' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(api.streamChat).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(api.streamChat).toHaveBeenCalled());
  });

  it('offers a retry when the assistant fails', async () => {
    vi.mocked(api.streamChat).mockRejectedValue(new Error('Não foi possível obter uma resposta da assistente neste momento. Tenta novamente dentro de alguns instantes.'));
    render(<AssistantPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Como estão os meus orçamentos?' }));
    expect(await screen.findByRole('button', { name: 'Tentar novamente' })).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('starts a fresh thread', async () => {
    render(<AssistantPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Como estão os meus orçamentos?' }));
    expect(await screen.findByText('Os orçamentos estão no painel.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Nova conversa' }));
    expect(screen.queryByText('Os orçamentos estão no painel.')).toBeNull();
    expect(screen.getByText('Escolhe uma pergunta ou escreve a tua.')).toBeTruthy();
  });
});
