import { describe, expect, it } from 'vitest';
import { parseSseBuffer } from './sse';

describe('parseSseBuffer', () => {
  it('reads events as they arrive and keeps a partial frame', () => {
    const first = parseSseBuffer('event: status\ndata: {"text":"A assistente está a responder…"}\n\nevent: del');
    expect(first.events).toEqual([
      { event: 'status', data: '{"text":"A assistente está a responder…"}' },
    ]);
    expect(first.rest).toContain('event: del');

    const second = parseSseBuffer(`${first.rest}ta\ndata: {"text":"Olá"}\n\n`);
    expect(second.events[0]).toEqual({ event: 'delta', data: '{"text":"Olá"}' });
    expect(second.rest).toBe('');
  });
});
