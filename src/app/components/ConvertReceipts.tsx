/**
 * Settings → Old receipts: reads the notes of receipts logged before items existed (lib/convert.ts),
 * shows what it made of each one, and stores the ones left ticked. Nothing is written before that.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Entry } from '@shared/api';
import { formatAmount } from '@shared/money';
import { lang, t, type TKey } from '../i18n';
import { AiError } from '../lib/ai/types';
import { api } from '../lib/api';
import { CONVERT_BATCH, isCut, readNotes } from '../lib/convert';
import { dayShortMonthYear, todayLocal } from '../lib/format';
import { itemDrafts, itemsOf, itemsProblem, loadProducts, quantityLabel, type ItemDraft } from '../lib/items';
import { replaceEntries } from '../lib/ledger';
import { hasAiKey, resolveModel } from '../lib/store';
import { showToast } from '../lib/toast';
import { linkTo } from '../router';
import { IconOk } from './Icons';
import { ItemsEditor } from './ItemsBlock';

interface Row {
  entry: Entry;
  items: ItemDraft[];
  checked: boolean;
}

export default function ConvertReceipts() {
  const [found, setFound] = useState<{ entries: Entry[]; count: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  /** Read, but the note names nothing. */
  const [blank, setBlank] = useState<string[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<TKey | null>(null);
  const abort = useRef<AbortController | null>(null);

  const load = async () => {
    setFailed(false);
    try {
      setFound(await api.convertible());
    } catch {
      setFailed(true);
    }
  };
  useEffect(() => {
    void load();
    void loadProducts();
    return () => abort.current?.abort();
  }, []);

  const read = async () => {
    const model = resolveModel('fast');
    if (!model || !found) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setError(null);
    const known = new Set([...rows.map((r) => r.entry.id), ...blank]);
    const todo = found.entries.filter((e) => !known.has(e.id));
    try {
      for (let i = 0; i < todo.length; i += CONVERT_BATCH) {
        setProgress({ done: i, total: todo.length });
        const chunk = todo.slice(i, i + CONVERT_BATCH);
        const read = await readNotes(model, chunk, { signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        // Entries the answer left out are neither shown nor marked: they come up again next time.
        setRows((r) => [...r, ...chunk.flatMap((entry) => (read.get(entry.id)?.length ? [{ entry, items: itemDrafts(read.get(entry.id)), checked: true }] : []))]);
        setBlank((b) => [...b, ...chunk.filter((e) => read.get(e.id)?.length === 0).map((e) => e.id)]);
      }
    } catch (err) {
      const code = err instanceof AiError ? err.code : 'unknown';
      if (code !== 'aborted') setError(code === 'network' ? 'gemini.network' : code === 'quota' ? 'gemini.quota' : code === 'invalid_key' ? 'gemini.invalid_key' : code === 'bad_response' ? 'gemini.bad_response' : 'gemini.unknown');
    } finally {
      setProgress(null);
    }
  };

  const chosen = rows.filter((r) => r.checked && itemsOf(r.items).length);
  const save = async () => {
    for (const r of chosen) {
      const problem = itemsProblem(r.items);
      if (problem) return setError(problem);
    }
    setSaving(true);
    setError(null);
    let saved = 0;
    try {
      for (let i = 0; i < chosen.length; i += 50) {
        const part = chosen.slice(i, i + 50);
        const { entries } = await api.convertEntries(part.map((r) => ({ id: r.entry.id, items: itemsOf(r.items) })));
        replaceEntries(entries);
        saved += entries.length;
        // What is stored leaves the list, so a failure part-way never offers it twice.
        const gone = new Set(part.map((r) => r.entry.id));
        setRows((all) => all.filter((r) => !gone.has(r.entry.id)));
      }
      if (blank.length) {
        await api.skipConvertible(blank);
        setBlank([]);
      }
      showToast({ text: t('convert.saved', { count: saved }) });
      void loadProducts(true);
    } catch {
      setError('entry.saveFailed');
    } finally {
      setSaving(false);
      void load();
    }
  };

  const skipBlank = async () => {
    try {
      await api.skipConvertible(blank);
      setBlank([]);
      void load();
    } catch {
      setError('plan.failed');
    }
  };

  const unread = (found?.entries.length ?? 0) - rows.length - blank.length;
  return (
    <div class="convert">
      <p class="note">{t('convert.lead')}</p>
      {failed ? (
        <p>
          {t('convert.loadFailed')}{' '}
          <button type="button" class="link" onClick={() => void load()}>
            {t('common.tryAgain')}
          </button>
        </p>
      ) : found && !found.count && !rows.length ? (
        <p class="convert-none">{t('convert.none')}</p>
      ) : found && unread > 0 ? (
        <div class="convert-start">
          <p class="convert-count">{t('convert.found', { count: found.count - rows.length - blank.length })}</p>
          {!hasAiKey.value ? (
            <p>
              {t('convert.needKey')}{' '}
              <a class="link" href="/settings/ai" onClick={linkTo('/settings/ai')}>
                {t('convert.addKey')}
              </a>
            </p>
          ) : progress ? (
            <div class="convert-busy" role="status">
              <span>{t('convert.reading', { done: progress.done, total: progress.total })}</span>
              <button type="button" class="link" onClick={() => abort.current?.abort()}>
                {t('convert.stop')}
              </button>
            </div>
          ) : (
            <button type="button" class={`btn${rows.length ? '' : ' primary'}`} disabled={saving} onClick={() => void read()}>
              {t('convert.start')}
            </button>
          )}
        </div>
      ) : null}
      {rows.length ? (
        <>
          <h2 class="lbl convert-review">{t('convert.review')}</h2>
          <ul class="convert-rows">
            {rows.map((r) => (
              <ConvertRow key={r.entry.id} row={r} onChange={(patch) => setRows((all) => all.map((x) => (x === r ? { ...x, ...patch } : x)))} />
            ))}
          </ul>
        </>
      ) : null}
      {blank.length && !progress ? (
        <p class="note">
          {t('convert.noItemsCount', { count: blank.length })}{' '}
          {rows.length ? null : (
            <button type="button" class="link" onClick={() => void skipBlank()}>
              {t('convert.skipAll')}
            </button>
          )}
        </p>
      ) : null}
      {error ? (
        <p class="err line" role="alert">
          {t(error)}
        </p>
      ) : null}
      {rows.length ? (
        <div class="convert-foot">
          <button type="button" class="btn primary" disabled={saving || progress !== null || !chosen.length} onClick={() => void save()}>
            {saving ? '…' : t('convert.save', { count: chosen.length })}
          </button>
          <p class="note">{t('convert.kept')}</p>
        </div>
      ) : null}
    </div>
  );
}

function ConvertRow({ row, onChange }: { row: Row; onChange: (patch: Partial<Row>) => void }) {
  const [editing, setEditing] = useState(false);
  const { entry } = row;
  const items = itemsOf(row.items);
  return (
    <li class={row.checked ? '' : 'off'}>
      <div class="convert-head">
        <button type="button" class={`check${row.checked ? '' : ' off'}`} role="checkbox" aria-checked={row.checked} aria-label={t('convert.include', { name: entry.description })} onClick={() => onChange({ checked: !row.checked })}>
          {row.checked ? <IconOk /> : null}
        </button>
        <span class="row-text">
          <span class="n">{entry.description}</span>
          <span class="c">
            {dayShortMonthYear(entry.occurred_at.slice(0, 10), todayLocal(), lang.value)} · {t('items.count', { count: items.length })}
          </span>
        </span>
        <span class="mono">{formatAmount(entry.amount_cents)}</span>
        <button type="button" class="link" onClick={() => setEditing(!editing)}>
          {t(editing ? 'items.done' : 'common.edit')}
        </button>
      </div>
      {editing ? (
        <>
          <p class="convert-note">{entry.note}</p>
          <ItemsEditor items={row.items} onChange={(next) => onChange({ items: next })} />
        </>
      ) : (
        <p class="convert-items">
          {items.map((i) => [quantityLabel(i.quantity, i.unit), i.product, i.amount_cents === null ? '' : formatAmount(i.amount_cents)].filter(Boolean).join(' ')).join(', ') || t('convert.noItems')}
        </p>
      )}
      {isCut(entry.note) ? <p class="convert-cut">{t('convert.cut')}</p> : null}
    </li>
  );
}
