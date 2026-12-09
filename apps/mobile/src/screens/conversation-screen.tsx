import { memo, useCallback, useLayoutEffect, useMemo, useState } from 'react';
import {
  Alert,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { SymbolView } from '@/components/symbol-view';
import { useLocalSearchParams, useNavigation } from 'expo-router';
import {
  FieldPressable,
  KeyboardSafeView,
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import type { OperationsMessage } from '@/domain/types';
import { useOperations } from '@/lib/operations';
import { platformDeviceName } from '@/lib/platform-copy';
import { useApp } from '@/providers/app-provider';
import { conversationTitle } from './conversation-title-contract';

export function ConversationScreen() {
  const palette = useMobilePalette();
  const navigation = useNavigation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { profile } = useApp();
  const { conversations, error, isLoading, isPending, sendMessage } =
    useOperations(profile);
  const conversation = useMemo(
    () => conversations.find((candidate) => candidate.id === id) ?? null,
    [conversations, id]
  );
  const [body, setBody] = useState('');

  // B2-3: the root Stack's static "Operations message" title named the
  // route, not the thread — the body then repeated the real identity (driver
  // name + subject) to make up for it. The native title now names the
  // thread itself; `conversationTitle` is the one place that decides between
  // the load and the counterparty.
  useLayoutEffect(() => {
    navigation.setOptions({ title: conversationTitle(conversation) });
  }, [navigation, conversation]);
  const renderMessage = useCallback(
    ({ item }: { item: OperationsMessage }) => (
      <MessageBubble
        message={item}
        mine={item.authorUserId === profile.id}
      />
    ),
    [profile.id]
  );
  const submit = async () => {
    if (!conversation || !body.trim()) return;
    try {
      const result = await sendMessage({
        body: body.trim(),
        driverId: conversation.driverId,
        ...(conversation.loadId ? { loadId: conversation.loadId } : {}),
      });
      setBody('');
      if (result.queued) {
        Alert.alert(
          'Saved for delivery',
          `The message is stored on this ${platformDeviceName} and will send when connectivity returns.`
        );
      }
    } catch (cause) {
      Alert.alert(
        'Message not sent',
        cause instanceof Error ? cause.message : 'The message could not be sent.'
      );
    }
  };

  if (!conversation) {
    return (
      <View style={[styles.missing, { backgroundColor: palette.canvas }]}>
        <SymbolView
          name={isLoading ? 'arrow.triangle.2.circlepath' : 'message.badge'}
          tintColor={palette.faint}
          size={31}
        />
        <Text maxFontSizeMultiplier={1.6} style={[styles.missingTitle, { color: palette.ink }]}>
          {isLoading ? 'Loading conversation' : 'Conversation unavailable'}
        </Text>
        <Text maxFontSizeMultiplier={1.8} style={[styles.missingBody, { color: palette.muted }]}>
          {error
            ? 'Reconnect and try again. No message was discarded.'
            : 'This thread may be outside your current role or assignment scope.'}
        </Text>
      </View>
    );
  }

  return (
    <KeyboardSafeView style={[styles.screen, { backgroundColor: palette.canvas }]}>
      <FlashList
        contentContainerStyle={styles.messages}
        data={conversation.messages}
        ItemSeparatorComponent={() => <View style={styles.separator} />}
        keyExtractor={(item) => item.id}
        renderItem={renderMessage}
      />
      <View
        style={[
          styles.composer,
          { backgroundColor: palette.surface, borderTopColor: palette.line },
        ]}>
        <TextInput
          accessibilityLabel="Operations message"
          maxFontSizeMultiplier={1.8}
          maxLength={2_000}
          multiline
          onChangeText={setBody}
          placeholder="Message dispatch…"
          placeholderTextColor={palette.faint}
          style={[
            styles.input,
            {
              backgroundColor: palette.canvas,
              borderColor: palette.inputLine,
              color: palette.ink,
            },
          ]}
          value={body}
        />
        <FieldPressable
          accessibilityLabel="Send message"
          accessibilityRole="button"
          accessibilityState={{ disabled: isPending || !body.trim() }}
          disabled={isPending || !body.trim()}
          onPress={() => void submit()}
          pressedColor={palette.actionPressed}
          restColor={isPending || !body.trim() ? palette.surfaceMuted : palette.action}
          style={styles.send}>
          <SymbolView
            name="arrow.up"
            tintColor={isPending || !body.trim() ? palette.faint : palette.onAction}
            size={17}
          />
        </FieldPressable>
      </View>
    </KeyboardSafeView>
  );
}

const MessageBubble = memo(function MessageBubble({
  message,
  mine,
}: {
  message: OperationsMessage;
  mine: boolean;
}) {
  const palette = useMobilePalette();
  return (
    <View style={[styles.messageRow, mine && styles.messageRowMine]}>
      <View
        style={[
          styles.bubble,
          // FIXED: this was `palette.ink` — the TEXT-on-canvas role, which
          // `foundation.ts`'s true-dark re-derivation flips to a near-white
          // in dark scheme (it is a role for text, not a surface fill). A
          // "mine" bubble filled with `ink` in dark mode became a light chip
          // with light-on-light text, measured at 1.1:1 by the pair added to
          // contrast-gate.test.ts. `instrumentDeep` (Midnight) is dark in
          // BOTH schemes by design — the same near-black as `ink` in light
          // mode, and still dark where `ink` inverts.
          { backgroundColor: mine ? palette.instrumentDeep : palette.surface },
        ]}>
        <Text
          maxFontSizeMultiplier={1.8}
          style={[
            styles.author,
            // FIXED (S13): `palette.action` on the dark bubble measured
            // ~2.45:1 — Electric Blue is tuned for the light canvas, not a
            // dark chassis. `instrumentInk` is the same white every other
            // dark-surface label in this app resolves text to.
            { color: mine ? palette.instrumentInk : palette.infoInk },
          ]}>
          {mine ? 'You' : message.authorName}
        </Text>
        <Text
          maxFontSizeMultiplier={1.8}
          selectable
          style={[
            styles.body,
            // Same class of bug as the bubble fill above: `canvas` is a
            // surface role that also inverts in dark mode. `instrumentInk`
            // is the stable dark-surface text color.
            { color: mine ? palette.instrumentInk : palette.ink },
          ]}>
          {message.body}
        </Text>
        <Text
          maxFontSizeMultiplier={1.8}
          style={[
            styles.time,
            { color: mine ? palette.instrumentDeepMuted : palette.faint },
          ]}>
          {new Intl.DateTimeFormat(undefined, {
            hour: 'numeric',
            minute: '2-digit',
          }).format(new Date(message.createdAt))}
        </Text>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  screen: { flex: 1 },
  // B2-3: a thread with one or two messages used to sit pinned to the top,
  // over a void of empty canvas down to the composer — `flexGrow` lets the
  // content fill the list, `justifyContent: 'flex-end'` bottom-aligns it
  // (the newest message sits just above the composer, like every chat
  // surface), and it still scrolls normally once a thread outgrows the
  // screen.
  messages: {
    flexGrow: 1,
    justifyContent: 'flex-end',
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 16,
    paddingBottom: 20,
  },
  separator: { height: 8 },
  messageRow: { alignItems: 'flex-start' },
  messageRowMine: { alignItems: 'flex-end' },
  bubble: {
    maxWidth: '84%',
    // A 2-line chat bubble is a control-scale object, not a card (S15).
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    paddingHorizontal: 13,
    paddingVertical: 10,
    gap: 4,
  },
  author: { ...mobileTypography.micro, letterSpacing: 0.3 },
  body: { ...mobileTypography.body },
  time: { alignSelf: 'flex-end', ...mobileTypography.micro },
  composer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    minHeight: 44,
    borderWidth: 1,
    borderRadius: mobileRadius.control,
    paddingHorizontal: 13,
    paddingVertical: 10,
    ...mobileTypography.body,
  },
  send: {
    width: 44,
    height: 44,
    borderRadius: mobileRadius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  missing: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 9,
    padding: 28,
  },
  missingTitle: { ...mobileTypography.title },
  missingBody: { maxWidth: 320, textAlign: 'center', ...mobileTypography.meta },
});
