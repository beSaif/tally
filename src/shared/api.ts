/**
 * API contract shared by the Worker and the app. Keep in sync with docs/SPEC.md §6.
 */

export type ErrorCode = 'unauthorized' | 'validation' | 'not_found' | 'rate_limited' | 'forbidden' | 'internal';

export interface ApiErrorBody {
  error: { code: ErrorCode; message: string };
}

export type Language = 'auto' | 'en' | 'fr';
export type ResolvedLanguage = 'en' | 'fr';
export type EntrySource = 'text' | 'voice' | 'photo' | 'manual';

export interface User {
  id: string;
  email: string;
  created_at: number;
}

export interface NotificationPrefs {
  reminder: boolean;
  reminder_time: string; // 'HH:MM'
  reminder_only_if_empty: boolean;
  budget: boolean;
  weekly: boolean;
  monthly: boolean;
}

export interface Settings {
  currency: string;
  language: Language;
  budget_cents: number | null;
  model: string;
  setup_complete: boolean;
  notifications: NotificationPrefs;
  apple_pay: ApplePayPrefs;
  updated_at: number;
}

/**
 * Apple Pay payments from an iOS Shortcuts "Transaction" automation, which sends each payment to
 * `POST /api/payments/incoming/<key>`. inbox: it waits on Home to be reviewed. open: the shortcut
 * is told to open Tally with it ready to confirm. Both off: Tally quietly ignores it.
 */
export interface ApplePayPrefs {
  open: boolean;
  inbox: boolean;
}

export type SettingsInput = Partial<{
  currency: string;
  language: Language;
  budget_cents: number | null;
  model: string;
  setup_complete: boolean;
  notifications: Partial<NotificationPrefs>;
  apple_pay: Partial<ApplePayPrefs>;
}>;

// ---- Apple Pay payments ----
/** A payment a shortcut queued, waiting on Home to be logged or dismissed (`GET /api/payments`). */
export interface Payment {
  id: string;
  merchant: string;
  /** As the shortcut sent it: "CHF 23.40", "23,40 €", "23.4". */
  amount: string;
  card: string | null;
  /** 'YYYY-MM-DDTHH:MM' local, when the shortcut sent a time; else the app uses created_at. */
  occurred_at: string | null;
  created_at: number;
}

/** `POST /api/payments/incoming/<key>` (or with `Authorization: Bearer <key>`), sent by the shortcut. */
export interface PaymentInput {
  merchant: string;
  amount: string | number;
  card?: string | null;
  /** When it was paid: ISO 8601 ('2026-12-08T14:32:00+01:00'); its wall-clock time is kept. */
  at?: string | null;
}

/** What the shortcut gets back: whether the payment was queued, and a page to open, if any. */
export interface PaymentIncoming {
  saved: boolean;
  /** Set when "Open Tally to confirm" is on: the shortcut opens it. */
  open_url: string | null;
}

/** `GET /api/payments/link` and `POST` (a new one): the link the shortcut sends payments to. */
export interface PaymentLink {
  /** Null until one is made. */
  url: string | null;
  created_at: number | null;
  /** When the shortcut last sent a payment: proof the setup works. */
  last_used_at: number | null;
}

export interface Category {
  id: string;
  name: string;
  position: number;
  /** Monthly budget for this category; null when none is set. */
  budget_cents: number | null;
  /** A fixed cost (rent, bills) rather than day-to-day spending. */
  fixed: boolean;
}

/** `PATCH /api/categories/:id`: a category's budget and fixed-cost flag (names go through PUT). */
export interface CategoryPatch {
  budget_cents?: number | null;
  fixed?: boolean;
}

export interface CategoriesInput {
  categories: Array<{ id?: string; name: string }>;
}

export type ItemUnit = 'pcs' | 'kg' | 'l';

/** One line of a receipt, under its entry. It never changes what the entry counts for. */
export interface EntryItem {
  /** As printed on the receipt. */
  name: string;
  /** What it is called across shops ("Milk"): what the grocery plan adds up by. */
  product: string;
  quantity: number;
  unit: ItemUnit;
  /** The whole line in the entry's currency; null when not known, negative for a discount. */
  amount_cents: number | null;
  /** Does not keep for a month. */
  fresh: boolean;
  /** About how many days the whole line lasts, as the AI estimated it; absent when not known. */
  lasts_days?: number;
}

export interface Entry {
  id: string;
  amount_cents: number;
  currency: string;
  /**
   * What it counts for in the person's currency (settings), converted at its day's reference rate
   * when `currency` is another one. Null while no rate is known: totals then count amount_cents.
   */
  home_cents: number | null;
  description: string;
  category_id: string | null;
  category_name: string | null;
  occurred_at: string; // 'YYYY-MM-DDTHH:MM' local
  note: string | null;
  source: EntrySource;
  /** The recurring bill this entry paid, if any. */
  bill_id: string | null;
  /**
   * A fixed cost on its own (a yearly premium in a day-to-day category): set aside from the
   * month's budget up front rather than counted in the week it was paid. Bills' payments and
   * entries in a fixed category are fixed costs whatever this says.
   */
  fixed: boolean;
  /**
   * A shared cost: who owes the rest (amount_cents is only the person's own share, so totals and
   * budgets count just that). Null or missing: not shared.
   */
  split_with?: string | null;
  /** What `split_with` owes, in `currency`; 0 when not shared. */
  owed_cents?: number;
  /** When "Settled" cleared what was owed (Unix ms); null while still owed. */
  settled_at?: number | null;
  /** What the receipt lists, in its order; empty or missing when not known. */
  items?: EntryItem[];
  created_at: number;
  updated_at: number;
}

export interface NewEntry {
  amount_cents: number;
  currency?: string;
  description: string;
  /** Explicit category id; takes precedence over `category`. */
  category_id?: string | null;
  /** Category name (case-insensitive); unknown names resolve to null. */
  category?: string | null;
  occurred_at: string;
  note?: string | null;
  source: EntrySource;
  raw_input?: string | null;
  /** See `Entry.fixed`; false when left out. */
  fixed?: boolean;
  /**
   * The device's own id for this entry (8–64 of A–Z a–z 0–9 _ -). Sent again, the entry is not
   * stored twice: the response holds the one already saved.
   */
  client_id?: string;
  /** See `Entry.split_with`: the other person, when the cost was shared (null or empty: not shared). */
  split_with?: string | null;
  /** What they owe, in `currency`; ignored without `split_with`. */
  owed_cents?: number;
  /** The receipt's lines; in a patch they replace the ones stored. */
  items?: EntryItem[];
}

export type EntryPatch = Partial<Omit<NewEntry, 'client_id'>>;

/** GET /api/entries/search: the matches newest first (at most SEARCH_LIMIT), and how many and how much match in all. */
export interface EntrySearchResult {
  entries: Entry[];
  count: number;
  /** In the person's currency (home_cents where known). */
  total_cents: number;
}

/** What one bulk change sets. */
export interface BulkPatch {
  category_id?: string | null;
  fixed?: boolean;
}

export type EntriesBulkInput = { action: 'update'; changes: Array<{ ids: string[]; patch: BulkPatch }> } | { action: 'delete'; ids: string[] };

/** POST /api/entries/bulk: the entries as they are now (update), or how many went (delete). */
export interface EntriesBulkResult {
  entries: Entry[];
  deleted: number;
}

// ---- shared costs ----
/** One person who owes the user, from entries still open (`GET /api/shared`). */
export interface SharedBalance {
  /** As typed most recently; names match case-insensitively. */
  name: string;
  /** What they owe in all, in the person's currency (settings), converted as totals are. */
  owed_cents: number;
  /** The open shared entries, newest first. */
  entries: Entry[];
}

/** `GET /api/shared`: who owes what now, and what was paid back lately. */
export interface SharedOverview {
  balances: SharedBalance[];
  /** Entries paid back, the latest settled first (at most SETTLED_LIMIT). */
  settled: Entry[];
}

/**
 * `POST /api/shared/settle`: clears everything `name` owes, or only the entries `ids` (each gets
 * `settled_at`). Answers `{ settled, settled_at, ids }`, the ids being those it cleared.
 */
export type SettleInput = { name: string } | { ids: string[] };

export interface SettleResult {
  settled: number;
  settled_at: number;
  ids: string[];
}

/** `POST /api/shared/reopen`: what was marked paid back is owed again. */
export interface ReopenInput {
  ids: string[];
}

// ---- groceries ----
/** How often a product belongs on the list, as the person chose; it wins over what receipts suggest. */
export type Habit = 'monthly' | 'sometimes' | 'never';

/** `GET /api/groceries/products`: every product bought, with the printed names seen for it. */
export interface Product {
  product: string;
  names: string[];
  /** Absent or null: Tally decides. */
  habit?: Habit | null;
}

export interface PlanSuggestion {
  product: string;
  quantity: number;
  unit: ItemUnit;
  /** Last price of one unit, in the person's currency. */
  price_cents: number | null;
  fresh: boolean;
  /** On how many days it was bought in the months looked at. */
  times: number;
}

export interface PlanItem {
  id: string;
  product: string;
  quantity: number;
  unit: ItemUnit;
  price_cents: number | null;
  fresh: boolean;
  /** The person's own tick; null follows `bought`. */
  checked: boolean | null;
  /** How much of it that month's receipts hold, in `unit`. */
  bought: number;
  habit: Habit | null;
}

export interface NewPlanItem {
  product: string;
  quantity: number;
  unit: ItemUnit;
  price_cents?: number | null;
  fresh?: boolean;
  checked?: boolean | null;
}
export type PlanItemPatch = Partial<NewPlanItem>;

/** What the groceries category cost, in the person's currency, receipts with items or not. */
export interface GrocerySpend {
  /** In the month asked for. */
  cents: number;
  /** The average of the finished months among the three before it that had any; null without one. */
  usual_cents: number | null;
  /** In the month before; null when it had none or still runs. */
  last_cents: number | null;
}

/** `GET /api/groceries/plan?month=YYYY-MM&today=YYYY-MM-DD`. */
export interface GroceryPlan {
  month: string;
  items: PlanItem[];
  /** What is usually bought and not on the list yet. */
  suggestions: PlanSuggestion[];
  /** Bought now and then: what lasts long and is probably running out, and what the person marked so. */
  sometimes: PlanSuggestion[];
  /** The months the suggestions come from, oldest first. */
  based_on: string[];
  /** Null without a groceries category. */
  spend: GrocerySpend | null;
}

// ---- recurring bills ----
export type Cadence = 'weekly' | 'monthly' | 'quarterly' | 'yearly';
/** auto: logged by itself on the due day; ask: waits for "Paid it". */
export type BillMode = 'auto' | 'ask';

export interface Bill {
  id: string;
  amount_cents: number;
  currency: string;
  description: string;
  category_id: string | null;
  category_name: string | null;
  cadence: Cadence;
  /** The first due day; every occurrence counts from it. 'YYYY-MM-DD' */
  anchor: string;
  /** The first occurrence not paid or skipped yet. 'YYYY-MM-DD' */
  next_due: string;
  mode: BillMode;
  created_at: number;
  updated_at: number;
}

/** `POST /api/bills`. */
export interface NewBill {
  amount_cents: number;
  currency?: string;
  description: string;
  category_id?: string | null;
  cadence: Cadence;
  /** 'YYYY-MM-DD' */
  first_due: string;
  mode: BillMode;
  /** The first occurrence is already paid: log it as an entry at this minute and move on to the next. */
  paid_at?: string | null;
  source?: EntrySource;
  raw_input?: string | null;
}

/** `PATCH /api/bills/:id`. A next_due off the bill's beat (or a new cadence) restarts the beat there. */
export type BillPatch = Partial<{
  amount_cents: number;
  /** Payments already logged keep the currency they were paid in. */
  currency: string;
  description: string;
  category_id: string | null;
  cadence: Cadence;
  next_due: string;
  mode: BillMode;
}>;

/** `POST /api/bills/:id/pay` and `/skip`: `due` is the next_due the person saw, so a second tap does nothing twice. */
export interface BillDueInput {
  due: string;
  /** pay only: when it was paid, 'YYYY-MM-DDTHH:MM'. */
  occurred_at?: string;
}

/** `GET /api/bills/:id`: the bill and the entries that paid it, newest first. */
export interface BillDetail {
  bill: Bill;
  entries: Entry[];
}

/** `POST /api/bills/sync`: every bill, after logging the automatic ones that came due. */
export interface BillsSync {
  bills: Bill[];
  /** Entries logged by this call. */
  logged: Entry[];
  /**
   * What one unit of each other currency the bills use is worth in the person's, at the latest
   * reference rates (EUR → CHF 0.93). A currency without a known rate is left out.
   */
  rates?: Record<string, number>;
  /** The person's currency `rates` are in. */
  home?: string;
}

/** A habit spotted in past entries that looks like a bill (`GET /api/bills/suggestions`). */
export interface BillSuggestion {
  key: string;
  description: string;
  amount_cents: number;
  currency: string;
  category_id: string | null;
  cadence: Cadence;
  seen: string[];
  next_due: string;
}

export interface SummaryCategory {
  category_id: string | null;
  name: string | null;
  total_cents: number;
  count: number;
  /**
   * Of total_cents, what is a fixed cost on its own: entries marked fixed and bills' payments. A
   * category flagged fixed is a fixed cost whole; the app adds that, so the flag applies at once.
   * Missing from summaries saved before it existed: none then.
   */
  fixed_cents?: number;
  prev_total_cents?: number;
}

export interface Summary {
  from: string;
  to: string;
  total_cents: number;
  count: number;
  by_category: SummaryCategory[];
  by_day: Array<{ day: string; total_cents: number; count: number }>;
  previous?: { total_cents: number; count: number };
  /** The day of the user's newest entry in any period ('YYYY-MM-DD'), null with none; can be after today. */
  last_day: string | null;
}

/** One calendar month of `GET /api/summary/months`: its total and per-category totals. */
export interface MonthSummary {
  month: string; // 'YYYY-MM'
  total_cents: number;
  count: number;
  by_category: SummaryCategory[];
}

/** `GET /api/summary/months?from=YYYY-MM&to=YYYY-MM`: every month in the range, oldest first, empty ones included. */
export interface MonthsSummary {
  months: MonthSummary[];
}

// ---- chat memory ----
/** One thing the person asked the chat to remember. */
export interface Memory {
  id: string;
  text: string;
  created_at: number;
}
export interface MemoryInput {
  text: string;
}

// ---- auth ----
/** Why a Google sign-in came back to `/login` without a session (the `error` query parameter). */
export type SignInError = 'cancelled' | 'failed' | 'signups_disabled';
export interface DeleteAccountInput {
  /** The account's email, typed again as confirmation. */
  email: string;
}
export interface Bootstrap {
  user: User;
  settings: Settings;
  categories: Category[];
}

// ---- push ----
export interface PushSubscriptionInput {
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } };
  user_agent?: string;
  lang: ResolvedLanguage;
  tz: string;
}
export interface PushSubscriptionRow {
  id: string;
  endpoint: string;
  user_agent: string | null;
  lang: ResolvedLanguage;
  tz: string;
  created_at: number;
  last_seen_at: number;
}
export type PushKind = 'reminder' | 'budget' | 'weekly' | 'monthly' | 'test';
export interface PushPayload {
  kind: PushKind;
  title: string;
  body: string;
  url: string;
  tag: string;
  lang: ResolvedLanguage;
  /** Reminder only: the local day, so "Skip today" can be recorded. */
  day?: string;
  actions?: Array<{ action: 'log' | 'skip' | 'open'; title: string }>;
}
