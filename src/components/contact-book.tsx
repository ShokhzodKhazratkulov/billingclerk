"use client";

/**
 * Contact Book (P-CONTACTS) — a Ship.Cars-style two-pane broker directory, the
 * redesigned /customers. LEFT: search + Type filter + the company list. RIGHT: the
 * selected contact's editable record (company / contact / USDOT / accounting email +
 * extra emails / phone + extra phones / address + zip / internal notes), with Save.
 * Top-right: Add contact.
 *
 * This is the PURE contact book — no AR/billing here (that lives on the Billing
 * Customers/AR view, which has its own filters). Reads the plain Customer list from
 * GET /api/customers; saves via POST (create) / PATCH (update). `email`/`phone` are
 * the PRIMARY (accounting) values the AR cron reads; `emails`/`phones` are the extras.
 */
import * as React from "react";
import { toast } from "@/components/kit/toast";
import { ExternalInspectionSettings } from "@/components/external-inspection-settings";
import { cn } from "@/lib/utils";
import { parseMarginPercent } from "@/lib/margin";
import { useUrlState, stringCodec, nullableStringCodec, enumCodec } from "@/lib/hooks/use-url-state";
import { useConfirm } from "@/components/kit/confirm";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { Checkbox } from "@/components/kit/checkbox";
import { PageHeader } from "@/components/kit/page-header";
import { Textarea } from "@/components/kit/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import {
  MagnifyingGlass as Search, Plus, Trash, User, Buildings, Envelope, Phone,
  MapPin, IdentificationCard, NoteBlank, CaretLeft,
} from "@/components/kit/icons";
import {
  useCustomers,
  useCreateCustomer,
  useUpdateCustomer,
  useDeleteCustomer,
  type Customer,
} from "@/lib/hooks/use-customers";
import {
  INVOICE_DOC_CODES,
  INVOICE_DOC_LABELS,
  invoiceRequiredDocsWrite,
  type InvoiceDocCode,
} from "@/lib/invoice-gate";
import {
  creditLimitCentsFromInput,
  creditLimitInputFromCents,
} from "@/lib/credit-limit-input";

const NEW_ID = "__new__";
type CustomerDraft = Customer & { creditLimitInput: string };
const customerDraft = (customer: Customer): CustomerDraft => ({
  ...customer,
  creditLimitInput: creditLimitInputFromCents(customer.creditLimitCents),
});
const blankCustomer = (): CustomerDraft => ({
  id: NEW_ID, name: "", contactName: null, email: null, phone: null, emails: [], phones: [],
  address: null, zip: null, usDot: null, mcNumber: null, paymentTerms: null, quickPayFeePercent: null,
  creditLimitCents: null, creditLimitInput: "",
  requiredInvoiceDocs: [],
  status: "Active", notes: null,
  blocklistNote: null,
});

export function ContactBook() {
  const confirm = useConfirm();
  // Server list now lives in the shared ['customers'] TanStack cache (the same
  // cache the ingestion blocklist banner + New-Load autocomplete read), so an
  // edit here (e.g. Block) or a broker created elsewhere is visible everywhere
  // without waiting on a manual reload. emails/phones are normalized to []
  // inside the hook's `select`.
  const { data: list = [], isLoading: loading } = useCustomers();
  const createCustomer = useCreateCustomer();
  const updateCustomer = useUpdateCustomer();
  const deleteCustomer = useDeleteCustomer();
  const [query, setQuery] = React.useState("");
  const [typeFilter, setTypeFilter] = React.useState<"all" | "active" | "blocked">("all");
  const [selectedId, setSelectedId] = React.useState<string | null>(null);

  // Deep-linkable list state: ?q= search + ?filter= mirror into the URL (shareable,
  // refresh-proof). "all" is the default so it stays out of the URL (clean URLs).
  useUrlState("q", query, setQuery, stringCodec);
  useUrlState("filter", typeFilter === "all" ? null : typeFilter, setTypeFilter, enumCodec(["all", "active", "blocked"]));
  useUrlState("contact", selectedId, setSelectedId, nullableStringCodec, {
    mode: "push",
    defaultValue: null,
  });
  const [draft, setDraft] = React.useState<CustomerDraft | null>(null);
  // A blank new-contact form has not loaded the org default. Until this list is
  // touched, omit it from POST so the server applies invoice.defaultRequiredDocs.
  // Toggling a box on and back off leaves this true, preserving an intentional
  // explicit-empty opt-out.
  const [requiredDocsTouched, setRequiredDocsTouched] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const saving = createCustomer.isPending || updateCustomer.isPending;

  // Selection retention: the old imperative load() kept selectedId if still
  // present, else picked the first row. With useQuery the list can change out
  // from under us on any refetch/invalidation (ours or another screen's), so
  // that same "keep-or-fall-back-to-first" logic now runs as an effect keyed
  // on `list` — preserving the exact behavior without losing selection to a
  // background refetch.
  React.useEffect(() => {
    // Do not erase a deep-linked ?contact= while the query's first page is
    // still loading. Once the tenant list arrives, preserve it if it belongs to
    // this org or fall back to the first real contact.
    if (loading) return;
    setSelectedId((cur) => {
      if (cur === NEW_ID) return cur;
      if (cur && list.some((c) => c.id === cur)) return cur;
      return list[0]?.id ?? null;
    });
  }, [list, loading]);

  // Sync the draft to the selected row (unless we're editing a brand-new contact).
  React.useEffect(() => {
    if (selectedId === NEW_ID) return;
    const c = list.find((x) => x.id === selectedId) ?? null;
    setDraft(c ? customerDraft(c) : null);
    setRequiredDocsTouched(false);
  }, [selectedId, list]);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return list.filter((c) => {
      if (typeFilter === "active" && c.status !== "Active") return false;
      if (typeFilter === "blocked" && c.status !== "Blocked") return false;
      if (!q) return true;
      return c.name.toLowerCase().includes(q) ||
        (c.contactName ?? "").toLowerCase().includes(q) ||
        (c.email ?? "").toLowerCase().includes(q);
    });
  }, [list, query, typeFilter]);

  const dirty = React.useMemo(() => {
    if (!draft) return false;
    if (draft.id === NEW_ID) return draft.name.trim().length > 0;
    const orig = list.find((c) => c.id === draft.id);
    return orig ? JSON.stringify(customerDraft(orig)) !== JSON.stringify(draft) : false;
  }, [draft, list]);

  // Guard navigation when the form has unsaved edits — clicking another contact (or
  // Add New) would otherwise overwrite the draft and silently lose just-typed values
  // (the primary email/phone are AR-critical). Confirm before discarding. Shared by
  // both call sites so the copy lives once.
  const confirmDiscard = React.useCallback(async () => {
    if (!dirty) return true;
    return confirm({ title: "Discard unsaved changes?", body: "Discard unsaved changes to this contact?", confirmLabel: "Discard" });
  }, [dirty, confirm]);

  // S2 block-save UX: the in-component confirmDiscard (above) guards SWITCHING
  // contacts / Add New, but a user who blocks a broker (a draft mutation) and then
  // LEAVES the page — browser back, tab close, refresh, or a nav-bar Link — had no
  // guard, so the unsaved block was silently lost (the reported bug). A beforeunload
  // handler, live only while `dirty`, gives the native "unsaved changes" prompt on
  // those exits. (App-Router client-side Link navigations are still covered by
  // confirmDiscard for row switches; a full in-app route-change interceptor is not
  // exposed from here — beforeunload covers the tab-close/refresh/back cases.)
  React.useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Legacy browsers require a returnValue to trigger the native prompt.
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const guardedSelect = async (id: string | null) => {
    if (!(await confirmDiscard())) return;
    setSelectedId(id);
  };
  const startNew = async () => {
    if (!(await confirmDiscard())) return;
    setRequiredDocsTouched(false);
    setSelectedId(NEW_ID); setDraft(blankCustomer());
  };

  const save = async () => {
    if (!draft || !draft.name.trim()) { toast.error("Company name is required."); return; }
    if (saving) return; // mutation isPending already guards double-submit
    try {
      const isNew = draft.id === NEW_ID;
      const body = {
        name: draft.name.trim(), contactName: draft.contactName, email: draft.email || "",
        phone: draft.phone, emails: draft.emails, phones: draft.phones, address: draft.address,
        zip: draft.zip, usDot: draft.usDot, mcNumber: draft.mcNumber, paymentTerms: draft.paymentTerms,
        quickPayFeePercent: draft.quickPayFeePercent,
        creditLimitCents: creditLimitCentsFromInput(draft.creditLimitInput),
        ...invoiceRequiredDocsWrite(draft.requiredInvoiceDocs, {
          isNew,
          touched: requiredDocsTouched,
        }),
        status: draft.status, notes: draft.notes,
      };
      const saved = isNew
        ? await createCustomer.mutateAsync(body)
        : await updateCustomer.mutateAsync({
            ...body,
            id: draft.id,
            requiredInvoiceDocs: draft.requiredInvoiceDocs,
          });
      toast.success(isNew ? "Contact added." : "Saved.");
      setSelectedId(saved.id);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  // Delete the selected (persisted) contact. Loads keep the broker's name for
  // history but lose the link (Load.customerId is onDelete:SetNull). In-flight
  // guard (`deleting`) + Button isLoading so a double-click can't double-fire.
  const remove = async () => {
    if (!draft || draft.id === NEW_ID || deleting) return;
    const ok = await confirm({
      title: `Delete ${draft.name.trim() || "this contact"}?`,
      body: "Loads keep the broker's name for history but lose the link to this contact. This cannot be undone.",
      confirmLabel: "Delete contact",
      destructive: true,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await deleteCustomer.mutateAsync(draft.id);
      toast.success("Contact deleted.");
      setSelectedId(null);
      setDraft(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  const patch = (p: Partial<CustomerDraft>) => setDraft((d) => (d ? { ...d, ...p } : d));
  const toggleRequiredDoc = (code: InvoiceDocCode, checked: boolean) => {
    setRequiredDocsTouched(true);
    setDraft((current) => {
      if (!current) return current;
      const next = checked
        ? [...new Set([...current.requiredInvoiceDocs, code])]
        : current.requiredInvoiceDocs.filter((value) => value !== code);
      return { ...current, requiredInvoiceDocs: INVOICE_DOC_CODES.filter((value) => next.includes(value)) };
    });
  };
  const setArr = (key: "emails" | "phones", i: number, v: string) =>
    setDraft((d) => { if (!d) return d; const a = [...d[key]]; a[i] = v; return { ...d, [key]: a }; });
  const addArr = (key: "emails" | "phones") => setDraft((d) => (d ? { ...d, [key]: [...d[key], ""] } : d));
  const delArr = (key: "emails" | "phones", i: number) =>
    setDraft((d) => (d ? { ...d, [key]: d[key].filter((_, j) => j !== i) } : d));

  return (
    <div className="flex flex-col h-[calc(100vh-8rem)]">
      {/* Header */}
      <PageHeader
        title="Contact Book"
        actions={
          <Button
            onClick={startNew}
            size="lg"
            className="font-semibold hover:brightness-110"
          >
            <Plus className="w-4 h-4" weight="bold" /> Add contact
          </Button>
        }
      />

      {/* Below lg this is a master/detail: the list OR the record fills the
          screen (a side-by-side 340px+detail split doesn't fit a phone). On lg+
          it's the classic two-pane. `draft` (the selected/new record) drives which
          pane shows on mobile; a Back button in the detail header returns to the list. */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)] gap-4 min-h-0">
        {/* LEFT — search + type + list */}
        <div className={cn("flex flex-col border rounded-lg bg-card min-h-0", draft && "hidden lg:flex")}>
          <div className="p-3 border-b space-y-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search for contact…"
                aria-label="Search for contact"
                className="pl-10"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">Type</span>
              <Select value={typeFilter} onValueChange={(value) => setTypeFilter(value as typeof typeFilter)}>
                <SelectTrigger size="sm" aria-label="Contact type filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="blocked">Blocked</SelectItem>
                </SelectContent>
              </Select>
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">{filtered.length}</span>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto">
            {loading ? (
              <div className="p-8 text-center text-xs text-muted-foreground">Loading contacts…</div>
            ) : filtered.length === 0 ? (
              <div className="p-8 text-center text-xs text-muted-foreground">No contacts match.</div>
            ) : (
              filtered.map((c) => (
                <button
                  key={c.id}
                  onClick={() => guardedSelect(c.id)}
                  className={cn(
                    "w-full text-left px-4 py-3 border-b last:border-0 transition-colors",
                    selectedId === c.id ? "bg-muted" : "hover:bg-muted/50"
                  )}
                >
                  <p className="text-sm font-medium text-foreground truncate">{c.name}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {c.status === "Blocked" ? "Blocked" : "Business account"}
                    {c.email ? ` · ${c.email}` : ""}
                  </p>
                </button>
              ))
            )}
          </div>
        </div>

        {/* RIGHT — detail form. Hidden on mobile when nothing is selected (the
            list owns the screen then); the empty-state placeholder is desktop-only. */}
        <div className={cn("border rounded-lg bg-card overflow-y-auto", !draft && "hidden lg:block")}>
          {!draft ? (
            <div className="h-full flex items-center justify-center text-sm text-muted-foreground">
              Select a contact, or add a new one.
            </div>
          ) : (
            <div className="p-4 sm:p-5 max-w-4xl">
              {/* Back to list — mobile only (the list is hidden behind the detail
                  on <lg). Clearing selection returns to the master pane. */}
              <Button
                type="button"
                variant="ghost"
                onClick={() => guardedSelect(null)}
                className="mb-4 h-auto gap-1.5 p-0 text-sm text-muted-foreground hover:text-foreground lg:hidden"
              >
                <CaretLeft className="w-4 h-4" weight="bold" /> Back to contacts
              </Button>
              <div className="flex items-center justify-between mb-5">
                <p className="text-sm font-medium text-muted-foreground">
                  {draft.id === NEW_ID ? "New contact" : "Business account"}
                </p>
                {draft.id !== NEW_ID && (
                  <Button
                    variant={draft.status === "Blocked" ? "secondary" : "destructive"}
                    size="sm"
                    onClick={() => patch({ status: draft.status === "Blocked" ? "Active" : "Blocked" })}
                    className="font-medium"
                  >
                    {draft.status === "Blocked" ? "Blocked — unblock" : "Block broker"}
                  </Button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Company name" icon={<Buildings />} value={draft.name} onChange={(v) => patch({ name: v })} full />
                <Field label="Contact name" icon={<User />} value={draft.contactName ?? ""} onChange={(v) => patch({ contactName: v || null })} />
                <Field label="USDOT" icon={<IdentificationCard />} value={draft.usDot ?? ""} onChange={(v) => patch({ usDot: v || null })} />
                <Field label="MC number" value={draft.mcNumber ?? ""} onChange={(v) => patch({ mcNumber: v || null })} />
                <Field label="Payment terms" value={draft.paymentTerms ?? ""} onChange={(v) => patch({ paymentTerms: v || null })} placeholder="Not set · e.g. Net 30" />
                <Field
                  label="QuickPay fee %"
                  value={draft.quickPayFeePercent != null ? String(draft.quickPayFeePercent) : ""}
                  onChange={(v) => patch({ quickPayFeePercent: parseMarginPercent(v) })}
                  placeholder="e.g. 6 for a 94% QuickPay"
                  hint="Factoring cut this broker keeps. Lets QBO count a short-paid invoice as collected within the fee."
                />
                <Field
                  label="Credit limit"
                  value={draft.creditLimitInput}
                  onChange={(v) => patch({ creditLimitInput: v })}
                  placeholder="25000.00"
                  hint="Plain dollars. Blank means no limit. A zero limit warns on new credit in Warn mode and prevents it in Block mode (Settings → Billing)."
                />
              </div>

              <Section title="Invoice requirements">
                <div className="col-span-2 space-y-2 rounded-md border bg-muted/20 p-3">
                  <p className="text-xs text-muted-foreground">
                    {draft.id === NEW_ID && !requiredDocsTouched
                      ? "New contacts inherit the organization default until you change this list."
                      : "Invoice generation stays locked until every selected document is present on the load."}
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {INVOICE_DOC_CODES.map((code) => (
                      <Checkbox
                        key={code}
                        checked={draft.requiredInvoiceDocs.includes(code)}
                        onCheckedChange={(value) => toggleRequiredDoc(code, value === true)}
                      >
                        {INVOICE_DOC_LABELS[code]}
                      </Checkbox>
                    ))}
                  </div>
                </div>
              </Section>

              {draft.id !== NEW_ID ? <ExternalInspectionSettings key={draft.id} customerId={draft.id} /> : null}

              {/* Emails — primary (accounting) + extras */}
              <Section title="Email">
                <Field label="Accounting email" icon={<Envelope />} value={draft.email ?? ""} onChange={(v) => patch({ email: v || null })} type="email" full hint="Used for invoices + AR reminders." />
                {draft.emails.map((e, i) => (
                  <Row key={"em" + i} onRemove={() => delArr("emails", i)}>
                    <Field label={`Email ${i + 2}`} icon={<Envelope />} value={e} onChange={(v) => setArr("emails", i, v)} type="email" full />
                  </Row>
                ))}
                <AddLink onClick={() => addArr("emails")}>Add new email</AddLink>
              </Section>

              {/* Phones — primary + extras */}
              <Section title="Phone">
                <Field label="Contact phone" icon={<Phone />} value={draft.phone ?? ""} onChange={(v) => patch({ phone: v || null })} full />
                {draft.phones.map((p, i) => (
                  <Row key={"ph" + i} onRemove={() => delArr("phones", i)}>
                    <Field label={`Phone ${i + 2}`} icon={<Phone />} value={p} onChange={(v) => setArr("phones", i, v)} full />
                  </Row>
                ))}
                <AddLink onClick={() => addArr("phones")}>Add new phone</AddLink>
              </Section>

              <Section title="Address">
                <Field label="Address" icon={<MapPin />} value={draft.address ?? ""} onChange={(v) => patch({ address: v || null })} full />
                <Field label="Zip" value={draft.zip ?? ""} onChange={(v) => patch({ zip: v || null })} />
              </Section>

              <Section title="Notes">
                <label htmlFor="contact-internal-notes" className="col-span-2 flex flex-col gap-1.5">
                  <span className="text-2xs font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1.5"><NoteBlank className="w-3.5 h-3.5" /> Internal notes</span>
                  <Textarea
                    id="contact-internal-notes"
                    value={draft.notes ?? ""}
                    onChange={(e) => patch({ notes: e.target.value || null })}
                    rows={3}
                    className="resize-y"
                  />
                  <span className="text-2xs text-muted-foreground">Internal only — never shown on order documents.</span>
                </label>
              </Section>

              <div className="sticky bottom-0 mt-5 flex flex-wrap items-center gap-3 border-t bg-card py-3">
                <Button
                  onClick={save}
                  disabled={!dirty || saving}
                  size="lg"
                  className="w-full sm:w-auto px-5 bg-foreground text-background font-semibold hover:bg-foreground hover:brightness-110"
                >
                  {saving ? "Saving…" : draft.id === NEW_ID ? "Add contact" : "Save changes"}
                </Button>
                <Button variant="outline" disabled={saving || deleting || (!dirty && draft.id !== NEW_ID)} onClick={() => {
                  const original = list.find((contact) => contact.id === draft.id);
                  setRequiredDocsTouched(false);
                  setDraft(original ? customerDraft(original) : null);
                  if (!original) setSelectedId(null);
                }}>Cancel</Button>
                {dirty && <span className="text-xs text-muted-foreground">Unsaved changes</span>}
                {draft.id !== NEW_ID && (
                  <Button
                    variant="destructive"
                    size="lg"
                    onClick={remove}
                    isLoading={deleting}
                    disabled={deleting}
                    className="w-full sm:w-auto sm:ml-auto font-medium"
                  >
                    <Trash className="w-4 h-4" weight="bold" /> {deleting ? "Deleting…" : "Delete contact"}
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Field({ label, value, onChange, icon, type = "text", placeholder, full, hint }: {
  label: string; value: string; onChange: (v: string) => void; icon?: React.ReactNode;
  type?: string; placeholder?: string; full?: boolean; hint?: string;
}) {
  return (
    <label className={cn("flex flex-col gap-1.5", full && "col-span-2")}>
      <span className="text-2xs font-medium text-muted-foreground uppercase tracking-wide">{label}</span>
      <div className="relative">
        {icon && <span className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground [&>svg]:w-4 [&>svg]:h-4">{icon}</span>}
        <Input
          type={type}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className={cn("h-10", icon && "pl-9")}
        />
      </div>
      {hint && <span className="text-2xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-6">
      <h3 className="text-xs font-semibold text-foreground uppercase tracking-wide mb-3">{title}</h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">{children}</div>
    </div>
  );
}

/** A removable extra-field row (email/phone), trash button to the right. */
function Row({ children, onRemove }: { children: React.ReactNode; onRemove: () => void }) {
  return (
    <div className="col-span-2 flex items-end gap-2">
      <div className="flex-1">{children}</div>
      <Button
        variant="destructive"
        size="icon"
        onClick={onRemove}
        aria-label="Remove"
        className="mb-1 size-9 shrink-0"
      >
        <Trash className="w-4 h-4" weight="light" />
      </Button>
    </div>
  );
}

function AddLink({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <Button variant="link" onClick={onClick} className="col-span-2 h-auto p-0 justify-start gap-1.5 font-medium w-fit">
      <Plus className="w-3.5 h-3.5" weight="bold" /> {children}
    </Button>
  );
}
