/**
 * Applies a change the chat proposed, once the person taps Confirm on its card. It goes through
 * the same paths as the rest of the app (ledger, bills, settings), so Home, Analytics and the
 * bills calendar show it at once. Returns a line for the model's next turn and, for entries, an
 * undo.
 */
import type { Entry, EntryPatch, NewEntry } from '@shared/api';
import { toLocalMinute } from '@shared/dates';
import { formatAmount } from '@shared/money';
import { api } from './api';
import { createBill, deleteBill, payBill, recreate, skipBill, syncBills, updateBill } from './bills';
import type { PendingAction } from './chat-types';
import { addEntries, removeEntry, replaceEntry } from './ledger';
import { shortId } from './memory';
import { currency, updateCategory, updateSettings } from './store';

export type Applied = { summary: string; undo?: () => Promise<void> };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? 'y' : 'ies'}`;

/** The fields of `before` that `patch` changes, as a patch that puts them back. */
export function reversePatch(before: Entry, patch: EntryPatch): EntryPatch {
  const out: EntryPatch = {};
  if (patch.amount_cents !== undefined) out.amount_cents = before.amount_cents;
  if (patch.currency !== undefined) out.currency = before.currency;
  if (patch.description !== undefined) out.description = before.description;
  if (patch.category_id !== undefined) out.category_id = before.category_id;
  if (patch.occurred_at !== undefined) out.occurred_at = before.occurred_at;
  if (patch.note !== undefined) out.note = before.note;
  if (patch.fixed !== undefined) out.fixed = before.fixed;
  if (patch.items !== undefined) out.items = before.items ?? [];
  return out;
}

export async function applyAction(action: PendingAction, selected: readonly boolean[]): Promise<Applied> {
  const picked = <T,>(list: readonly T[]) => list.filter((_, i) => selected[i] !== false);
  const cur = currency.value;
  switch (action.type) {
    case 'add_entries': {
      const rows: NewEntry[] = picked(action.entries).map(({ category_name: _n, ...e }) => e);
      const { entries } = await api.createEntries(rows);
      addEntries(entries, { fresh: true });
      return {
        summary: `added ${plural(entries.length, 'entr')}: ${entries.map((e) => `[${shortId(e.id)}] ${e.description} ${formatAmount(e.amount_cents)} ${e.currency}`).join(', ')}`,
        undo: async () => {
          for (const e of entries) {
            await api.deleteEntry(e.id);
            removeEntry(e.id);
          }
        },
      };
    }
    case 'update_entries': {
      const done: Array<{ before: Entry; patch: EntryPatch }> = [];
      for (const c of picked(action.changes)) {
        const { entry } = await api.patchEntry(c.before.id, c.patch);
        replaceEntry(entry);
        done.push({ before: c.before, patch: c.patch });
      }
      return {
        summary: `changed ${plural(done.length, 'entr')}: ${done.map((d) => `[${shortId(d.before.id)}]`).join(', ')}`,
        undo: async () => {
          for (const d of done) replaceEntry((await api.patchEntry(d.before.id, reversePatch(d.before, d.patch))).entry);
        },
      };
    }
    case 'delete_entries': {
      const gone: Entry[] = [];
      for (const e of picked(action.entries)) {
        await api.deleteEntry(e.id);
        removeEntry(e.id);
        gone.push(e);
      }
      // A bill's payment moves the bill back: show what the server has now.
      if (gone.some((e) => e.bill_id)) void syncBills();
      return {
        summary: `deleted ${plural(gone.length, 'entr')}`,
        undo: async () => {
          const { entries } = await api.createEntries(gone.map(recreate));
          addEntries(entries, { fresh: true });
        },
      };
    }
    case 'create_bill': {
      const b = action.bill;
      const { bill, entry } = await createBill({
        amount_cents: b.amount_cents,
        currency: b.currency,
        description: b.description,
        category_id: b.category_id,
        cadence: b.cadence,
        first_due: b.first_due,
        mode: b.mode,
        paid_at: b.paid ? `${b.first_due}T12:00` : null,
        source: 'text',
      });
      return { summary: `set up the bill [${shortId(bill.id)}] ${bill.description}, next due ${bill.next_due}${entry ? ', first payment logged' : ''}` };
    }
    case 'update_bill': {
      const bill = await updateBill(action.before.id, action.patch);
      return { summary: `changed the bill [${shortId(bill.id)}] ${bill.description}, next due ${bill.next_due}` };
    }
    case 'bill_action': {
      const b = action.bill;
      if (action.action === 'pay') {
        const { bill, entry } = await payBill(b, toLocalMinute(new Date()));
        return { summary: `paid ${b.description}: logged [${shortId(entry.id)}], next due ${bill.next_due}` };
      }
      if (action.action === 'skip') {
        const bill = await skipBill(b);
        return { summary: `skipped ${b.description}, next due ${bill.next_due}` };
      }
      await deleteBill(b.id);
      return { summary: `stopped the bill ${b.description}` };
    }
    case 'set_budget': {
      if (!action.category) {
        await updateSettings({ budget_cents: action.after });
        return { summary: action.after === null ? 'removed the monthly budget' : `monthly budget is now ${formatAmount(action.after)} ${cur}` };
      }
      await updateCategory(action.category.id, { budget_cents: action.after });
      return { summary: action.after === null ? `removed the ${action.category.name} budget` : `${action.category.name} budget is now ${formatAmount(action.after)} ${cur}` };
    }
  }
}
