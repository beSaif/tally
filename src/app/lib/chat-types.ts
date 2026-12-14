/**
 * Shapes the finance chat renders and keeps: turns, the cards tools put under an answer, and the
 * changes a write tool proposes (nothing is written until the person taps Confirm on its card).
 */
import type { Bill, BillPatch, Cadence, BillMode, Category, Entry, EntryPatch, NewEntry } from '@shared/api';

export type Depth = 'quick' | 'deep';

/** One proposed new entry, with the category name shown on the card. */
export type ProposedEntry = NewEntry & { category_name: string | null };

/** One proposed edit: the entry as it is and what would change. */
export type ProposedChange = { before: Entry; patch: EntryPatch; category_name?: string | null };

export type BillDraft = {
  amount_cents: number;
  currency: string;
  description: string;
  category_id: string | null;
  category_name: string | null;
  cadence: Cadence;
  first_due: string;
  mode: BillMode;
  /** Its first day has come and it is already paid: logged at once. */
  paid: boolean;
};

export type PendingAction =
  | { type: 'add_entries'; entries: ProposedEntry[] }
  | { type: 'update_entries'; changes: ProposedChange[] }
  | { type: 'delete_entries'; entries: Entry[] }
  | { type: 'create_bill'; bill: BillDraft }
  | { type: 'update_bill'; before: Bill; patch: BillPatch; category_name?: string | null }
  | { type: 'bill_action'; bill: Bill; action: 'pay' | 'skip' | 'delete' }
  | { type: 'set_budget'; category: Category | null; before: number | null; after: number | null };

export type ActionStatus = 'pending' | 'applying' | 'done' | 'cancelled' | 'failed' | 'undone';

export type ChartPoint = { label: string; cents: number };

/** A period at a glance, as Analytics shows it: total, change, the days (or months), categories. */
export type SummaryCard = {
  id: string;
  kind: 'summary';
  title: string;
  from: string;
  to: string;
  totalCents: number;
  count: number;
  /** The compared period's total, and its name ("September", "1–5 Sept"); null with nothing to compare. */
  prevCents: number | null;
  comparedWith: string;
  /** Columns per month rather than per day (spans over two months). */
  byMonth: boolean;
  days: Array<{ day: string; cents: number }>;
  categories: Array<{ id: string | null; name: string | null; cents: number }>;
  /** The monthly budget, for a calendar month. */
  budgetCents: number | null;
  /** The same period in Analytics, when it is a week, month or year. */
  link: string | null;
};

export type Card =
  | { id: string; kind: 'entries'; title: string; entries: Entry[]; totalCents: number; more: number }
  | { id: string; kind: 'chart'; title: string; layout: 'bars' | 'columns'; points: ChartPoint[] }
  | SummaryCard
  | { id: string; kind: 'link'; label: string; to: string }
  | { id: string; kind: 'memory'; op: 'saved' | 'forgot'; memoryId: string; text: string; undone?: boolean }
  | {
      id: string;
      kind: 'action';
      action: PendingAction;
      status: ActionStatus;
      /** For a list of rows: which ones are ticked (all by default). */
      selected: boolean[];
      /** What happened, once confirmed (shown on the card). */
      result?: string;
      /** Entry ids an undo needs: created ones, or the ones before a delete. */
      undoable?: boolean;
    };

export type UserTurn = {
  id: string;
  role: 'user';
  text: string;
  depth: Depth;
  /** A small data: URL of the photo sent with this message. */
  image?: string;
  /** The text came from a voice note. */
  voice?: boolean;
};

export type AssistantTurn = {
  id: string;
  role: 'assistant';
  text: string;
  depth: Depth;
  status: 'thinking' | 'done' | 'error';
  modelLabel: string | null;
  errorKey?: string;
  /** What the assistant looked at or did, in order ("Looked at October's entries"). */
  steps?: string[];
  cards?: Card[];
};

export type ChatTurn = UserTurn | AssistantTurn;
