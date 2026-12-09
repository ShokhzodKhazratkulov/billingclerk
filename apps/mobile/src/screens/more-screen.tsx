import {
  Alert,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { SymbolView } from '@/components/symbol-view';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  ActionRow,
  FieldPressable,
  FieldScreen,
  ScreenIdentityHeader,
  SectionHeader,
  StatusIndicator,
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
  type MobilePalette,
} from '@/design';
import { APP_ROLES, type AppRole } from '@/domain/types';
import { ROLE_LABELS, readableAvailabilityStatus } from '@/domain/roles';
import { useOperations } from '@/lib/operations';
import { usePtiOpenDefectsCount } from '@/lib/pti-open-defects-count';
import { useApp } from '@/providers/app-provider';
import { useWorkspaceSwitchUnsentCount } from '@/providers/workspace-switch-gate';
import type { TripOutboxScope } from '@/offline/trip-outbox-types';
import { messagesRoute, ptiDefectsRoute } from '@/navigation/routes';
import { NotificationSettingsCard } from '@/components/notification-settings-card';
import { WorkspaceSwitcher } from '@/components/workspace-switcher';
import { MOBILE_ENDORSED_FOOTER } from '@/brand/identity';
import {
  inboxShortcutDetail,
  moreScreenSections,
  moreScreenShortcuts,
  ptiShortcutDetail,
} from './more-screen-contract';

type MorePalette = MobilePalette;

const ROLE_CONTEXT: Record<AppRole, string> = {
  owner: 'Company health and operating focus',
  admin: 'Execution, access, and compliance',
  dispatcher: 'Load movement and driver coordination',
  accountant: 'Billing, collection, and settlement',
  driver: 'Assigned route and field evidence',
  readonly: 'Current operation without edit access',
};

const AVAILABILITY_CHOICES = ['Available', 'OnLoad', 'OffDuty'] as const;

export function MoreScreen() {
  const router = useRouter();
  const more = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const { profile, isDemo, setDemoRole, signOut } = useApp();
  const [signingOut, setSigningOut] = useState(false);
  // Mirrors `offline-sync-provider.tsx`'s own `tripOutboxScope` memo — the
  // switcher's caution note reads the exact backlog the switch itself is
  // gated on, never a second guess at the same fact.
  const workspaceSwitchScope = useMemo<TripOutboxScope | null>(
    () =>
      !isDemo && profile.id !== 'signed-out' && profile.organizationId
        ? { userId: profile.id, orgId: profile.organizationId }
        : null,
    [isDemo, profile.id, profile.organizationId]
  );
  const workspaceSwitchUnsentCount = useWorkspaceSwitchUnsentCount(
    workspaceSwitchScope
  );
  const { conversations, isLoading: conversationsLoading, isPending, setAvailability } =
    useOperations(profile);
  const openDefectCount = usePtiOpenDefectsCount();
  // B2-4a: `setAvailability` always calls the real API — fine outside demo,
  // but a demo session has no real account behind it, so the real mutation
  // would fail every tap. This local state is demo-only and never touches
  // `useOperations`'s cache; the live path below is completely unchanged.
  const [demoAvailability, setDemoAvailability] = useState<
    (typeof AVAILABILITY_CHOICES)[number]
  >('Available');
  const sections = moreScreenSections(profile.role, isDemo);
  const shortcuts = moreScreenShortcuts(profile.role);
  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOut();
    } catch (cause) {
      Alert.alert(
        'Sign out incomplete',
        cause instanceof Error ? cause.message : 'Try again.'
      );
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <FieldScreen contentContainerStyle={styles.content}>
      <ScreenIdentityHeader
        accessibilityLayout={accessibilityLayout}
        eyebrow={profile.organizationName}
        title="Account"
      />

      {/* Two flat lines + a status dot — no avatar ring, no Midnight card.
          The instrument is reserved for the next decision, not "who am I". */}
      <View style={styles.profile}>
        <Text maxFontSizeMultiplier={1.7} style={[styles.profileName, { color: more.ink }]}>
          {profile.name}
        </Text>
        <Text
          maxFontSizeMultiplier={2}
          selectable
          style={[styles.profileEmail, { color: more.muted }]}>
          {profile.email}
        </Text>
        <StatusIndicator label={ROLE_LABELS[profile.role]} tone="neutral" />
      </View>

      <WorkspaceSwitcher
        accessibilityLayout={accessibilityLayout}
        palette={more}
        unsentCount={workspaceSwitchUnsentCount}
      />

      {sections.includes('availability') ? (
        <View style={styles.section}>
          <SectionHeader
            accessibilityLayout={accessibilityLayout}
            detail={isDemo ? undefined : 'Dispatch sees this live.'}
            title="Availability"
          />
          <View style={styles.availabilityChoices}>
            {AVAILABILITY_CHOICES.map((status) => {
              const selected = isDemo
                ? demoAvailability === status
                : profile.driverAvailability?.status === status;
              return (
                <FieldPressable
                  accessibilityRole="radio"
                  accessibilityState={{ selected, disabled: isPending }}
                  disabled={isPending}
                  key={status}
                  onPress={() => {
                    if (isDemo) {
                      setDemoAvailability(status);
                      return;
                    }
                    void setAvailability({ status }).catch((cause: unknown) => {
                      Alert.alert(
                        'Availability unchanged',
                        cause instanceof Error
                          ? cause.message
                          : 'The update failed.'
                      );
                    });
                  }}
                  restColor={
                    isPending
                      ? more.surfaceMuted
                      : selected
                        ? more.selectedChip
                        : more.surfaceMuted
                  }
                  style={styles.availabilityChoice}>
                  <View
                    style={[
                      styles.availabilityDot,
                      {
                        backgroundColor:
                          status === 'Available'
                            ? more.success
                            : status === 'OnLoad'
                              ? more.info
                              : more.faint,
                      },
                    ]}
                  />
                  <Text
                    maxFontSizeMultiplier={1.8}
                    style={[
                      styles.availabilityText,
                      {
                        color: isPending
                          ? more.faint
                          : selected
                            ? more.onSelectedChip
                            : more.ink,
                      },
                    ]}>
                    {readableAvailabilityStatus(status)}
                  </Text>
                </FieldPressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {sections.includes('notifications') ? (
        <View style={styles.section}>
          <SectionHeader accessibilityLayout={accessibilityLayout} title="Notifications" />
          <NotificationSettingsCard palette={more} />
        </View>
      ) : null}

      {sections.includes('shortcuts') ? (
        <View style={styles.section}>
          <SectionHeader accessibilityLayout={accessibilityLayout} title="Shortcuts" />
          {shortcuts.map((shortcut, index) => {
            const isLast = index === shortcuts.length - 1;
            if (shortcut === 'inbox') {
              return (
                <ActionRow
                  detail={inboxShortcutDetail({
                    conversationCount: conversations.length,
                    isLoading: conversationsLoading,
                  })}
                  isLast={isLast}
                  key="inbox"
                  onPress={() => router.push(messagesRoute())}
                  title="Inbox"
                />
              );
            }
            return (
              <ActionRow
                detail={ptiShortcutDetail(openDefectCount)}
                isLast={isLast}
                key="pti-defects"
                onPress={() => router.push(ptiDefectsRoute())}
                title="PTI defects"
              />
            );
          })}
        </View>
      ) : null}

      <View style={styles.section}>
        <SectionHeader accessibilityLayout={accessibilityLayout} title="Company" />
        <View>
          <InfoRow
            accessibilityLayout={accessibilityLayout}
            isLast={false}
            label="Company"
            more={more}
            value={profile.organizationName}
          />
          <InfoRow
            accessibilityLayout={accessibilityLayout}
            isLast
            label="Release"
            more={more}
            value="1.0.0"
          />
        </View>
      </View>

      {sections.includes('development') ? (
        // B2-4a: demoted to the bottom, under muted styling — this is the
        // one section that names something OTHER than what the driver
        // (or any role) is here to do.
        <View style={[styles.section, styles.developmentSection]}>
          <SectionHeader
            accessibilityLayout={accessibilityLayout}
            detail="Changes the role this build shows."
            title="Development"
          />
          <View style={styles.roleList}>
            {APP_ROLES.map((role, index) => (
              <RoleRow
                isLast={index === APP_ROLES.length - 1}
                key={role}
                more={more}
                onPress={() => setDemoRole(role)}
                role={role}
                selected={role === profile.role}
              />
            ))}
          </View>
        </View>
      ) : null}

      {sections.includes('sign-out') ? (
        <View style={styles.section}>
          <ActionRow
            accessibilityLabel={signingOut ? 'Signing out' : 'Sign out'}
            isLast
            onPress={() => void handleSignOut()}
            title={signingOut ? 'Signing out…' : 'Sign out'}
            tone="destructive"
            trailing="none"
          />
        </View>
      ) : null}

      <Text
        maxFontSizeMultiplier={1.8}
        style={[styles.version, { color: more.faint }]}>
        {MOBILE_ENDORSED_FOOTER}
      </Text>
    </FieldScreen>
  );
}

function RoleRow({
  isLast,
  more,
  onPress,
  role,
  selected,
}: {
  isLast: boolean;
  more: MorePalette;
  onPress: () => void;
  role: AppRole;
  selected: boolean;
}) {
  return (
    <FieldPressable
      accessibilityHint={ROLE_CONTEXT[role]}
      accessibilityLabel={ROLE_LABELS[role]}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      pressedColor={more.surfaceMuted}
      restColor="transparent"
      style={[
        styles.roleRow,
        !isLast && {
          borderBottomColor: more.line,
          borderBottomWidth: StyleSheet.hairlineWidth,
        },
      ]}>
      <View style={styles.roleCopy}>
        <Text maxFontSizeMultiplier={1.8} style={[styles.roleName, { color: more.ink }]}>
          {ROLE_LABELS[role]}
        </Text>
        <Text
          maxFontSizeMultiplier={2}
          style={[styles.roleContext, { color: more.muted }]}>
          {ROLE_CONTEXT[role]}
        </Text>
      </View>
      {/* B2-4e: the selection mark used to be a leading dot in its own gutter
          column, sitting on the low-contrast card fill in dark mode where it
          read as floating outside the row. A trailing checkmark — the same
          selected/unselected idiom `inbox-screen.tsx`'s driver picker already
          uses — sits inline with the row's own text, no separate column. */}
      {selected ? (
        <SymbolView name="checkmark.circle.fill" tintColor={more.action} size={19} />
      ) : null}
    </FieldPressable>
  );
}

function InfoRow({
  accessibilityLayout,
  isLast,
  label,
  more,
  value,
}: {
  accessibilityLayout: boolean;
  isLast: boolean;
  label: string;
  more: MorePalette;
  value: string;
}) {
  return (
    <View
      style={[
        styles.infoRow,
        accessibilityLayout && styles.infoRowAccessibility,
        !isLast && { borderBottomColor: more.line, borderBottomWidth: StyleSheet.hairlineWidth },
      ]}>
      <View
        style={[
          styles.infoCopy,
          accessibilityLayout && styles.infoCopyAccessibility,
        ]}>
        <Text
          maxFontSizeMultiplier={1.8}
          style={[
            styles.infoLabel,
            accessibilityLayout && styles.infoLabelAccessibility,
            { color: more.ink },
          ]}>
          {label}
        </Text>
        <Text
          maxFontSizeMultiplier={2}
          style={[
            styles.infoValue,
            accessibilityLayout && styles.infoValueAccessibility,
            { color: more.muted },
          ]}>
          {value}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 10,
    paddingBottom: mobileLayout.bottomClearance,
    gap: mobileLayout.sectionGap,
  },
  profile: { gap: 6 },
  profileName: { ...mobileTypography.titleLarge, letterSpacing: -0.35 },
  profileEmail: { ...mobileTypography.meta },
  section: { gap: 12 },
  developmentSection: { opacity: 0.62 },
  availabilityChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  availabilityChoice: {
    minHeight: 48,
    borderRadius: mobileRadius.control,
    paddingHorizontal: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  availabilityDot: { width: 8, height: 8, borderRadius: mobileRadius.pill },
  availabilityText: { ...mobileTypography.label },
  // B2-4b: Company and the role list were their own white cards with inset
  // hairlines — a third container grammar next to Shortcuts's flat rows on
  // the same screen. Both are now flat rows on the canvas, matching
  // Shortcuts: no background, no radius, one full-width hairline between
  // rows (the same inset ActionRow uses — none).
  roleList: {},
  roleRow: {
    minHeight: 68,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  roleCopy: { flex: 1, minWidth: 0, gap: 2 },
  roleName: { ...mobileTypography.bodyStrong },
  roleContext: { ...mobileTypography.meta },
  infoRow: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 10 },
  infoRowAccessibility: { alignItems: 'flex-start', paddingVertical: 14 },
  infoCopy: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
  infoCopyAccessibility: { flexDirection: 'column', alignItems: 'flex-start', gap: 3 },
  infoLabel: { flex: 1, ...mobileTypography.label },
  infoLabelAccessibility: { flex: 0 },
  infoValue: { maxWidth: '50%', ...mobileTypography.meta, textAlign: 'right' },
  infoValueAccessibility: { maxWidth: '100%', textAlign: 'left' },
  version: { ...mobileTypography.micro, textAlign: 'center', paddingBottom: 10 },
});
