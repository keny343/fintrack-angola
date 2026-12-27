const DEFAULT_SUGGESTIONS = [
  'Quanto gastei este mês?',
  'Onde estou a gastar mais?',
  'Como estão os meus orçamentos?',
  'Como está a minha meta?',
  'Compara este mês com o anterior.',
];

/** Puts the question that matches the sharpest current insight first. */
export function chatSuggestions(insights: Array<{ id: string }>): string[] {
  const lead = insights.find((insight) => insight.id !== 'no-data');
  if (!lead) return DEFAULT_SUGGESTIONS;
  let promoted = DEFAULT_SUGGESTIONS[0];
  if (lead.id.startsWith('budget')) promoted = DEFAULT_SUGGESTIONS[2];
  else if (lead.id.startsWith('goal')) promoted = DEFAULT_SUGGESTIONS[3];
  else if (lead.id.startsWith('jump') || lead.id === 'concentration') promoted = DEFAULT_SUGGESTIONS[1];
  return [promoted, ...DEFAULT_SUGGESTIONS.filter((item) => item !== promoted)];
}
