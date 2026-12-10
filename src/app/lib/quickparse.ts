/**
 * Instant, on-device reading of the simplest lines ("coffee 4", "tram 3.60", "4.50 café",
 * "groceries 23,40 at Coop"): one amount, a few words, maybe a place. No AI call, so it works
 * without a key and offline. Anything richer (a date, a split, two items, a question) returns null
 * and goes to the AI. The category is guessed from the person's own history first (the category
 * last used for the same thing), then from a small EN + FR keyword map. Pure, for testing.
 */
import { DEFAULT_CATEGORIES } from '@shared/constants';
import { parseAmount } from '@shared/money';

export interface QuickParse {
  amountCents: number;
  /** A currency named in the line ("4 €", "CHF 12"); null means the person's own. */
  currency: string | null;
  /** "Groceries, Coop": what, then the place (the style the AI uses too). */
  description: string;
  /** The words before the place, lower-cased ("groceries"); the place alone when there are none. */
  head: string;
  place: string | null;
}

/** The fewest fields of an entry that history needs. */
export interface PastEntry {
  description: string;
  category_id: string | null;
  occurred_at: string;
  amount_cents: number;
  currency: string;
  bill_id?: string | null;
}

export interface CategoryRef {
  id: string;
  name: string;
}

const MAX_WORDS = 4;
const MAX_CENTS = 1_000_000_000;

const CURRENCY_WORDS: Record<string, string> = {
  chf: 'CHF',
  fr: 'CHF',
  'fr.': 'CHF',
  frs: 'CHF',
  'frs.': 'CHF',
  franc: 'CHF',
  francs: 'CHF',
  eur: 'EUR',
  euro: 'EUR',
  euros: 'EUR',
  '€': 'EUR',
  usd: 'USD',
  dollar: 'USD',
  dollars: 'USD',
  $: 'USD',
  gbp: 'GBP',
  '£': 'GBP',
};

/** Words that say there is more to it than "thing + amount": dates, splits, beats, several items, questions. */
const COMPLEX = new Set(
  [
    // when
    'yesterday', 'today', 'tonight', 'tomorrow', 'last', 'ago', 'morning', 'evening', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
    'hier', 'aujourd', "aujourd'hui", 'demain', 'soir', 'matin', 'dernier', 'derniere', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche',
    // beats (bills)
    'every', 'each', 'monthly', 'weekly', 'yearly', 'daily', 'month', 'week', 'year', 'per',
    'chaque', 'tous', 'toutes', 'mensuel', 'mensuelle', 'hebdo', 'annuel', 'mois', 'semaine', 'annee', 'par',
    // several, shared
    'and', 'with', 'for', 'split', 'half', 'plus', 'each', 'shared', 'et', 'avec', 'pour', 'partage', 'moitie', 'demi',
    // questions
    'how', 'what', 'when', 'why', 'where', 'did', 'does', 'do', 'spent', 'spend', 'paid', 'pay',
    'combien', 'quoi', 'quand', 'pourquoi', 'ou', 'depense', 'paye',
  ],
);

const ARTICLES = new Set(['a', 'an', 'the', 'un', 'une', 'le', 'la', 'les', "l'", 'du', 'des', 'my', 'mon', 'ma', 'mes']);
/** What comes before a place: "at Coop", "à la gare", "chez Manor", "@ Migros". */
const PLACE_WORDS = new Set(['at', '@', 'à', 'chez', 'au']);
/** Inside the words, "à" and "au" are often part of a name ("café au lait 4"): a place only before a capital. */
const WEAK_PLACE_WORDS = new Set(['à', 'au']);
function isPlaceWord(list: readonly string[], i: number): boolean {
  const w = list[i]?.toLowerCase();
  if (!w || !PLACE_WORDS.has(w)) return false;
  return !WEAK_PLACE_WORDS.has(w) || /^\p{Lu}/u.test(list[i + 1] ?? '');
}

/** Lower-case, accents off, so "Café" and "cafe" are the same thing. */
export function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const capitalize = (s: string) => (s ? s[0]!.toLocaleUpperCase() + s.slice(1) : s);

/** "4", "3.60", "23,40", "1'250", "12.-" (optionally with the currency glued on: "4.50€", "CHF12"). */
const AMOUNT = /^(?:(chf|eur|usd|gbp|fr\.?|€|\$|£))?(\d{1,3}(?:['’]\d{3})+|\d+)(?:([.,])(\d{1,2}|-|–))?(chf|eur|usd|gbp|fr\.?|frs\.?|€|\$|£|\.-)?$/i;

function amountOf(token: string): { cents: number; currency: string | null } | null {
  const m = AMOUNT.exec(token);
  if (!m) return null;
  const [, pre, int = '', , dec, post] = m;
  const decimals = dec && /^\d+$/.test(dec) ? `.${dec}` : '';
  const cents = parseAmount(`${int.replace(/['’]/g, '')}${decimals}`);
  if (cents === null || cents <= 0 || cents > MAX_CENTS) return null;
  const cur = (pre ?? (post && post !== '.-' ? post : '') ?? '').toLowerCase();
  return { cents, currency: cur ? (CURRENCY_WORDS[cur] ?? null) : null };
}

/** Reads one simple line, or null when it is not one (the AI then reads it). */
export function quickParse(text: string): QuickParse | null {
  const line = text.trim().replace(/\s+/g, ' ');
  if (!line || line.length > 80) return null;
  // A question, a list, a sum: never simple.
  if (/[?!;:+&/=%()\n]/.test(line)) return null;
  const tokens = line.split(' ');
  let at = -1;
  let found: { cents: number; currency: string | null } | null = null;
  for (let i = 0; i < tokens.length; i++) {
    if (!/\d/.test(tokens[i]!)) continue;
    // A second number (a date, a quantity, another item): not simple.
    if (found) return null;
    found = amountOf(tokens[i]!);
    if (!found) return null;
    at = i;
  }
  if (!found) return null;
  let currency = found.currency;
  const before = tokens.slice(0, at);
  let after = tokens.slice(at + 1);
  // "CHF 12", "12 francs", "4.50 €"
  const curOf = (w: string | undefined) => (w ? (CURRENCY_WORDS[w.toLowerCase()] ?? null) : null);
  if (!currency && curOf(before.at(-1))) currency = curOf(before.pop());
  if (!currency && curOf(after[0])) currency = curOf(after.shift());
  // The place: "at Coop" after the amount, or after the words when the amount comes first.
  let place: string[] = [];
  let words: string[];
  const placeAt = (list: string[]) => list.findIndex((_, i) => i > 0 && isPlaceWord(list, i));
  if (before.length > 0) {
    words = before;
    if (after.length > 0) {
      if (!PLACE_WORDS.has(after[0]!.toLowerCase())) return null; // "coffee 4 croissant": two things
      place = after.slice(1);
      if (place.length === 0) return null;
    }
    const inner = placeAt(words);
    if (inner > 0) {
      if (place.length > 0) return null;
      place = words.slice(inner + 1);
      words = words.slice(0, inner);
    }
  } else {
    words = after;
    if (words.length > 0 && PLACE_WORDS.has(words[0]!.toLowerCase())) {
      place = words.slice(1);
      words = [];
    } else {
      const inner = placeAt(words);
      if (inner > 0) {
        place = words.slice(inner + 1);
        words = words.slice(0, inner);
      }
    }
  }
  // Commas belong to the amount only.
  if ([...words, ...place].some((w) => /[,.]$|^[,.]|,/.test(w) && !/^[a-z]\.$/i.test(w))) return null;
  if (words.length > 0 && ARTICLES.has(words[0]!.toLowerCase()) && words.length > 1) words = words.slice(1);
  if (place.length > 0 && ARTICLES.has(place[0]!.toLowerCase()) && place.length > 1) place = place.slice(1);
  if (words.length > MAX_WORDS || place.length > MAX_WORDS) return null;
  if (words.length === 0 && place.length === 0) return null;
  const all = [...words, ...place].map((w) => normalize(w).replace(/^l'/, ''));
  if (all.some((w) => COMPLEX.has(w) || CURRENCY_WORDS[w] !== undefined || !/\p{L}/u.test(w))) return null;
  const head = words.join(' ');
  const where = place.join(' ');
  const description = head && where ? `${capitalize(head)}, ${capitalize(where)}` : capitalize(head || where);
  return { amountCents: found.cents, currency, description, head: (head || where).toLowerCase(), place: where || null };
}

// ---------------------------------------------------------------- categories

/** Index into DEFAULT_CATEGORIES (en/fr): 0 groceries, 1 dining, 2 transport, 3 home, 4 health, 5 fun, 6 shopping, 7 bills. */
const KEYWORDS: ReadonlyArray<readonly string[]> = [
  ['groceries', 'grocery', 'supermarket', 'migros', 'coop', 'denner', 'aldi', 'lidl', 'spar', 'carrefour', 'monoprix', 'franprix', 'leclerc', 'auchan', 'intermarche', 'bakery', 'bread', 'market', 'fruit', 'vegetables', 'milk', 'courses', 'epicerie', 'boulangerie', 'pain', 'marche', 'legumes', 'lait'],
  ['coffee', 'cafe', 'espresso', 'cappuccino', 'latte', 'tea', 'lunch', 'dinner', 'breakfast', 'brunch', 'restaurant', 'resto', 'pizza', 'burger', 'kebab', 'sushi', 'beer', 'wine', 'drinks', 'drink', 'bar', 'croissant', 'sandwich', 'takeaway', 'snack', 'starbucks', 'mcdonalds', 'dejeuner', 'diner', 'biere', 'vin', 'apero', 'glace'],
  ['tram', 'bus', 'train', 'metro', 'taxi', 'uber', 'tpg', 'sbb', 'cff', 'sncf', 'ratp', 'ticket', 'billet', 'petrol', 'fuel', 'essence', 'parking', 'toll', 'peage', 'bike', 'velo', 'flight', 'plane', 'avion', 'ferry', 'navigo'],
  ['rent', 'furniture', 'ikea', 'cleaning', 'hardware', 'loyer', 'meubles', 'menage', 'bricolage'],
  ['pharmacy', 'doctor', 'dentist', 'medicine', 'gym', 'fitness', 'physio', 'hospital', 'optician', 'pharmacie', 'medecin', 'dentiste', 'medicaments', 'hopital', 'opticien'],
  ['cinema', 'movie', 'movies', 'film', 'concert', 'theatre', 'theater', 'museum', 'game', 'games', 'book', 'books', 'bowling', 'party', 'musee', 'jeu', 'jeux', 'livre', 'livres', 'soiree'],
  ['clothes', 'shoes', 'shirt', 'tshirt', 't-shirt', 'jeans', 'socks', 'amazon', 'zalando', 'zara', 'gift', 'electronics', 'vetements', 'chaussures', 'chaussettes', 'cadeau'],
  ['electricity', 'internet', 'phone', 'mobile', 'insurance', 'swisscom', 'sunrise', 'salt', 'water', 'gas', 'tax', 'taxes', 'subscription', 'electricite', 'telephone', 'assurance', 'eau', 'gaz', 'impots', 'abonnement'],
];

/** The person's category that stands for a default one, in either language ("Dining" or "Restaurants"). */
function defaultCategory(index: number, categories: readonly CategoryRef[]): string | null {
  const names = [DEFAULT_CATEGORIES.en[index], DEFAULT_CATEGORIES.fr[index]].filter(Boolean).map((n) => normalize(n as string));
  return categories.find((c) => names.includes(normalize(c.name)))?.id ?? null;
}

const stem = (w: string) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);
const STEMMED = KEYWORDS.map((list) => list.map(stem));

/** Latest first, so the most recent choice wins. */
const latestFirst = (list: readonly PastEntry[]) => [...list].sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : a.occurred_at > b.occurred_at ? -1 : 0));

/**
 * The category for a quick line: the one last used for the same thing ("Coffee", or a past
 * "Coffee, Starbucks"), else a keyword match, else null (Other). A past choice of a category that
 * no longer exists is skipped.
 */
export function guessCategory(parsed: Pick<QuickParse, 'description' | 'head' | 'place'>, history: readonly PastEntry[], categories: readonly CategoryRef[]): string | null {
  const ids = new Set(categories.map((c) => c.id));
  const keys = new Set([normalize(parsed.description), normalize(parsed.head), ...(parsed.place ? [normalize(parsed.place)] : [])]);
  for (const e of latestFirst(history)) {
    const d = normalize(e.description);
    const first = d.split(',')[0]?.trim() ?? d;
    if (!keys.has(d) && !keys.has(first)) continue;
    if (e.category_id === null || ids.has(e.category_id)) return e.category_id;
  }
  const words = normalize(`${parsed.head} ${parsed.place ?? ''}`)
    .split(/[\s']+/)
    .filter(Boolean)
    .map(stem);
  // The first word that names something wins: "cinema tickets" is a night out, not a fare.
  for (const w of words) {
    const i = STEMMED.findIndex((list) => list.includes(w));
    const id = i >= 0 ? defaultCategory(i, categories) : null;
    if (id) return id;
  }
  return null;
}

/** The same thing written as it was last time ("coffee" → "Coffee" when that is how it was logged). */
export function pastSpelling(description: string, history: readonly PastEntry[]): string {
  const key = normalize(description);
  return latestFirst(history).find((e) => normalize(e.description) === key)?.description ?? description;
}

// ---------------------------------------------------------------- quick repeats

export interface Repeat {
  description: string;
  amountCents: number;
  currency: string;
  categoryId: string | null;
  count: number;
}

/**
 * The person's most frequent entries (same thing, same amount), most often first, then most
 * recent. A bill's payments are left out: those log themselves.
 */
export function frequentEntries(history: readonly PastEntry[], limit = 3): Repeat[] {
  const groups = new Map<string, Repeat & { last: string }>();
  for (const e of latestFirst(history)) {
    if (e.bill_id) continue;
    const key = `${normalize(e.description)}|${e.amount_cents}|${e.currency}`;
    const g = groups.get(key);
    if (g) g.count++;
    else groups.set(key, { description: e.description, amountCents: e.amount_cents, currency: e.currency, categoryId: e.category_id, count: 1, last: e.occurred_at });
  }
  return [...groups.values()]
    .sort((a, b) => b.count - a.count || (a.last < b.last ? 1 : a.last > b.last ? -1 : 0))
    .slice(0, limit)
    .map(({ last: _last, ...r }) => r);
}
