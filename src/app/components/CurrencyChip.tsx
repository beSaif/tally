/**
 * The currency next to an amount on the confirm and edit sheets, as a small chip that opens the
 * device's own picker: the person's currency and the ones they use first, then every other one.
 */
import { t } from '../i18n';
import { currencyChoices } from '../lib/bills';

export default function CurrencyChip({ value, onChange }: { value: string; onChange: (currency: string) => void }) {
  const { top, more } = currencyChoices(value);
  return (
    <span class="cur-chip">
      <select aria-label={t('currency.label')} value={value} onChange={(e) => onChange(e.currentTarget.value)}>
        {top.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
        {more.length > 0 ? (
          <optgroup label={t('currency.more')}>
            {more.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>
      <span class="caret" aria-hidden="true">
        ▾
      </span>
    </span>
  );
}
