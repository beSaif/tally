/**
 * Edit / delete an existing entry (spec §3.7). Deleting shows a 5s "Entry deleted · UNDO" toast;
 * undo re-creates the entry with the same fields. Deleting a bill's latest payment makes that
 * occurrence due again, and undo pays it again.
 */
import { useState } from 'preact/hooks';
import type { Entry, EntryPatch } from '@shared/api';
import { isValidMinute } from '@shared/dates';
import { parseAmount } from '@shared/money';
import { t, type TKey } from '../i18n';
import { api } from '../lib/api';
import { deletePayment, recreate } from '../lib/bills';
import { amountInputValue } from '../lib/format';
import { addEntries, removeEntry, replaceEntry } from '../lib/ledger';
import { loadBalances, splitFields, splitOfEntry, splitProblem } from '../lib/shared-costs';
import { showToast } from '../lib/toast';
import { EntryFields, type EntryDraft } from './EntryFields';
import { IconTrash } from './Icons';
import Sheet from './Sheet';

function draftOf(e: Entry): EntryDraft {
  return {
    amount: amountInputValue(e.amount_cents),
    description: e.description,
    categoryId: e.category_id,
    occurredAt: e.occurred_at,
    note: e.note ?? '',
    currency: e.currency,
    // A bill's payment is a fixed cost already.
    fixed: e.bill_id ? undefined : e.fixed,
    // A bill's payment is never shared.
    split: e.bill_id ? undefined : splitOfEntry(e),
  };
}

function diff(e: Entry, d: EntryDraft): EntryPatch {
  const patch: EntryPatch = {};
  const cents = parseAmount(d.amount);
  if (cents !== null && cents !== e.amount_cents) patch.amount_cents = cents;
  if (d.description.trim() !== e.description) patch.description = d.description.trim();
  if (d.categoryId !== e.category_id) patch.category_id = d.categoryId;
  if (d.occurredAt !== e.occurred_at) patch.occurred_at = d.occurredAt;
  const note = d.note.trim() || null;
  if (note !== (e.note ?? null)) patch.note = note;
  if (d.fixed !== undefined && d.fixed !== e.fixed) patch.fixed = d.fixed;
  if (d.split) {
    const split = splitFields(d.split);
    if (split.split_with !== (e.split_with ?? null) || split.owed_cents !== (e.owed_cents ?? 0)) Object.assign(patch, split);
  }
  return patch;
}

async function deleteEntry(e: Entry): Promise<() => Promise<void>> {
  if (e.bill_id) return deletePayment(e);
  await api.deleteEntry(e.id);
  removeEntry(e.id);
  return async () => addEntries((await api.createEntries([recreate(e)])).entries, { fresh: true });
}

export default function EntrySheet({ entry, onClose }: { entry: Entry; onClose: () => void }) {
  const [draft, setDraft] = useState<EntryDraft>(() => draftOf(entry));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TKey | null>(null);

  const save = async () => {
    const cents = parseAmount(draft.amount);
    if (cents === null) return setError('capture.invalidAmount');
    if (!draft.description.trim()) return setError('capture.invalidWhat');
    if (!isValidMinute(draft.occurredAt)) return setError('capture.invalidWhen');
    const splitError = splitProblem(draft.split);
    if (splitError) return setError(splitError);
    const patch = diff(entry, draft);
    if (Object.keys(patch).length === 0) return onClose();
    setBusy(true);
    setError(null);
    try {
      const res = await api.patchEntry(entry.id, patch);
      replaceEntry(res.entry);
      if (patch.split_with !== undefined || entry.split_with) void loadBalances();
      onClose();
    } catch {
      setBusy(false);
      setError('entry.saveFailed');
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const undo = await deleteEntry(entry);
      if (entry.split_with) void loadBalances();
      onClose();
      const onAction = () =>
        void undo()
          .then(() => (entry.split_with ? loadBalances() : undefined))
          .catch(() => showToast({ text: t('entry.saveFailed') }));
      showToast({ text: t('entry.deleted'), actionLabel: t('entry.undo'), onAction, duration: 5000 });
    } catch {
      setBusy(false);
      setError('entry.deleteFailed');
    }
  };

  return (
    <Sheet label={t('entry.title')} onClose={busy ? undefined : onClose} focusKey={confirming ? 'confirm' : 'edit'}>
      <div class="sheet-head">
        <span class="lbl">{t('entry.title')}</span>
        <button type="button" class="ibtn ghost sm" aria-label={t('entry.delete')} onClick={() => setConfirming(true)} disabled={busy || confirming}>
          <IconTrash />
        </button>
      </div>
      {confirming ? (
        <div class="confirm">
          <p class="confirm-q">{t('entry.confirmDelete')}</p>
          {error ? <p class="err line">{t(error)}</p> : null}
          <div class="btns even">
            <button type="button" class="btn" onClick={() => setConfirming(false)} disabled={busy}>
              {t('common.cancel')}
            </button>
            <button type="button" class="btn danger-fill" onClick={() => void remove()} disabled={busy}>
              {busy ? '…' : t('common.delete')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div class="sheet-body">
            <EntryFields
              draft={draft}
              onChange={(p) => {
                setError(null);
                setDraft((d) => ({ ...d, ...p }));
              }}
            />
          </div>
          {error ? <p class="err line">{t(error)}</p> : null}
          <div class="btns">
            <button type="button" class="btn" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </button>
            <button type="button" class="btn primary" onClick={() => void save()} disabled={busy}>
              {busy ? '…' : t('common.save')}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}
