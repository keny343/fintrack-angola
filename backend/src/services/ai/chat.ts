/**
 * One authenticated turn of the assistant.
 *
 * The model is asked only after the user's own figures are loaded. The answer
 * is kept when every number in it was already in that context; otherwise the
 * caller receives a sentence with no new figures.
 */

import { query } from '../../db/pool.js';
import {
  ASSISTANT_REFUSAL,
  ASSISTANT_UNAVAILABLE,
  ASSISTANT_UNSAFE,
  buildChatRequest,
  CHAT_HISTORY_LIMIT,
  isPromptInjection,
  leaksSecret,
  type ChatTurn,
  type FinancialContext,
} from '../../domain/chat.js';
import { checkNarration } from '../../domain/narration.js';
import { audit } from '../../middleware/auth.js';
import { loadFinancialContext } from './context.js';
import { chatMaxTokens, chatTimeoutMs, createAiProvider, type AiProvider } from './provider.js';
import { reserveAiCall } from './quota.js';

export class ChatError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export type ChatSource = 'model' | 'rejected' | 'refused' | 'unavailable';

export type PreparedChat = {
  userId: number;
  conversationId: number;
  message: string;
  history: ChatTurn[];
  context: FinancialContext;
  source: ChatSource | null;
  text: string | null;
};

function titleFrom(message: string): string {
  const clean = message.replace(/\s+/g, ' ').trim();
  return clean.length > 72 ? `${clean.slice(0, 69)}…` : clean;
}

async function ownConversation(userId: number, conversationId: number): Promise<boolean> {
  const found = await query<{ id: number }>(
    'SELECT id FROM chat_conversations WHERE id = $1 AND user_id = $2',
    [conversationId, userId]
  );
  return found.rows.length > 0;
}

export async function conversationOwned(userId: number, conversationId: number): Promise<boolean> {
  return ownConversation(userId, conversationId);
}

export async function prepareChat(input: {
  userId: number;
  message: string;
  conversationId?: number;
  yearMonth: string;
  todayIso?: string;
}): Promise<PreparedChat> {
  let conversationId = input.conversationId;
  if (conversationId !== undefined) {
    const owns = await ownConversation(input.userId, conversationId);
    if (!owns) throw new ChatError('Conversa não encontrada.', 404);
  } else {
    const created = await query<{ id: number }>(
      `INSERT INTO chat_conversations (user_id, title) VALUES ($1, $2) RETURNING id`,
      [input.userId, titleFrom(input.message)]
    );
    conversationId = created.rows[0].id;
  }

  await query(
    `INSERT INTO chat_messages (conversation_id, user_id, role, content)
     VALUES ($1, $2, 'user', $3)`,
    [conversationId, input.userId, input.message]
  );

  const prior = await query<{ role: 'user' | 'assistant'; content: string }>(
    `SELECT role, content
     FROM chat_messages
     WHERE conversation_id = $1 AND user_id = $2
     ORDER BY created_at DESC, id DESC
     LIMIT $3`,
    [conversationId, input.userId, CHAT_HISTORY_LIMIT + 1]
  );
  const history = prior.rows
    .reverse()
    .filter((row) => row.role === 'user' || row.role === 'assistant')
    .slice(0, -1);

  if (isPromptInjection(input.message)) {
    await storeAssistant(conversationId, input.userId, ASSISTANT_REFUSAL);
    await audit(input.userId, 'ai.chat.rejected', { conversation_id: conversationId, reason: 'injection' });
    return {
      userId: input.userId,
      conversationId,
      message: input.message,
      history,
      context: emptyContext(input.yearMonth),
      source: 'refused',
      text: ASSISTANT_REFUSAL,
    };
  }

  const context = await loadFinancialContext(input.userId, input.yearMonth, input.todayIso);
  return {
    userId: input.userId,
    conversationId,
    message: input.message,
    history,
    context,
    source: null,
    text: null,
  };
}

function emptyContext(yearMonth: string): FinancialContext {
  return {
    yearMonth,
    monthLabel: yearMonth,
    previousMonthLabel: yearMonth,
    balanceCents: 0,
    incomeCents: 0,
    expenseCents: 0,
    netCents: 0,
    previousExpenseCents: 0,
    expenseChangePercent: null,
    savingRate: null,
    commitmentsDueCents: 0,
    categories: [],
    budgets: [],
    goals: [],
    topExpenses: [],
  };
}

function failureReason(error: unknown): string {
  if (!(error instanceof Error)) return 'unavailable';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout';
  if (error.message === 'Provider answered without text') return 'empty';
  if (error.message.startsWith('Provider answered ')) {
    return `http_${error.message.slice('Provider answered '.length)}`;
  }
  return 'unavailable';
}

async function storeAssistant(conversationId: number, userId: number, content: string): Promise<void> {
  await query(
    `INSERT INTO chat_messages (conversation_id, user_id, role, content)
     VALUES ($1, $2, 'assistant', $3)`,
    [conversationId, userId, content]
  );
}

export async function completeChat(
  prepared: PreparedChat,
  provider: AiProvider | null = createAiProvider(),
  options: { quotaReserved?: boolean } = {}
): Promise<{ text: string; source: ChatSource; provider: string | null }> {
  if (prepared.text && prepared.source) {
    return { text: prepared.text, source: prepared.source, provider: null };
  }
  if (!provider) {
    throw new ChatError(ASSISTANT_UNAVAILABLE, 503);
  }
  if (!options.quotaReserved && !reserveAiCall(prepared.userId)) {
    throw new ChatError(
      'Atingiste o limite diário da assistente. O painel e os resumos continuam disponíveis.',
      429
    );
  }

  const request = buildChatRequest(prepared.context, prepared.history, prepared.message);
  await audit(prepared.userId, 'ai.chat.started', { conversation_id: prepared.conversationId });
  const started = Date.now();
  let answer = '';
  try {
    for await (const delta of provider.stream({
      messages: request.messages,
      maxTokens: chatMaxTokens(),
      temperature: 0.2,
      timeoutMs: chatTimeoutMs(),
    })) {
      answer += delta;
    }
  } catch (error) {
    const reason = failureReason(error);
    console.info(
      JSON.stringify({
        event: 'ai.chat.failed',
        userId: prepared.userId,
        model: provider.name,
        durationMs: Date.now() - started,
        reason,
      })
    );
    await audit(prepared.userId, 'ai.chat.failed', {
      conversation_id: prepared.conversationId,
      reason,
      duration_ms: Date.now() - started,
    });
    await storeAssistant(prepared.conversationId, prepared.userId, ASSISTANT_UNAVAILABLE);
    return { text: ASSISTANT_UNAVAILABLE, source: 'unavailable', provider: provider.name };
  }

  const trimmed = answer.trim();
  const secret = process.env.AI_API_KEY?.trim();
  const check = checkNarration(trimmed, request.allowed);
  const leaked = leaksSecret(trimmed, secret);
  if (!trimmed || !check.ok || leaked) {
    await storeAssistant(prepared.conversationId, prepared.userId, ASSISTANT_UNSAFE);
    await audit(prepared.userId, 'ai.chat.rejected', {
      conversation_id: prepared.conversationId,
      reason: leaked ? 'secret' : 'figures',
      offending: check.ok ? [] : check.offending,
    });
    console.info(
      JSON.stringify({
        event: 'ai.chat.rejected',
        userId: prepared.userId,
        model: provider.name,
        durationMs: Date.now() - started,
        source: 'rejected',
      })
    );
    return { text: ASSISTANT_UNSAFE, source: 'rejected', provider: provider.name };
  }

  await storeAssistant(prepared.conversationId, prepared.userId, trimmed);
  await audit(prepared.userId, 'ai.chat.completed', {
    conversation_id: prepared.conversationId,
    provider: provider.name,
    duration_ms: Date.now() - started,
  });
  console.info(
    JSON.stringify({
      event: 'ai.chat.completed',
      userId: prepared.userId,
      model: provider.name,
      durationMs: Date.now() - started,
      source: 'model',
    })
  );
  return { text: trimmed, source: 'model', provider: provider.name };
}

export async function listConversations(userId: number) {
  const rows = await query<{
    id: number;
    title: string;
    created_at: string;
    last_message_at: string | null;
  }>(
    `SELECT c.id, c.title, c.created_at, MAX(m.created_at) AS last_message_at
     FROM chat_conversations c
     LEFT JOIN chat_messages m ON m.conversation_id = c.id AND m.user_id = c.user_id
     WHERE c.user_id = $1
     GROUP BY c.id
     ORDER BY COALESCE(MAX(m.created_at), c.created_at) DESC
     LIMIT 40`,
    [userId]
  );
  return rows.rows;
}

export async function listMessages(userId: number, conversationId: number) {
  const owns = await ownConversation(userId, conversationId);
  if (!owns) throw new ChatError('Conversa não encontrada.', 404);
  const rows = await query<{ id: number; role: string; content: string; created_at: string }>(
    `SELECT id, role, content, created_at
     FROM chat_messages
     WHERE conversation_id = $1 AND user_id = $2
     ORDER BY created_at ASC, id ASC`,
    [conversationId, userId]
  );
  return rows.rows;
}
