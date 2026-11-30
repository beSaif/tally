/**
 * Explicit routing of typed text: "/deep why …" or "ask: …" skips the logging model and goes
 * straight to the chat. Only an explicit prefix counts: "deep fried chicken 12" is an expense.
 */
export type Route = { depth: 'quick' | 'deep'; question: string };

const PREFIX = /^\s*(\/deep|deep:|\/ask|ask:)/i;

export function routeText(text: string): Route | null {
  const m = PREFIX.exec(text);
  if (!m) return null;
  const question = text.slice(m[0].length).trim();
  if (!question) return null;
  return { depth: m[1]!.toLowerCase().includes('deep') ? 'deep' : 'quick', question };
}
