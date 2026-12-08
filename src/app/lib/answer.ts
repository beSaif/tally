/**
 * Splits an "ask your data" answer into styled runs (design C.3): amounts in mono, the first
 * category name mentioned in the accent colour, everything else plain.
 */
export type AnswerSegment = { text: string; kind: 'text' | 'amount' | 'category' };

// "1 284.60", "1 284.60" (narrow no-break space), "1'284.60", "42.80", "12,50": two decimals, optional groups.
const AMOUNT = /(?<![\d.,])\d{1,3}(?:[   '’]\d{3})+[.,]\d{2}(?!\d)|(?<![\d.,])\d+[.,]\d{2}(?![\d])/gu;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Match {
  start: number;
  end: number;
  kind: 'amount' | 'category';
}

function firstCategory(text: string, names: readonly string[], exact: readonly string[]): Match | null {
  let best: Match | null = null;
  for (const raw of [...names, ...exact]) {
    const name = raw.trim();
    if (!name) continue;
    // Names that are also everyday words ("Other") only count with their capital.
    const flags = exact.includes(raw) ? 'u' : 'iu';
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, flags);
    const m = re.exec(text);
    if (!m) continue;
    const start = m.index;
    const end = start + m[0].length;
    // Earliest wins; on a tie the longer name ("Health care" over "Health").
    if (!best || start < best.start || (start === best.start && end > best.end)) best = { start, end, kind: 'category' };
  }
  return best;
}

export function answerSegments(text: string, categoryNames: readonly string[], exactNames: readonly string[] = []): AnswerSegment[] {
  const matches: Match[] = [];
  for (const m of text.matchAll(AMOUNT)) {
    const start = m.index ?? 0;
    matches.push({ start, end: start + m[0].length, kind: 'amount' });
  }
  const cat = firstCategory(text, categoryNames, exactNames);
  if (cat && !matches.some((m) => cat.start < m.end && m.start < cat.end)) matches.push(cat);
  matches.sort((a, b) => a.start - b.start);

  const out: AnswerSegment[] = [];
  let pos = 0;
  for (const m of matches) {
    if (m.start > pos) out.push({ text: text.slice(pos, m.start), kind: 'text' });
    out.push({ text: text.slice(m.start, m.end), kind: m.kind });
    pos = m.end;
  }
  if (pos < text.length) out.push({ text: text.slice(pos), kind: 'text' });
  return out;
}

/** Splits an answer into paragraphs and "- " bullet lists. */
export type AnswerBlock = { kind: 'p'; text: string } | { kind: 'ul'; items: string[] };

export function answerBlocks(text: string): AnswerBlock[] {
  const out: AnswerBlock[] = [];
  for (const line of text.split('\n')) {
    const bullet = /^\s*[-•*]\s+(.*)$/.exec(line);
    const last = out[out.length - 1];
    if (bullet) {
      if (last?.kind === 'ul') last.items.push(bullet[1] ?? '');
      else out.push({ kind: 'ul', items: [bullet[1] ?? ''] });
    } else if (!line.trim()) {
      if (last?.kind === 'p' && last.text) out.push({ kind: 'p', text: '' });
    } else if (last?.kind === 'p' && last.text) {
      last.text += `\n${line}`;
    } else if (last?.kind === 'p') {
      last.text = line;
    } else {
      out.push({ kind: 'p', text: line });
    }
  }
  return out.filter((b) => b.kind === 'ul' || b.text);
}
