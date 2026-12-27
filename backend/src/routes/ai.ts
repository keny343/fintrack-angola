import { Router, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import {
  ASSISTANT_UNAVAILABLE,
  CHAT_MESSAGE_MAX,
  chunkReply,
  isPromptInjection,
} from '../domain/chat.js';
import { audit } from '../middleware/auth.js';
import {
  ChatError,
  completeChat,
  conversationOwned,
  listConversations,
  listMessages,
  prepareChat,
} from '../services/ai/chat.js';
import { createAiProvider } from '../services/ai/provider.js';
import { reserveAiCall } from '../services/ai/quota.js';

const router = Router();

const DAILY_LIMIT_MESSAGE =
  'Atingiste o limite diário da assistente. O painel e os resumos continuam disponíveis.';
const BURST_MESSAGE = 'Demasiados pedidos à assistente. Tenta novamente dentro de alguns minutos.';

const chatLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => {
    const configured = Number(process.env.AI_CHAT_BURST_LIMIT || 20);
    return Number.isFinite(configured) && configured > 0 ? configured : 20;
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user?.id ?? 'anonymous'),
  handler: (req, res, _next, _options) => {
    if (req.user) void audit(req.user.id, 'ai.chat.rate_limited', { window: '15m' });
    res.status(429).json({ error: BURST_MESSAGE });
  },
});

const chatSchema = z.object({
  message: z.string().trim().min(1).max(CHAT_MESSAGE_MAX),
  conversation_id: z.number().int().positive().optional(),
  year_month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
});

function invalidChatBody(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue?.path[0] === 'message' && issue.code === 'too_big') return 'A mensagem é demasiado longa.';
  if (issue?.path[0] === 'message') return 'Escreve uma mensagem.';
  return 'Dados inválidos.';
}

function openSse(res: Response): (event: string, data: unknown) => void {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  return (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
}

router.get('/ai/conversations', async (req, res) => {
  const conversations = await listConversations(req.user!.id);
  res.json({ conversations });
});

router.get('/ai/conversations/:id/messages', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Dados inválidos.' });
  try {
    const messages = await listMessages(req.user!.id, id);
    res.json({ messages });
  } catch (error) {
    if (error instanceof ChatError) return res.status(error.status).json({ error: error.message });
    throw error;
  }
});

router.post('/ai/chat', chatLimiter, async (req, res) => {
  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: invalidChatBody(parsed.error) });

  const { message, conversation_id: conversationId } = parsed.data;
  const yearMonth = parsed.data.year_month ?? new Date().toISOString().slice(0, 7);
  const userId = req.user!.id;

  if (conversationId !== undefined) {
    const owns = await conversationOwned(userId, conversationId);
    if (!owns) return res.status(404).json({ error: 'Conversa não encontrada.' });
  }

  const injection = isPromptInjection(message);
  if (!injection) {
    if (!createAiProvider()) return res.status(503).json({ error: ASSISTANT_UNAVAILABLE });
    if (!reserveAiCall(userId)) {
      await audit(userId, 'ai.chat.rate_limited', { window: 'day' });
      return res.status(429).json({ error: DAILY_LIMIT_MESSAGE });
    }
  }

  let prepared;
  try {
    prepared = await prepareChat({ userId, message, conversationId, yearMonth });
  } catch (error) {
    if (error instanceof ChatError) return res.status(error.status).json({ error: error.message });
    throw error;
  }

  const send = openSse(res);
  send('meta', { conversation_id: prepared.conversationId });
  send('status', { text: 'A assistente está a responder…' });
  try {
    const result = await completeChat(prepared, createAiProvider(), { quotaReserved: !injection });
    for (const piece of chunkReply(result.text)) send('delta', { text: piece });
    send('done', { conversation_id: prepared.conversationId, source: result.source });
  } catch (error) {
    const friendly = error instanceof ChatError ? error.message : ASSISTANT_UNAVAILABLE;
    send('error', { error: friendly });
  }
  res.end();
});

export default router;
