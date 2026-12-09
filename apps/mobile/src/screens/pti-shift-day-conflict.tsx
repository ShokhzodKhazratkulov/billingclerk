import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { FieldAction, FieldAlert, mobileSpacing } from '@/design';
import { formatDateUTC } from '@/domain/format';
import type { PtiShiftDayConflict as PtiShiftDayConflictModel } from '@/pti/use-pti-draft';
import { ptiShiftDayConflictCopy } from './pti-shift-day-conflict-contract';

/**
 * The driver's choice over an unsigned inspection from a previous shift day
 * that still holds their work. Rendered by the PTI entry screens and the
 * review screen INSTEAD of their content until the driver decides — see
 * `pti-shift-day-conflict-contract.ts` for the copy and why the choice exists.
 *
 * "Start over" is a two-step: the first tap names what would be deleted and
 * asks again (review R4) — it is the one path in the app that destroys
 * inspection evidence, and it sits one thumb-width under the primary.
 */
export function PtiShiftDayConflict({
  conflict,
  onContinue,
  onStartOver,
}: {
  conflict: PtiShiftDayConflictModel;
  onContinue: () => Promise<void>;
  onStartOver: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = ptiShiftDayConflictCopy(conflict, (shiftDate) =>
    formatDateUTC(shiftDate, 'an earlier day')
  );
  const run = (action: () => Promise<void>) => () => {
    setError(null);
    setBusy(true);
    void action()
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : copy.failureDetail);
      })
      .finally(() => setBusy(false));
  };

  if (confirming) {
    return (
      <View style={styles.panel}>
        <FieldAlert detail={copy.confirmDetail} title={copy.confirmTitle} tone="danger" />
        {error ? <FieldAlert detail={error} title={copy.failureTitle} tone="danger" /> : null}
        <FieldAction
          disabled={busy}
          haptic="caution"
          label={copy.confirmLabel}
          onPress={run(onStartOver)}
          tone="destructive"
        />
        <FieldAction
          disabled={busy}
          label={copy.keepLabel}
          onPress={() => setConfirming(false)}
          tone="secondary"
        />
      </View>
    );
  }

  return (
    <View style={styles.panel}>
      <FieldAlert detail={copy.detail} title={copy.title} tone="warning" />
      {error ? <FieldAlert detail={error} title={copy.failureTitle} tone="danger" /> : null}
      <FieldAction
        disabled={busy}
        haptic="selection"
        label={copy.continueLabel}
        onPress={run(onContinue)}
      />
      <FieldAction
        disabled={busy}
        label={copy.startOverLabel}
        onPress={() => {
          setError(null);
          setConfirming(true);
        }}
        tone="secondary"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: mobileSpacing[4],
  },
});
