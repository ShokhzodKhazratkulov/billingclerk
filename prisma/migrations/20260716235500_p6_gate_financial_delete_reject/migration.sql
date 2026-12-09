-- P6 gate the legacy-Financials delete-reject trigger on the canonical marker.
--
-- p6_reject_unmirrored_financial_delete_before (created in
-- 20260716180000_p6_compatibility_triggers) is a BEFORE DELETE on "Financials"
-- that raises unless the mirrored OrderFinancials/LoadCompensation rows are
-- already gone. Unlike every other bridge trigger it was NOT gated on
-- current_setting('app.p6_canonical_write'), so the governed draft cleanup
-- (deleteDraftLegacyLoadTx) only worked because it happened to delete the
-- mirrors BEFORE the Load→Financials cascade — a load-bearing ordering.
--
-- Recreate the trigger WITH the same WHEN gate the other bridge triggers use
-- (20260716230000). When the canonical writer has set the transaction-local
-- marker to 'on', the reject is skipped entirely — the governed writer owns the
-- mirror teardown and cascade ordering no longer matters. For any ungoverned
-- delete (old instance, ad-hoc SQL) the reject fires exactly as before, so
-- unmirrored money can never be silently orphaned.
--
-- current_setting(..., true) uses missing_ok=true so an unset GUC returns NULL
-- (COALESCE'd to '') rather than erroring — matching 20260716230000.

BEGIN;

DROP TRIGGER p6_reject_unmirrored_financial_delete_before ON public."Financials";
CREATE TRIGGER p6_reject_unmirrored_financial_delete_before
BEFORE DELETE ON public."Financials"
FOR EACH ROW
WHEN (COALESCE(current_setting('app.p6_canonical_write', true), '') <> 'on')
EXECUTE FUNCTION public.p6_reject_unmirrored_financial_delete();

COMMIT;
