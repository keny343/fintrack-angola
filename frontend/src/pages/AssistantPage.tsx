import { ArrowClockwise, PaperPlaneTilt } from '@phosphor-icons/react';
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { api, type ChatConversation, type ChatStreamEvent } from '../services/api';
import { chatSuggestions } from '../utils/chatSuggestions';
import { currentYearMonth } from '../utils/money';

type Bubble = { id: number; role: 'user' | 'assistant'; content: string };

let bubbleId = 0;

export function AssistantPage() {
  const listId = useId();
  const endRef = useRef<HTMLDivElement>(null);
  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [conversationId, setConversationId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Bubble[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>(chatSuggestions([]));
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState('');

  useEffect(() => {
    void api.conversations().then((data) => setConversations(data.conversations)).catch(() => undefined);
    void api
      .insights(currentYearMonth())
      .then((data) => setSuggestions(chatSuggestions(data.insights)))
      .catch(() => setSuggestions(chatSuggestions([])));
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages, status]);

  async function refreshConversations() {
    try {
      const data = await api.conversations();
      setConversations(data.conversations);
    } catch {
      /* the thread itself is the source of truth for this turn */
    }
  }

  async function openConversation(id: number) {
    setError('');
    setRetry('');
    setStatus('');
    setConversationId(id);
    try {
      const data = await api.conversationMessages(id);
      setMessages(
        data.messages.map((message) => ({
          id: ++bubbleId,
          role: message.role,
          content: message.content,
        }))
      );
    } catch (err) {
      setError((err as Error).message);
    }
  }

  function startNew() {
    setConversationId(null);
    setMessages([]);
    setError('');
    setRetry('');
    setStatus('');
    setDraft('');
  }

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    setDraft('');
    setError('');
    setRetry('');
    setBusy(true);
    setStatus('A assistente está a responder…');
    const userBubble = ++bubbleId;
    const assistantBubble = ++bubbleId;
    setMessages((current) => [
      ...current,
      { id: userBubble, role: 'user', content: message },
      { id: assistantBubble, role: 'assistant', content: '' },
    ]);

    const apply = (content: string, append = false) => {
      setMessages((current) =>
        current.map((bubble) =>
          bubble.id === assistantBubble
            ? { ...bubble, content: append ? bubble.content + content : content }
            : bubble
        )
      );
    };

    try {
      await api.streamChat(
        { message, ...(conversationId ? { conversation_id: conversationId } : {}) },
        (event: ChatStreamEvent) => {
          if (event.event === 'meta') setConversationId(event.conversation_id);
          if (event.event === 'status') setStatus(event.text);
          if (event.event === 'delta') {
            setStatus('');
            apply(event.text, true);
          }
          if (event.event === 'replace') {
            setStatus('');
            apply(event.text);
          }
          if (event.event === 'done') {
            setStatus('');
            if (event.source === 'unavailable') setRetry(message);
          }
          if (event.event === 'error') {
            setStatus('');
            setError(event.error);
            setRetry(message);
          }
        }
      );
    } catch (err) {
      const friendly = (err as Error).message;
      setError(friendly);
      setRetry(message);
      apply(friendly);
    } finally {
      setBusy(false);
      setStatus('');
      await refreshConversations();
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void send(draft);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void send(draft);
    }
  }

  const empty = messages.length === 0;

  return (
    <section className="assistant">
      <header className="page-head">
        <div>
          <h1>Assistente</h1>
          <p className="muted">Pergunta sobre os teus números. Os valores vêm da tua conta.</p>
        </div>
        <button className="btn btn-ghost" type="button" onClick={startNew}>
          Nova conversa
        </button>
      </header>

      <div className="assistant-layout">
        <aside className="assistant-history" aria-label="Conversas">
          {conversations.length === 0 && <p className="muted">Ainda sem conversas.</p>}
          <ul>
            {conversations.map((conversation) => (
              <li key={conversation.id}>
                <button
                  type="button"
                  className={conversation.id === conversationId ? 'active' : undefined}
                  onClick={() => void openConversation(conversation.id)}
                >
                  {conversation.title}
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <div className="assistant-thread">
          <div className="assistant-log" role="log" aria-live="polite" aria-relevant="additions" id={listId}>
            {empty && (
              <div className="assistant-empty">
                <p>Escolhe uma pergunta ou escreve a tua.</p>
                <div className="suggestion-list">
                  {suggestions.map((suggestion) => (
                    <button key={suggestion} type="button" className="suggestion" onClick={() => void send(suggestion)} disabled={busy}>
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((message) => (
              <article key={message.id} className={`bubble bubble-${message.role}`}>
                <span className="bubble-label">{message.role === 'user' ? 'Tu' : 'Assistente'}</span>
                <p>{message.content || (busy ? '…' : '')}</p>
              </article>
            ))}
            {status && (
              <p className="muted assistant-status" role="status">
                {status}
              </p>
            )}
            <div ref={endRef} />
          </div>

          {error && (
            <div className="alert" role="alert">
              <span>{error}</span>
              {retry && (
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => void send(retry)} disabled={busy}>
                  <ArrowClockwise size={14} aria-hidden="true" />
                  Tentar novamente
                </button>
              )}
            </div>
          )}

          <form className="assistant-form" onSubmit={onSubmit}>
            <label className="sr-only" htmlFor="assistant-input">
              Mensagem para a assistente
            </label>
            <textarea
              id="assistant-input"
              rows={2}
              value={draft}
              placeholder="Escreve a tua pergunta"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKeyDown}
              disabled={busy}
            />
            <button className="btn btn-primary" type="submit" disabled={busy || !draft.trim()}>
              <PaperPlaneTilt size={16} aria-hidden="true" />
              Enviar
            </button>
          </form>
        </div>
      </div>
    </section>
  );
}
