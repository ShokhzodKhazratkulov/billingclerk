import {
  ActivityIndicator,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import { containerFor, FieldPressable, mobileRadius, mobileTypography, useMobilePalette } from '@/design';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import { syncFailureNotice } from '@/offline/sync-isolation';
import { resolveGateBanner, shouldShowWorkspaceLoading } from './app-gate-contract';
import { isWorkspaceStateUnconfirmed } from '@/lib/workspace-state';
import { SignInScreen } from './sign-in-screen';

export function AppGate({ children }: { children: React.ReactNode }) {
  const gate = useMobilePalette();
  const { error, isReady, needsAuth, refresh, usingOfflineData } = useApp();
  const { syncFailures } = useOfflineSync();
  // A store the sync pass could not read at all. Drawn ABOVE the offline
  // banner and never instead of it: "offline" means the work is safe and
  // waiting, this means one queue is wedged, and a driver told only the
  // reassuring one would never learn the difference.
  const wedged = syncFailureNotice(syncFailures);

  if (shouldShowWorkspaceLoading(isReady, error)) {
    return (
      <View style={[styles.loading, { backgroundColor: gate.canvas }]}>
        <View style={[styles.loadingMark, { backgroundColor: gate.actionSoft }]}>
          <ActivityIndicator color={gate.action} size="large" />
        </View>
        <Text
          maxFontSizeMultiplier={1.8}
          style={[styles.loadingText, { color: gate.muted }]}>
          Loading
        </Text>
      </View>
    );
  }

  if (needsAuth) return <SignInScreen />;

  if (error) {
    const errorSignal = containerFor(gate, 'warning');
    return (
      <View style={[styles.loading, styles.error, { backgroundColor: gate.canvas }]}>
        <View style={[styles.errorMark, { backgroundColor: errorSignal.fill }]}>
          <SymbolView name="wifi.exclamationmark" tintColor={errorSignal.glyph} size={28} />
        </View>
        <Text
          maxFontSizeMultiplier={1.7}
          style={[styles.title, { color: gate.ink }]}>
          {isWorkspaceStateUnconfirmed(error) ? 'Confirm your workspace' : 'Couldn’t load your workspace'}
        </Text>
        <Text
          maxFontSizeMultiplier={2}
          style={[styles.message, { color: gate.muted }]}>
          {isWorkspaceStateUnconfirmed(error) ? error.message : 'Check your connection, then try again.'}
        </Text>
        <FieldPressable
          accessibilityRole="button"
          onPress={() => void refresh()}
          pressedColor={gate.actionPressed}
          restColor={gate.action}
          style={styles.retry}>
          <Text style={[styles.retryText, { color: gate.onAction }]}>Try again</Text>
          <SymbolView name="arrow.clockwise" tintColor={gate.onAction} size={15} />
        </FieldPressable>
      </View>
    );
  }

  // At most one banner at a time — see app-gate-contract.ts for precedence.
  const banner = resolveGateBanner({ wedged, usingOfflineData });
  const bannerSignal = containerFor(gate, 'warning');

  return (
    <View style={[styles.workspace, { backgroundColor: gate.canvas }]}>
      {banner ? (
        banner.pressable ? (
          <FieldPressable
            accessibilityHint="Attempts to reconnect and refresh your workspace"
            accessibilityRole="button"
            onPress={() => void refresh()}
            restColor={bannerSignal.fill}
            style={[styles.offlineBanner, { borderBottomColor: gate.line }]}>
            <SymbolView name={banner.icon} tintColor={bannerSignal.glyph} size={15} />
            <Text
              maxFontSizeMultiplier={1.7}
              numberOfLines={2}
              style={[styles.offlineText, { color: bannerSignal.ink }]}>
              {banner.message}
            </Text>
            <SymbolView name="arrow.clockwise" tintColor={bannerSignal.ink} size={14} />
          </FieldPressable>
        ) : (
          <View
            accessibilityRole="alert"
            style={[
              styles.offlineBanner,
              { backgroundColor: bannerSignal.fill, borderBottomColor: gate.line },
            ]}>
            <SymbolView name={banner.icon} tintColor={bannerSignal.glyph} size={15} />
            <Text
              maxFontSizeMultiplier={1.7}
              numberOfLines={3}
              style={[styles.offlineText, { color: bannerSignal.ink }]}>
              {banner.message}
            </Text>
          </View>
        )
      ) : null}
      <View style={styles.workspaceContent}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  workspace: { flex: 1 },
  workspaceContent: { flex: 1 },
  offlineBanner: {
    minHeight: 38,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 15,
    paddingVertical: 8,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  offlineText: { flex: 1, ...mobileTypography.label },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 13,
    paddingHorizontal: 28,
  },
  loadingMark: {
    width: 70,
    height: 70,
    borderRadius: mobileRadius.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingText: { ...mobileTypography.label },
  error: { gap: 12 },
  errorMark: {
    width: 64,
    height: 64,
    borderRadius: mobileRadius.card,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  title: { ...mobileTypography.titleLarge, textAlign: 'center' },
  message: { ...mobileTypography.body, textAlign: 'center', maxWidth: 460 },
  retry: {
    borderRadius: mobileRadius.control,
    minHeight: 50,
    justifyContent: 'center',
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 24,
    marginTop: 8,
  },
  retryText: { ...mobileTypography.bodyStrong },
});
