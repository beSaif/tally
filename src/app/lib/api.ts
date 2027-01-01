/**
 * Typed client for the Worker API (spec §6). JSON in/out, cookie session (same origin).
 * Errors become `ApiError` with the server's code; a network failure is the `offline` code.
 * A 401 `unauthorized` means the session is gone: the registered handler logs the app out.
 * Signing in is not a call: the browser leaves for `/api/auth/google/start` and comes back signed in.
 */
import type {
  Bill,
  BillDetail,
  BillDueInput,
  BillPatch,
  BillsSync,
  BillSuggestion,
  Bootstrap,
  CategoriesInput,
  Category,
  CategoryPatch,
  DeleteAccountInput,
  EntriesBulkInput,
  EntriesBulkResult,
  Entry,
  EntryPatch,
  EntrySearchResult,
  Memory,
  MemoryInput,
  MonthsSummary,
  ErrorCode,
  ConvertibleEntries,
  EntryItem,
  GroceryPlan,
  Habit,
  NewPlanItem,
  PlanItemPatch,
  Product,
  NewBill,
  NewEntry,
  Payment,
  PaymentLink,
  PushSubscriptionInput,
  PushSubscriptionRow,
  ResolvedLanguage,
  Settings,
  SettingsInput,
  ReopenInput,
  SettleInput,
  SettleResult,
  SharedOverview,
  Summary,
} from '@shared/api';
import type { EntrySearchParams } from '@shared/search';

export type ApiErrorCode = ErrorCode | 'offline' | 'http';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  constructor(code: ApiErrorCode, status: number, message?: string) {
    super(message ?? code);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

export const isAbortError = (e: unknown): boolean =>
  (e instanceof DOMException || e instanceof Error) && (e.name === 'AbortError' || e.name === 'TimeoutError');

interface Handlers {
  unauthorized?: () => void;
  offline?: () => void;
}
const handlers: Handlers = {};

/** The app registers what a lost session / a network failure does (log out, toast). */
export function setApiHandlers(h: Handlers): void {
  Object.assign(handlers, h);
}

const KNOWN_CODES: ReadonlySet<string> = new Set<ErrorCode>(['unauthorized', 'validation', 'not_found', 'rate_limited', 'forbidden', 'internal']);

function codeFor(status: number, body: unknown): ApiErrorCode {
  const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
  if (typeof code === 'string' && KNOWN_CODES.has(code)) return code as ErrorCode;
  if (status === 401) return 'unauthorized';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'internal';
  return 'http';
}

export interface RequestOptions {
  signal?: AbortSignal;
  /** Don't run the logged-out handler on 401 (bootstrap probes the session itself). */
  quiet401?: boolean;
  /** Don't run the offline handler (a background sync that fails offline says nothing). */
  quietOffline?: boolean;
}

export async function request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: opts.signal,
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (!opts.quietOffline) handlers.offline?.();
    throw new ApiError('offline', 0, 'Network request failed');
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text().catch(() => '');
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const code = codeFor(res.status, data);
    const message = (data as { error?: { message?: unknown } } | null)?.error?.message;
    if (code === 'unauthorized' && !opts.quiet401) handlers.unauthorized?.();
    throw new ApiError(code, res.status, typeof message === 'string' ? message : `HTTP ${res.status}`);
  }
  return data as T;
}

const q = (params: Record<string, string | undefined>): string => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) s.set(k, v);
  const out = s.toString();
  return out ? `?${out}` : '';
};

export interface SummaryQuery {
  from: string;
  to: string;
  prev_from?: string;
  prev_to?: string;
}

export const api = {
  // ---- auth ----
  /** A full-page navigation (not a fetch): the Worker sends the browser on to Google and back. */
  googleSignInUrl: (lang: ResolvedLanguage) => `/api/auth/google/start${q({ lang })}`,
  me: (opts?: RequestOptions) => request<Bootstrap>('GET', '/auth/me', undefined, opts),
  logout: () => request<void>('POST', '/auth/logout', undefined, { quiet401: true }),
  deleteAccount: (body: DeleteAccountInput) => request<void>('DELETE', '/auth/account', body),

  // ---- settings & categories ----
  getSettings: () => request<{ settings: Settings }>('GET', '/settings'),
  putSettings: (body: SettingsInput) => request<{ settings: Settings }>('PUT', '/settings', body),
  getCategories: () => request<{ categories: Category[] }>('GET', '/categories'),
  putCategories: (body: CategoriesInput) => request<{ categories: Category[] }>('PUT', '/categories', body),
  patchCategory: (id: string, patch: CategoryPatch) => request<{ category: Category }>('PATCH', `/categories/${encodeURIComponent(id)}`, patch),

  // ---- entries ----
  listEntries: (from: string, to: string, opts?: RequestOptions) => request<{ entries: Entry[] }>('GET', `/entries${q({ from, to })}`, undefined, opts),
  createEntries: (entries: NewEntry[], opts?: RequestOptions) => request<{ entries: Entry[] }>('POST', '/entries', { entries }, opts),
  patchEntry: (id: string, patch: EntryPatch) => request<{ entry: Entry }>('PATCH', `/entries/${encodeURIComponent(id)}`, patch),
  deleteEntry: (id: string) => request<void>('DELETE', `/entries/${encodeURIComponent(id)}`),
  searchEntries: (params: EntrySearchParams, opts?: RequestOptions) => request<EntrySearchResult>('GET', `/entries/search${q({ ...params })}`, undefined, opts),
  bulkEntries: (body: EntriesBulkInput) => request<EntriesBulkResult>('POST', '/entries/bulk', body),

  // ---- shared costs ----
  shared: () => request<SharedOverview>('GET', '/shared'),
  settleShared: (body: SettleInput) => request<SettleResult>('POST', '/shared/settle', body),
  reopenShared: (body: ReopenInput) => request<{ reopened: number }>('POST', '/shared/reopen', body),

  // ---- groceries ----
  products: (opts?: RequestOptions) => request<{ products: Product[] }>('GET', '/groceries/products', undefined, opts),
  renameProduct: (from: string, to: string) => request<{ renamed: number }>('POST', '/groceries/products/rename', { from, to }),
  setHabit: (product: string, habit: Habit | null) => request<void>('PUT', '/groceries/products/habit', { product, habit }),
  groceryPlan: (month: string, today: string, opts?: RequestOptions) => request<GroceryPlan>('GET', `/groceries/plan${q({ month, today })}`, undefined, opts),
  addToPlan: (month: string, items: NewPlanItem[]) => request<{ added: number }>('POST', '/groceries/plan', { month, items }),
  patchPlanItem: (id: string, patch: PlanItemPatch) => request<void>('PATCH', `/groceries/plan/${encodeURIComponent(id)}`, patch),
  deletePlanItem: (id: string) => request<void>('DELETE', `/groceries/plan/${encodeURIComponent(id)}`),
  convertible: (opts?: RequestOptions) => request<ConvertibleEntries>('GET', '/groceries/convertible', undefined, opts),
  convertEntries: (changes: Array<{ id: string; items: EntryItem[] }>) => request<{ entries: Entry[] }>('POST', '/groceries/convert', { changes }),
  skipConvertible: (ids: string[]) => request<{ skipped: number }>('POST', '/groceries/convertible/skip', { ids }),

  // ---- bills ----
  bills: () => request<{ bills: Bill[] }>('GET', '/bills'),
  syncBills: (today: string) => request<BillsSync>('POST', '/bills/sync', { today }),
  bill: (id: string, opts?: RequestOptions) => request<BillDetail>('GET', `/bills/${encodeURIComponent(id)}`, undefined, opts),
  createBill: (body: NewBill) => request<{ bill: Bill; entry: Entry | null }>('POST', '/bills', body),
  patchBill: (id: string, patch: BillPatch) => request<{ bill: Bill }>('PATCH', `/bills/${encodeURIComponent(id)}`, patch),
  deleteBill: (id: string) => request<void>('DELETE', `/bills/${encodeURIComponent(id)}`),
  payBill: (id: string, body: BillDueInput) => request<{ bill: Bill; entry: Entry }>('POST', `/bills/${encodeURIComponent(id)}/pay`, body),
  skipBill: (id: string, body: BillDueInput) => request<{ bill: Bill }>('POST', `/bills/${encodeURIComponent(id)}/skip`, body),
  billSuggestions: (today: string) => request<{ suggestions: BillSuggestion[] }>('GET', `/bills/suggestions${q({ today })}`),
  dismissSuggestion: (key: string) => request<void>('POST', '/bills/suggestions/dismiss', { key }),

  // ---- reports ----
  summary: (query: SummaryQuery, opts?: RequestOptions) => request<Summary>('GET', `/summary${q({ ...query })}`, undefined, opts),
  summaryMonths: (from: string, to: string, opts?: RequestOptions) => request<MonthsSummary>('GET', `/summary/months${q({ from, to })}`, undefined, opts),
  exportUrl: (from: string, to: string) => `/api/export.csv${q({ from, to })}`,
  /** Exactly what a Transactions filter finds (`q` is always sent, so the Worker reads it as a filter). */
  exportFilteredUrl: (params: EntrySearchParams) => `/api/export.csv${q({ ...params, q: params.q ?? '' })}`,

  // ---- Apple Pay payments ----
  payments: (opts?: RequestOptions) => request<{ payments: Payment[] }>('GET', '/payments', undefined, opts),
  deletePayment: (id: string) => request<void>('DELETE', `/payments/${encodeURIComponent(id)}`),
  paymentLink: () => request<PaymentLink>('GET', '/payments/link'),
  newPaymentLink: () => request<PaymentLink>('POST', '/payments/link'),
  deletePaymentLink: () => request<void>('DELETE', '/payments/link'),

  // ---- push ----
  memories: (opts?: RequestOptions) => request<{ memories: Memory[] }>('GET', '/memories', undefined, opts),
  addMemory: (body: MemoryInput) => request<{ memory: Memory }>('POST', '/memories', body),
  deleteMemory: (id: string) => request<void>('DELETE', `/memories/${encodeURIComponent(id)}`),

  vapidKey: () => request<{ key: string }>('GET', '/push/vapid-public-key'),
  pushSubscriptions: () => request<{ subscriptions: PushSubscriptionRow[] }>('GET', '/push/subscriptions'),
  pushSubscribe: (body: PushSubscriptionInput) => request<{ id: string }>('POST', '/push/subscribe', body),
  pushPatch: (id: string, body: { lang?: ResolvedLanguage; tz?: string }) => request<void>('PATCH', `/push/subscriptions/${encodeURIComponent(id)}`, body),
  pushDelete: (id: string) => request<void>('DELETE', `/push/subscriptions/${encodeURIComponent(id)}`),
  pushTest: (endpoint?: string) => request<{ sent: number }>('POST', '/push/test', endpoint ? { endpoint } : {}),
};
