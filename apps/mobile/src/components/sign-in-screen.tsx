import { useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import {
  FieldPressable,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { useApp } from '@/providers/app-provider';
import { HaulspanMark } from '@/components/brand/haulspan-mark';
import { MOBILE_PRODUCT_IDENTITY } from '@/brand/identity';

export function SignInScreen() {
  const signInColors = useMobilePalette();
  const { signIn } = useApp();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSignIn = async () => {
    setWorking(true);
    setError(null);
    try {
      await signIn();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sign in failed');
    } finally {
      setWorking(false);
    }
  };

  return (
    <View style={[styles.safe, { backgroundColor: signInColors.canvas }]}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        contentInsetAdjustmentBehavior="automatic">
        <View style={styles.content}>
          <HaulspanMark height={24} style={styles.mark} />
          <Text
            maxFontSizeMultiplier={1.65}
            style={[styles.title, { color: signInColors.ink }]}>
            {MOBILE_PRODUCT_IDENTITY.name}
          </Text>
          <Text
            maxFontSizeMultiplier={2}
            style={[styles.body, { color: signInColors.muted }]}>
            Sign in with the company account your {MOBILE_PRODUCT_IDENTITY.name}{' '}
            administrator invited.
          </Text>
          <FieldPressable
            accessibilityRole="button"
            accessibilityLabel="Continue with Google"
            disabled={working}
            onPress={handleSignIn}
            pressedColor={signInColors.actionPressed}
            restColor={signInColors.action}
            style={styles.button}>
            {working ? (
              <ActivityIndicator color={signInColors.onAction} />
            ) : (
              <>
                <Text
                  maxFontSizeMultiplier={1.8}
                  style={[styles.buttonText, { color: signInColors.onAction }]}>
                  Continue with Google
                </Text>
                <SymbolView name="arrow.right" tintColor={signInColors.onAction} size={16} />
              </>
            )}
          </FieldPressable>
          {error ? (
            <View accessibilityRole="alert" style={styles.errorRow}>
              <SymbolView name="exclamationmark.triangle.fill" tintColor={signInColors.danger} size={17} />
              <Text
                maxFontSizeMultiplier={2}
                style={[styles.error, { color: signInColors.danger }]}>
                {error}
              </Text>
            </View>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scrollContent: { flexGrow: 1, justifyContent: 'center', paddingVertical: 28 },
  content: {
    width: '100%',
    maxWidth: 540,
    alignSelf: 'center',
    paddingHorizontal: 24,
    gap: 16,
  },
  mark: {
    alignSelf: 'flex-start',
    marginBottom: 8,
  },
  title: { ...mobileTypography.display },
  body: { ...mobileTypography.body, maxWidth: 480 },
  button: {
    minHeight: 56,
    borderRadius: mobileRadius.control,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 9,
    marginTop: 10,
    paddingHorizontal: 18,
  },
  buttonText: { ...mobileTypography.bodyStrong },
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  error: { flex: 1, ...mobileTypography.label },
});
