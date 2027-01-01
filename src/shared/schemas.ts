import { z } from 'zod';
import { isValidDay, isValidMinute } from './dates';
import { MAX_ITEMS, MAX_LASTS_DAYS } from './items';

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const resolvedLanguageSchema = z.enum(['en', 'fr']);
export const languageSchema = z.enum(['auto', 'en', 'fr']);
export const currencySchema = z.string().regex(/^[A-Z]{3}$/);
export const daySchema = z.string().refine(isValidDay, 'expected YYYY-MM-DD');
export const minuteSchema = z.string().refine(isValidMinute, 'expected YYYY-MM-DDTHH:MM');
export const hhmmSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const entrySourceSchema = z.enum(['text', 'voice', 'photo', 'manual']);

export const deleteAccountSchema = z.object({ email: emailSchema });

export const notificationPrefsSchema = z.object({
  reminder: z.boolean(),
  reminder_time: hhmmSchema,
  reminder_only_if_empty: z.boolean(),
  budget: z.boolean(),
  weekly: z.boolean(),
  monthly: z.boolean(),
});

export const settingsInputSchema = z.object({
  currency: currencySchema.optional(),
  language: languageSchema.optional(),
  budget_cents: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  model: z.string().trim().min(1).max(80).optional(),
  setup_complete: z.boolean().optional(),
  notifications: notificationPrefsSchema.partial().optional(),
  apple_pay: z.object({ open: z.boolean(), inbox: z.boolean() }).partial().optional(),
});

/** What a shortcut sends to queue a payment. Lenient on shape: Shortcuts' types vary by locale. */
/**
 * One Apple Pay payment from the shortcut: `merchant` and `amount` when the shortcut can pick them
 * out, or the whole payment as one `text` (what Shortcut Input gives as Text) for the AI to read.
 */
export const paymentInputSchema = z
  .object({
    merchant: z.string().trim().min(1).max(120).optional(),
    amount: z.union([z.number().min(0).max(10_000_000), z.string().trim().min(1).max(40)]).optional(),
    text: z.string().trim().min(1).max(1000).optional(),
    card: z.string().trim().max(80).nullable().optional(),
    at: z.string().trim().max(40).nullable().optional(),
  })
  .refine((p) => p.text !== undefined || (p.merchant !== undefined && p.amount !== undefined), {
    message: 'Send merchant and amount, or text',
  });

export const categoriesInputSchema = z.object({
  categories: z.array(z.object({ id: z.string().uuid().optional(), name: z.string().trim().min(1).max(40) })).max(60),
});

export const categoryPatchSchema = z
  .object({ budget_cents: z.number().int().min(100).max(1_000_000_000).nullable().optional(), fixed: z.boolean().optional() })
  .refine((p) => p.budget_cents !== undefined || p.fixed !== undefined, 'nothing to change');

export const itemUnitSchema = z.enum(['pcs', 'kg', 'l']);
export const entryItemSchema = z.object({
  name: z.string().trim().min(1).max(120),
  product: z.string().trim().min(1).max(60),
  quantity: z.number().positive().max(9999),
  unit: itemUnitSchema,
  amount_cents: z.number().int().min(-1_000_000_000).max(1_000_000_000).nullable(),
  fresh: z.boolean(),
  lasts_days: z.number().int().min(1).max(MAX_LASTS_DAYS).optional(),
});
export const entryItemsSchema = z.array(entryItemSchema).max(MAX_ITEMS);

export const newEntrySchema = z.object({
  amount_cents: z.number().int().min(0).max(1_000_000_000),
  currency: currencySchema.optional(),
  description: z.string().trim().min(1).max(200),
  category_id: z.string().uuid().nullable().optional(),
  category: z.string().trim().max(40).nullable().optional(),
  occurred_at: minuteSchema,
  note: z.string().trim().max(500).nullable().optional(),
  source: entrySourceSchema,
  raw_input: z.string().max(4000).nullable().optional(),
  fixed: z.boolean().optional(),
  /** The device's id for this entry: the same id sent again is stored once (an offline retry). */
  client_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
  split_with: z.string().trim().max(40).nullable().optional(),
  owed_cents: z.number().int().min(0).max(1_000_000_000).optional(),
  items: entryItemsSchema.optional(),
});
export const entriesCreateSchema = z.object({ entries: z.array(newEntrySchema).min(1).max(50) });
export const entryPatchSchema = newEntrySchema.omit({ client_id: true }).partial();

/** Transactions search (GET /api/entries/search and the filtered export): every key optional. */
export const entrySearchQuerySchema = z.object({
  q: z.string().max(200).optional(),
  c: z
    .string()
    .max(2000)
    .refine((s) => s.split(',').every((id) => id === 'none' || z.string().uuid().safeParse(id).success), 'expected category ids')
    .optional(),
  from: daySchema.optional(),
  to: daySchema.optional(),
  min: z.string().regex(/^\d{1,9}(?:[.,]\d{1,2})?$/, 'expected an amount').optional(),
  max: z.string().regex(/^\d{1,9}(?:[.,]\d{1,2})?$/, 'expected an amount').optional(),
});

/** Most entries one bulk request may touch. */
export const MAX_BULK = 1000;
const bulkIdsSchema = z.array(z.string().uuid()).min(1).max(MAX_BULK);
/** What a bulk change may set: the category (null clears it) and the fixed-cost mark. */
export const bulkPatchSchema = z
  .object({ category_id: z.string().uuid().nullable().optional(), fixed: z.boolean().optional() })
  .refine((p) => p.category_id !== undefined || p.fixed !== undefined, 'nothing to change');
/**
 * POST /api/entries/bulk. `update` applies each change to its ids (several changes let an undo put
 * back what each entry had); `delete` removes the ids.
 */
export const entriesBulkSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('update'),
    changes: z
      .array(z.object({ ids: bulkIdsSchema, patch: bulkPatchSchema }))
      .min(1)
      .max(100)
      .refine((cs) => cs.reduce((n, c) => n + c.ids.length, 0) <= MAX_BULK, `at most ${MAX_BULK} entries`),
  }),
  z.object({ action: z.literal('delete'), ids: bulkIdsSchema }),
]);

/** POST /api/shared/settle: everything one person owes (`name`), or just some of their entries (`ids`). */
export const settleSchema = z.union([
  z.object({ name: z.string().trim().min(1).max(40) }).strict(),
  z.object({ ids: z.array(z.string().uuid()).min(1).max(MAX_BULK) }).strict(),
]);
/** POST /api/shared/reopen: entries marked paid back by mistake are owed again. */
export const reopenSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(MAX_BULK) });

export const cadenceSchema = z.enum(['weekly', 'monthly', 'quarterly', 'yearly']);
export const billModeSchema = z.enum(['auto', 'ask']);
const amountCentsSchema = z.number().int().min(0).max(1_000_000_000);
const descriptionSchema = z.string().trim().min(1).max(200);

export const newBillSchema = z.object({
  amount_cents: amountCentsSchema,
  currency: currencySchema.optional(),
  description: descriptionSchema,
  category_id: z.string().uuid().nullable().optional(),
  cadence: cadenceSchema,
  first_due: daySchema,
  mode: billModeSchema,
  paid_at: minuteSchema.nullable().optional(),
  source: entrySourceSchema.optional(),
  raw_input: z.string().max(4000).nullable().optional(),
});
export const billPatchSchema = z
  .object({
    amount_cents: amountCentsSchema.optional(),
    currency: currencySchema.optional(),
    description: descriptionSchema.optional(),
    category_id: z.string().uuid().nullable().optional(),
    cadence: cadenceSchema.optional(),
    next_due: daySchema.optional(),
    mode: billModeSchema.optional(),
  })
  .refine((p) => Object.values(p).some((v) => v !== undefined), 'nothing to change');
export const billDueSchema = z.object({ due: daySchema, occurred_at: minuteSchema.optional() });
export const todaySchema = z.object({ today: daySchema });
export const dismissSchema = z.object({ key: z.string().min(1).max(260) });

export const rangeQuerySchema = z.object({ from: daySchema, to: daySchema });
export const summaryQuerySchema = z.object({
  from: daySchema,
  to: daySchema,
  prev_from: daySchema.optional(),
  prev_to: daySchema.optional(),
});
export const monthSchema = z.string().refine((s) => /^\d{4}-\d{2}$/.test(s) && isValidDay(`${s}-01`), 'expected YYYY-MM');
/** POST /api/groceries/convert: items read from old notes; an entry that has some already is left alone. */
export const convertSchema = z.object({ changes: z.array(z.object({ id: z.string().uuid(), items: entryItemsSchema.min(1) })).min(1).max(50) });
export const idsSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(MAX_BULK) });
const productSchema = z.string().trim().min(1).max(60);
export const renameProductSchema = z.object({ from: productSchema, to: productSchema });
export const habitSchema = z.object({ product: productSchema, habit: z.enum(['monthly', 'sometimes', 'never']).nullable() });
export const planQuerySchema = z.object({ month: monthSchema, today: daySchema });
export const newPlanItemSchema = z.object({
  product: productSchema,
  quantity: z.number().positive().max(9999),
  unit: itemUnitSchema,
  price_cents: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  fresh: z.boolean().optional(),
  checked: z.boolean().nullable().optional(),
});
export const planAddSchema = z.object({ month: monthSchema, items: z.array(newPlanItemSchema).min(1).max(300) });
export const planPatchSchema = newPlanItemSchema.partial().refine((p) => Object.values(p).some((v) => v !== undefined), 'nothing to change');
export const monthsQuerySchema = z.object({ from: monthSchema, to: monthSchema });

export const pushSubscribeSchema = z.object({
  subscription: z.object({
    endpoint: z.string().url().max(2000),
    keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(10).max(100) }),
  }),
  user_agent: z.string().max(500).optional(),
  lang: resolvedLanguageSchema,
  tz: z.string().min(1).max(64),
});
export const pushPatchSchema = z.object({ lang: resolvedLanguageSchema.optional(), tz: z.string().min(1).max(64).optional() });
export const pushTestSchema = z.object({ endpoint: z.string().url().max(2000).optional() });
export const pushSkipSchema = z.object({ day: daySchema });

/** One receipt line as the model writes it. Lenient: a bad line must not lose the whole receipt. */
export const rawItemSchema = z.object({
  name: z.string().catch('').default(''),
  product: z.string().catch('').default(''),
  quantity: z.coerce.number().nullable().catch(null).default(null),
  unit: z.string().nullable().catch(null).default(null),
  // Not coerced: null (not known) must never turn into 0.
  price: z.union([z.number(), z.string()]).nullable().catch(null).default(null),
  fresh: z.boolean().catch(false).default(false),
  lasts_days: z.number().optional().catch(undefined),
});
export type RawItem = z.infer<typeof rawItemSchema>;
export const convertResponseSchema = z.object({
  receipts: z.array(z.object({ id: z.coerce.string(), items: z.array(rawItemSchema).nullable().catch(null).default(null) })).default([]),
});

/** What Gemini must return for a parse request (validated client-side before anything is shown). */
export const geminiParseSchema = z.object({
  transcript: z.string().default(''),
  entries: z
    .array(
      z.object({
        amount: z.coerce.number().min(0),
        currency: z.string().default(''),
        description: z.string().default(''),
        category: z.string().nullable().default(null),
        occurred_at: z.string().default(''),
        note: z.string().nullable().default(null),
        confidence: z.coerce.number().min(0).max(1).default(0.5),
        repeat: z.string().nullable().default(null),
        split_with: z.string().nullable().default(null),
        owed: z.coerce.number().min(0).nullable().catch(null).default(null),
        items: z.array(rawItemSchema).nullable().catch(null).default(null),
      }),
    )
    .default([]),
  reply: z.string().nullable().default(null),
  // Lenient: anything else falls back to a plain log / quick answer.
  intent: z.enum(['log', 'ask']).catch('log'),
  depth: z.enum(['quick', 'deep']).catch('quick'),
});
export type GeminiParseRaw = z.infer<typeof geminiParseSchema>;

/** At most this many memories per person: the chat reads all of them into every prompt. */
export const MAX_MEMORIES = 50;
export const memoryInputSchema = z.object({ text: z.string().trim().min(1).max(300) });
