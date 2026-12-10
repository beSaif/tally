/**
 * This week's allowance (src/shared/allowance.ts), worked out from the loaded state: the current
 * month of the ledger, the budget, the categories flagged fixed and the bills. Null without a
 * budget, or until the month and the bills have loaded. `today` moves on at midnight and when the
 * app comes back on a new day (lib/today.ts).
 */
import { computed } from '@preact/signals';
import { weeklyAllowance, type Allowance, type AllowanceInput } from '@shared/allowance';
import { allowanceInput } from './allowance-view';
import { bills, billsLoaded } from './bills';
import { months } from './ledger';
import { categories, currency, settings } from './store';
import { today } from './today';

/** What the allowance is worked out from (null until it can be); the confirm sheet adds its drafts to it. */
export const allowanceSource = computed<AllowanceInput | null>(() =>
  allowanceInput({
    today: today.value,
    block: months.value[0],
    budgetCents: settings.value?.budget_cents ?? null,
    categories: categories.value,
    bills: bills.value,
    billsLoaded: billsLoaded.value,
    currency: currency.value,
  }),
);

export const allowance = computed<Allowance | null>(() => {
  const input = allowanceSource.value;
  return input ? weeklyAllowance(input) : null;
});
