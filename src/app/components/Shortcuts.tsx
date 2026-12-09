/** The keyboard-shortcuts help: a side-panel sheet listing every shortcut, opened with `?`. */
import { signal } from '@preact/signals';
import { t } from '../i18n';
import { IconClose } from './Icons';
import Sheet from './Sheet';

export const shortcutsOpen = signal(false);

function Keys({ keys }: { keys: string[] }) {
  return (
    <span class="keys-combo">
      {keys.map((k, i) => (
        <>
          {i > 0 ? <span class="keys-then">{t('keys.then')}</span> : null}
          <kbd>{k}</kbd>
        </>
      ))}
    </span>
  );
}

export default function Shortcuts() {
  if (!shortcutsOpen.value) return null;
  const close = () => {
    shortcutsOpen.value = false;
  };
  const go = (k: string, page: string) => ({ keys: ['G', k], label: t('keys.goto', { page }) });
  const rows: { keys: string[]; label: string }[] = [
    { keys: ['N'], label: t('keys.new') },
    { keys: ['/'], label: t('keys.search') },
    go('D', t('nav.dashboard')),
    go('T', t('nav.transactions')),
    go('A', t('nav.analytics')),
    go('B', t('nav.bills')),
    go('C', t('nav.chat')),
    go('R', t('nav.report')),
    go('S', t('common.settings')),
    { keys: ['?'], label: t('keys.help') },
    { keys: ['Esc'], label: t('keys.close') },
  ];
  return (
    <Sheet label={t('keys.title')} onClose={close} class="keys-sheet">
      <div class="sheet-head">
        <span class="lbl ink">{t('keys.title')}</span>
        <button type="button" class="ibtn ghost sm" aria-label={t('common.close')} onClick={close}>
          <IconClose />
        </button>
      </div>
      <ul class="keys-list">
        {rows.map((r) => (
          <li key={r.label}>
            <span>{r.label}</span>
            <Keys keys={r.keys} />
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
