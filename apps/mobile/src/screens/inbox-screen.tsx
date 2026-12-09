import { memo, useCallback, useLayoutEffect, useMemo, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { SymbolView } from '@/components/symbol-view';
import { useNavigation, useRouter } from 'expo-router';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  FieldAlert,
  FieldFormSheet,
  FieldPressable,
  FieldTextInput,
  ScreenIdentityHeader,
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { readableAvailabilityStatus } from '@/domain/roles';
import type {
  MobileDriver,
  OperationsConversation,
} from '@/domain/types';
import { useOperations } from '@/lib/operations';
import { conversationRoute } from '@/navigation/routes';
import { platformDeviceName } from '@/lib/platform-copy';
import { useApp } from '@/providers/app-provider';
import { resolveInboxBanner } from './inbox-banner-contract';
import {
  inboxRowAccessibilityLabel,
  inboxRowLatestMessage,
  inboxRowPreview,
} from './inbox-row-contract';

/**
 * `pushed`: true only for `messages.tsx` — the route with no tab bar of its
 * own, reached from More (owner/admin/accountant/readonly). The tab route
 * (`(tabs)/inbox/index.tsx`, dispatcher/driver) renders this with `pushed`
 * left at its default.
 *
 * B2-2: a pushed screen used to stack this screen's OWN `ScreenIdentityHeader`
 * ("Inbox" + role pill + compose glyph) underneath a blank native title band
 * — two headers, one of them empty. `pushed` deletes the identity header
 * (its "N conversations" line moves to a plain list-head line instead) and
 * hands the native header its own title (the root Stack already sets it to
 * "Inbox") plus the compose action, via `navigation.setOptions` — the normal
 * way a pushed screen gives its header a trailing action without lifting
 * this screen's composer state into the route file.
 */
export function InboxScreen({ pushed = false }: { pushed?: boolean } = {}) {
  const palette = useMobilePalette();
  const router = useRouter();
  const navigation = useNavigation();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const { drivers, profile } = useApp();
  const {
    conversations,
    error,
    isLoading,
    isPending,
    outbox,
    refresh,
    sendMessage,
  } = useOperations(profile);
  const [composing, setComposing] = useState(false);
  const [body, setBody] = useState('');
  const [driverId, setDriverId] = useState<string | null>(null);
  const office = profile.role !== 'driver';

  const activeDrivers = useMemo(
    () => drivers.filter((driver) => driver.status !== 'Inactive'),
    [drivers]
  );
  const openConversation = useCallback(
    (id: string) => router.push(conversationRoute(id)),
    [router]
  );
  const renderConversation = useCallback(
    ({ item }: { item: OperationsConversation }) => (
      <ConversationRow conversation={item} onOpen={openConversation} viewerId={profile.id} />
    ),
    [openConversation, profile.id]
  );
  const banner = resolveInboxBanner({
    blockedCount: outbox.blocked,
    deviceName: platformDeviceName,
    hasError: Boolean(error),
    pendingCount: outbox.pending,
  });
  const closeComposer = () => {
    setBody('');
    setDriverId(null);
    setComposing(false);
  };
  const submit = async () => {
    if (!body.trim() || (office && !driverId)) return;
    try {
      const result = await sendMessage({
        body: body.trim(),
        ...(driverId ? { driverId } : {}),
      });
      closeComposer();
      if (result.queued) {
        Alert.alert(
          'Saved for delivery',
          `The message is stored on this ${platformDeviceName} and will send when connectivity returns.`
        );
      } else {
        router.push(conversationRoute(result.conversationId));
      }
    } catch (cause) {
      Alert.alert(
        'Message not sent',
        cause instanceof Error ? cause.message : 'The message could not be sent.'
      );
    }
  };

  useLayoutEffect(() => {
    if (!pushed) return;
    navigation.setOptions({
      headerRight: () => (
        <FieldPressable
          accessibilityLabel="New message"
          accessibilityRole="button"
          hitSlop={6}
          onPress={() => setComposing(true)}
          pressedColor={palette.surfaceMuted}
          style={styles.compose}>
          <SymbolView name="square.and.pencil" tintColor={palette.action} size={20} />
        </FieldPressable>
      ),
    });
  }, [navigation, palette, pushed]);

  const conversationCountLabel = isLoading
    ? 'Loading…'
    : conversations.length === 1
      ? '1 conversation'
      : `${conversations.length} conversations`;

  return (
    <View style={[styles.screen, { backgroundColor: palette.canvas }]}>
      <FlashList
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
        data={conversations}
        ItemSeparatorComponent={() => (
          <View style={[styles.separator, { backgroundColor: palette.line }]} />
        )}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text maxFontSizeMultiplier={2} style={[styles.emptyText, { color: palette.muted }]}>
              {isLoading ? 'Loading…' : 'No conversations yet.'}
            </Text>
          </View>
        }
        ListHeaderComponent={
          <View style={styles.header}>
            {pushed ? (
              <Text
                maxFontSizeMultiplier={1.8}
                style={[mobileTypography.meta, { color: palette.muted }]}>
                {conversationCountLabel}
              </Text>
            ) : (
              <View style={styles.headerRow}>
                <View style={styles.headerIdentity}>
                  <ScreenIdentityHeader
                    accessibilityLayout={accessibilityLayout}
                    eyebrow={profile.organizationName}
                    subtitle={conversationCountLabel}
                    title="Inbox"
                  />
                </View>
                {/* Compose reads as the header's own trailing action — a quiet
                    glyph, not the blue FAB this replaces (M-24). */}
                <FieldPressable
                  accessibilityLabel="New message"
                  accessibilityRole="button"
                  hitSlop={6}
                  onPress={() => setComposing(true)}
                  pressedColor={palette.surfaceMuted}
                  style={styles.compose}>
                  <SymbolView name="square.and.pencil" tintColor={palette.action} size={20} />
                </FieldPressable>
              </View>
            )}
            {banner ? <FieldAlert detail={banner.detail} title={banner.title} /> : null}
          </View>
        }
        onRefresh={refresh}
        refreshing={false}
        renderItem={renderConversation}
      />
      <FieldFormSheet
        onClose={closeComposer}
        subtitle={
          office
            ? 'Select the driver who should receive this message.'
            : 'This starts a direct thread with dispatch.'
        }
        title="New message"
        visible={composing}>
        {office ? (
          <ScrollView
            contentContainerStyle={styles.driverList}
            style={styles.driverScroll}>
            {activeDrivers.map((driver) => (
              <DriverTarget
                driver={driver}
                key={driver.id}
                onPress={setDriverId}
                selected={driver.id === driverId}
              />
            ))}
          </ScrollView>
        ) : null}
        <FieldTextInput
          autoCapitalize="sentences"
          label="Message"
          maxLength={2_000}
          multiline
          onChangeText={setBody}
          placeholder="Message…"
          value={body}
        />
        <FieldPressable
          accessibilityRole="button"
          accessibilityState={{
            disabled: isPending || !body.trim() || (office && !driverId),
          }}
          disabled={isPending || !body.trim() || (office && !driverId)}
          onPress={() => void submit()}
          pressedColor={palette.actionPressed}
          restColor={
            isPending || !body.trim() || (office && !driverId)
              ? palette.surfaceMuted
              : palette.action
          }
          style={styles.send}>
          <Text
            maxFontSizeMultiplier={1.8}
            style={[
              styles.sendText,
              {
                color:
                  isPending || !body.trim() || (office && !driverId)
                    ? palette.faint
                    : palette.onAction,
              },
            ]}>
            {isPending ? 'Sending…' : 'Send message'}
          </Text>
        </FieldPressable>
      </FieldFormSheet>
    </View>
  );
}

const ConversationRow = memo(function ConversationRow({
  conversation,
  onOpen,
  viewerId,
}: {
  conversation: OperationsConversation;
  onOpen: (id: string) => void;
  viewerId: string;
}) {
  const palette = useMobilePalette();
  const latest = inboxRowLatestMessage(conversation);
  // There is no read-state field on the wire (no `readAt`/`unread` anywhere
  // in OperationsConversation) — this app has zero tolerance for an invented
  // status, so the dot names a real fact instead of a fabricated one: the
  // last turn in the thread was not yours, i.e. it is waiting on you.
  const needsReply = Boolean(latest && latest.authorUserId !== viewerId);

  return (
    <FieldPressable
      accessibilityLabel={inboxRowAccessibilityLabel({ conversation, needsReply, viewerId })}
      accessibilityRole="button"
      onPress={() => onOpen(conversation.id)}
      pressedColor={palette.surfaceMuted}
      style={styles.row}>
      <View style={styles.dotSlot}>
        <View
          style={[styles.dot, { backgroundColor: needsReply ? palette.ink : 'transparent' }]}
        />
      </View>
      <View style={styles.rowCopy}>
        <View style={styles.rowTitle}>
          <Text
            maxFontSizeMultiplier={1.8}
            numberOfLines={1}
            style={[styles.driverName, { color: palette.ink }]}>
            {conversation.driverName}
          </Text>
          <Text maxFontSizeMultiplier={1.8} style={[styles.time, { color: palette.faint }]}>
            {formatMessageTime(conversation.lastMessageAt)}
          </Text>
        </View>
        <Text
          maxFontSizeMultiplier={1.8}
          numberOfLines={1}
          style={[styles.preview, { color: palette.muted }]}>
          {inboxRowPreview({ latest, viewerId })}
        </Text>
      </View>
      <SymbolView name="chevron.right" tintColor={palette.faint} size={15} />
    </FieldPressable>
  );
});

function DriverTarget({
  driver,
  onPress,
  selected,
}: {
  driver: MobileDriver;
  onPress: (id: string) => void;
  selected: boolean;
}) {
  const palette = useMobilePalette();
  return (
    <FieldPressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={() => onPress(driver.id)}
      restColor={selected ? palette.selectedChip : palette.surfaceMuted}
      style={styles.driverTarget}>
      <Text
        maxFontSizeMultiplier={1.8}
        style={[
          styles.driverTargetName,
          { color: selected ? palette.onSelectedChip : palette.ink },
        ]}>
        {driver.name}
      </Text>
      <Text
        maxFontSizeMultiplier={1.8}
        style={[
          styles.driverTargetMeta,
          { color: selected ? palette.onSelectedChip : palette.muted },
        ]}>
        {readableAvailabilityStatus(driver.availabilityStatus)}
      </Text>
      <SymbolView
        name={selected ? 'checkmark.circle.fill' : 'circle'}
        tintColor={selected ? palette.onSelectedChip : palette.faint}
        size={19}
      />
    </FieldPressable>
  );
}

function formatMessageTime(value: string | null) {
  if (!value) return '';
  const date = new Date(value);
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 10,
    paddingBottom: mobileLayout.bottomClearance,
  },
  separator: { height: StyleSheet.hairlineWidth },
  header: { gap: 12, paddingBottom: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  headerIdentity: { flex: 1, minWidth: 0 },
  compose: {
    width: mobileLayout.minimumTouchTarget,
    height: mobileLayout.minimumTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    minHeight: mobileLayout.minimumTouchTarget + 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  dotSlot: { width: 8, alignItems: 'center' },
  dot: { width: 8, height: 8, borderRadius: mobileRadius.pill },
  rowCopy: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  driverName: { flex: 1, ...mobileTypography.bodyStrong },
  time: { ...mobileTypography.micro },
  preview: { ...mobileTypography.meta },
  empty: { paddingVertical: 54, alignItems: 'center' },
  emptyText: { ...mobileTypography.body, textAlign: 'center' },
  driverScroll: { maxHeight: 240 },
  driverList: { gap: 8 },
  driverTarget: {
    minHeight: 54,
    borderRadius: mobileRadius.control,
    paddingHorizontal: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  driverTargetName: { flex: 1, ...mobileTypography.label },
  driverTargetMeta: { ...mobileTypography.micro },
  send: {
    minHeight: 50,
    borderRadius: mobileRadius.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendText: { ...mobileTypography.bodyStrong },
});
