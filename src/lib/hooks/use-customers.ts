"use client";

/**
 * TanStack Query data layer for the Contact Book (P-CONTACTS).
 *
 * Why this exists: contact-book.tsx used to keep its own local
 * React.useState(list) + a raw fetch load()/save()/remove() against
 * /api/customers, completely bypassing the shared ['customers'] cache
 * (customersKey, from ./use-loads) that useCustomers() there feeds the
 * ingestion blocklist banner and the +New-Load customer-name autocomplete.
 * That meant:
 *   - a broker edited here (e.g. marked Blocked) was invisible to those other
 *     screens until their 30s staleTime elapsed.
 *   - a broker created elsewhere (useCreateLoad invalidates customersKey) never
 *     showed up here without a manual page reload.
 * Routing the Contact Book's reads/writes through this file's hooks — which
 * share the SAME customersKey — fixes both directions.
 *
 * use-loads.ts already exports a `useCustomers` with a THINNER Customer type
 * (only the fields the +New-Load autocomplete/blocklist banner read). This
 * file's `useCustomers` is the AUTHORITATIVE one for the Contact Book: it types
 * the FULL row (emails/phones/zip/usDot/notes/blocklistNote/...). Both hooks
 * read/invalidate the exact same ['customers'] query key, so they share one
 * cache entry — they just differ in how much of it each caller's TS type sees.
 * Do NOT delete use-loads' useCustomers; other call sites depend on it.
 *
 * Money note (AGENTS.md): ACC-10 creditLimitCents is already integer cents on
 * this wire. Hooks pass it unchanged; conversion belongs at the form edge.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { customersKey } from "./use-loads";
import type { InvoiceDocCode } from "@/lib/invoice-gate";
import { customerCreditKeyRoot } from "@/lib/hooks/credit-limit-keys";

// Re-exported so callers only need to import from one place if convenient;
// the canonical definition still lives in use-loads.ts.
export { customersKey };

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/**
 * The FULL Customer/broker row as the Contact Book reads/writes it — richer
 * than use-loads.ts's Customer (which only types the autocomplete/blocklist
 * fields). Mirrors the Prisma Customer model + the /api/customers route's
 * return shape exactly (see prisma/schema.prisma model Customer).
 */
export interface Customer {
  id: string;
  name: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  /** Extra emails beyond the primary `email`. May be absent on older API
   *  responses — normalized to [] by the query's `select`. */
  emails: string[];
  phones: string[];
  address: string | null;
  zip: string | null;
  usDot: string | null;
  mcNumber: string | null;
  paymentTerms: string | null;
  /** P0-2: factoring/QuickPay fee percentage (0–100), NOT money. Drives the QBO
   *  paid read-back short-pay tolerance. null = no factoring. */
  quickPayFeePercent: number | null;
  /** ACC-10 integer cents. null = no limit; 0 = no new credit exposure. */
  creditLimitCents: number | null;
  requiredInvoiceDocs: InvoiceDocCode[];
  status: string;
  blocklistNote: string | null;
  notes: string | null;
}

/** Raw GET /api/customers row shape before normalization — emails/phones may
 *  be omitted on legacy rows, so the query's `select` fills them to []. */
type RawCustomer = Omit<Customer, "emails" | "phones" | "requiredInvoiceDocs"> & {
  emails?: string[] | null;
  phones?: string[] | null;
  requiredInvoiceDocs?: InvoiceDocCode[] | null;
};

/** POST /api/customers body (create — no `id`). Mirrors exactly what
 *  contact-book's save() currently sends. */
export interface CreateCustomerInput {
  name: string;
  contactName: string | null;
  email: string;
  phone: string | null;
  emails: string[];
  phones: string[];
  address: string | null;
  zip: string | null;
  usDot: string | null;
  mcNumber: string | null;
  paymentTerms: string | null;
  /** P0-2: factoring/QuickPay fee percentage (0–100) or null. Coerced server-side. */
  quickPayFeePercent: number | null;
  creditLimitCents: number | null;
  /** Omitted by an untouched new-contact form so the server applies the org
   * default; [] is an explicit opt-out after the user changes the list. */
  requiredInvoiceDocs?: InvoiceDocCode[];
  status: string;
  notes: string | null;
}

/** PATCH /api/customers body (update — carries `id`). */
export interface UpdateCustomerInput extends CreateCustomerInput {
  id: string;
  requiredInvoiceDocs: InvoiceDocCode[];
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

/**
 * useCustomers — GET /api/customers -> Customer[] (full Contact Book shape).
 *
 * NO initialData: an `initialData: []` would read as fresh for the global 30s
 * staleTime and skip the mount fetch entirely (same reasoning documented on
 * useDrivers/useCustomers in use-loads.ts). Callers default `data` to [] in
 * the destructure so `.map`/`.find` never see undefined.
 *
 * The emails/phones array-normalization that contact-book's old load() did
 * inline now lives in `select`, so every consumer of this hook gets arrays,
 * never undefined, without re-deriving it at each call site.
 */
export function useCustomers(options?: { enabled?: boolean }) {
  return useQuery<RawCustomer[], Error, Customer[]>({
    queryKey: customersKey,
    queryFn: () => requestJson<RawCustomer[]>("/api/customers"),
    select: (data) =>
      data.map((c) => ({
        ...c,
        emails: c.emails ?? [],
        phones: c.phones ?? [],
        requiredInvoiceDocs: c.requiredInvoiceDocs ?? [],
      })),
    enabled: options?.enabled ?? true,
  });
}

// ---------------------------------------------------------------------------
// Mutations — each invalidates ['customers'] on success (MutationExtras
// pattern from use-loads.ts: caller's onSuccess runs AFTER our invalidate).
// ---------------------------------------------------------------------------

type MutationExtras<TVars, TData> = Omit<
  UseMutationOptions<TData, Error, TVars>,
  "mutationFn"
>;

/** useCreateCustomer — POST /api/customers (no `id`). */
export function useCreateCustomer(
  options?: MutationExtras<CreateCustomerInput, Customer>
) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<Customer, Error, CreateCustomerInput>({
    mutationFn: (data) =>
      requestJson<Customer>("/api/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: customersKey });
      qc.invalidateQueries({ queryKey: customerCreditKeyRoot });
      onSuccess?.(...args);
    },
    ...rest,
  });
}

/** useUpdateCustomer — PATCH /api/customers { id, ...fields }. */
export function useUpdateCustomer(
  options?: MutationExtras<UpdateCustomerInput, Customer>
) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<Customer, Error, UpdateCustomerInput>({
    mutationFn: (data) =>
      requestJson<Customer>("/api/customers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: customersKey });
      qc.invalidateQueries({ queryKey: customerCreditKeyRoot });
      onSuccess?.(...args);
    },
    ...rest,
  });
}

/** useDeleteCustomer — DELETE /api/customers with a JSON body { id } (NOT a
 *  query-string id, unlike useDeleteLoad — mirrors the route exactly). */
export function useDeleteCustomer(
  options?: MutationExtras<string, { success: boolean }>
) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<{ success: boolean }, Error, string>({
    mutationFn: (id) =>
      requestJson<{ success: boolean }>("/api/customers", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      }),
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: customersKey });
      qc.invalidateQueries({ queryKey: customerCreditKeyRoot });
      onSuccess?.(...args);
    },
    ...rest,
  });
}
