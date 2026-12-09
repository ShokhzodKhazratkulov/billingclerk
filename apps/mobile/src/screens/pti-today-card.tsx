import { Fragment } from 'react';
import { useRouter } from 'expo-router';
import { ActionRow, FieldAlert } from '@/design';
import type { PtiType } from '@/pti/pti-domain';
import { usePtiToday } from '@/pti/use-pti';
import { useLocalPtiDraftTypes } from '@/pti/use-pti-draft';
import { ptiCheckCountLabel } from '@/pti/pti-zone-contract';
import { ptiTodayRowPlan } from '@/pti/pti-today-row';
import { PtiScheduledTodayRows } from './pti-scheduled-today-rows';
import {
  ptiChecklistRoute,
  ptiHistoryRoute,
  ptiPriorReportRoute,
  ptiSuccessRoute,
} from '@/navigation/routes';

/**
 * The Today-tab PTI row (composition rebuild, spec §9 / M-37): a flat
 * `ActionRow`, not a tinted slab. "Due now" is the ONE amber word, and only
 * when the next inspection is actually due; the tinted `actionSoft` card,
 * the "DUE NOW" overline and the unlabeled streak pill are gone — a bare
 * number pill with no unit was never legible on its own.
 *
 * Server truth only — this never blocks on the local offline draft, so a
 * driver mid-checklist who backs out still sees the correct due state until
 * they actually submit.
 */
export function PtiTodayCard() {
  const router = useRouter();
  const query = usePtiToday();
  // Unconditional, before any early return — the type it answers about is
  // derived from `data` below, and a hook cannot wait for that.
  const localDraftTypes = useLocalPtiDraftTypes();
  const data = query.data?.data;
  if (!data) return null;

  // THE ONE PLACE A DRIVER CAN LEARN THEIR SIGNED INSPECTION NEVER LANDED.
  //
  // An unfiled draft blocks nothing — it is retired, so today's PTI is offered
  // normally underneath this row — but the phone is holding the only copy of a
  // signed DVIR the server never received, and nothing else in the app would
  // ever mention it. Tapping opens the success screen's terminal state, where
  // discarding is the driver's own explicit choice (F1).
  const unfiledNotice = localDraftTypes.unfiled.map((type) => (
    <ActionRow
      detail="Tap to review and clear"
      exceptionWord="Not filed"
      key={`unfiled-${type}`}
      onPress={() => router.push(ptiSuccessRoute(type))}
      title={
        type === 'PreTrip'
          ? 'Pre-trip inspection was never filed'
          : 'Post-trip inspection was never filed'
      }
    />
  ));
  const withNotice = (content: React.ReactNode) =>
    unfiledNotice.length > 0 ? (
      <Fragment>
        {unfiledNotice}
        {content}
      </Fragment>
    ) : (
      content
    );

  const { today } = data;
  if (data.policy) return withNotice(<PtiScheduledTodayRows data={data} pending={localDraftTypes.pending} />);
  // ONE source for "how many checks and how long" (`pti-zone-contract.ts`), so
  // this row and the walk can never quote different totals for the same
  // template — and so the count follows the template generation the server
  // actually handed out (19 on v2, 49 on a v1 org) rather than a constant.
  const checkLabel = ptiCheckCountLabel(data.template);
  const nextType: PtiType | null = !today.preTrip.completed
    ? 'PreTrip'
    : !today.postTrip.completed
      ? 'PostTrip'
      : null;

  if (!nextType) {
    return withNotice(
      <ActionRow
        isLast
        onPress={() => router.push(ptiHistoryRoute())}
        title="Inspections complete"
      />
    );
  }

  const label = nextType === 'PreTrip' ? 'Pre-trip inspection' : 'Post-trip inspection';

  if (data.equipmentOptions.length === 0) {
    // THE ROUTE BACK INTO A LOCAL DRAFT (C-72). The card used to render a
    // non-pressable alert here, and that alert was the whole Today surface for
    // PTI — so a driver holding a signed, refused or half-answered inspection
    // on this phone had no way to reach it at all once the server stopped
    // offering equipment. The draft is the more specific truth; offer it.
    if (nextType && localDraftTypes.resumable.includes(nextType)) {
      return withNotice(
        <ActionRow
          isLast
          onPress={() => router.push(ptiChecklistRoute(nextType))}
          title={
            nextType === 'PreTrip'
              ? 'Resume pre-trip inspection'
              : 'Resume post-trip inspection'
          }
        />
      );
    }
    // One reason left: a PTI needs a linked active truck and nothing else.
    return withNotice(
      <FieldAlert
        detail="Dispatch must assign an active truck before you can start this inspection."
        title="Rig assignment required"
      />
    );
  }

  // 396.13(b): when the rig's last report listed defects the driver reviews it
  // BEFORE the walk. Routing straight to the gate is the courtesy; the walk
  // screen enforces the same condition on arrival, so a resumed draft or a
  // deep link cannot walk around it (C-2 — a route is not a guard).
  const single = data.equipmentOptions.length === 1 ? data.equipmentOptions[0] : null;
  // ONE decision, in `pti-today-row.ts`. The row used to read server truth
  // ("still not done") while its tap read the device ("already signed and
  // queued"), so a driver holding a submitted inspection was invited to start
  // another one and then dropped on the pending "Inspection logged" screen.
  // What this phone is holding now outranks everything else the row could say.
  const plan = ptiTodayRowPlan({
    pendingSubmission: localDraftTypes.pending[nextType] ?? null,
    reviewRequired: single?.reviewRequired === true,
    dueNow: nextType === 'PreTrip',
    checkLabel,
  });

  return withNotice(
    <ActionRow
      detail={plan.detail}
      exceptionWord={plan.exceptionWord}
      isLast
      onPress={() =>
        router.push(
          plan.destination === 'success'
            ? ptiSuccessRoute(nextType)
            : plan.destination === 'gate'
              ? ptiPriorReportRoute(nextType)
              : ptiChecklistRoute(nextType)
        )
      }
      title={label}
    />
  );
}
