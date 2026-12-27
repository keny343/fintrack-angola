import { describe, expect, it } from 'vitest';
import { chatSuggestions } from './chatSuggestions';

describe('chatSuggestions', () => {
  it('starts from the budgets when a budget insight is first', () => {
    const suggestions = chatSuggestions([{ id: 'budget-over-Alimentação' }]);
    expect(suggestions[0]).toBe('Como estão os meus orçamentos?');
    expect(suggestions).toHaveLength(5);
  });

  it('keeps the default list when the month is empty', () => {
    expect(chatSuggestions([{ id: 'no-data' }])[0]).toBe('Quanto gastei este mês?');
  });
});
