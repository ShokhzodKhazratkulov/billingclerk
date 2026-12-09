import { describe, expect, it } from 'vitest';
import type { OperationsConversation, OperationsMessage } from '@/domain/types';
import {
  inboxRowAccessibilityLabel,
  inboxRowLatestMessage,
  inboxRowPreview,
} from './inbox-row-contract';

function message(overrides: Partial<OperationsMessage> = {}): OperationsMessage {
  return {
    id: 'msg-1',
    authorUserId: 'user-sam',
    authorDriverId: null,
    authorRole: 'dispatcher',
    authorName: 'Sam Torres',
    body: 'Gate 4 is confirmed for BC-10482.',
    createdAt: '2026-09-08T09:00:00.000Z',
    ...overrides,
  };
}

function conversation(
  overrides: Partial<OperationsConversation> = {}
): OperationsConversation {
  return {
    id: 'conv-1',
    loadId: null,
    loadNumber: null,
    driverId: 'driver-1',
    driverName: 'Marcus Reed',
    subject: 'Pickup at Manheim confirmed',
    lastMessageAt: '2026-09-08T09:00:00.000Z',
    messages: [message()],
    ...overrides,
  };
}

describe('inboxRowPreview', () => {
  it('prefixes the viewer\'s own message with "You", not their own name', () => {
    const latest = message({ authorUserId: 'viewer-1', authorName: 'Marcus Reed' });
    expect(inboxRowPreview({ latest, viewerId: 'viewer-1' })).toBe(
      'You: Gate 4 is confirmed for BC-10482.'
    );
  });

  it("prefixes another sender's message with their real name", () => {
    const latest = message({ authorUserId: 'user-sam', authorName: 'Sam Torres' });
    expect(inboxRowPreview({ latest, viewerId: 'viewer-1' })).toBe(
      'Sam Torres: Gate 4 is confirmed for BC-10482.'
    );
  });

  it('reads "No messages" for an empty thread', () => {
    expect(inboxRowPreview({ latest: null, viewerId: 'viewer-1' })).toBe('No messages');
  });
});

describe('inboxRowLatestMessage', () => {
  it('returns the last message in the thread', () => {
    const first = message({ id: 'a', body: 'first' });
    const second = message({ id: 'b', body: 'second' });
    expect(inboxRowLatestMessage({ messages: [first, second] })?.id).toBe('b');
  });

  it('returns null for an empty thread', () => {
    expect(inboxRowLatestMessage({ messages: [] })).toBeNull();
  });
});

describe('inboxRowAccessibilityLabel', () => {
  it('announces the same preview a sighted reader sees, own message', () => {
    const convo = conversation({
      driverName: 'Marcus Reed',
      messages: [message({ authorUserId: 'viewer-1', authorName: 'Marcus Reed' })],
    });
    const label = inboxRowAccessibilityLabel({
      conversation: convo,
      needsReply: false,
      viewerId: 'viewer-1',
    });
    expect(label).toBe(
      'Open conversation with Marcus Reed. You: Gate 4 is confirmed for BC-10482.'
    );
  });

  it('announces the sender and the waiting-on-reply state for another sender', () => {
    const convo = conversation({
      driverName: 'Marcus Reed',
      messages: [message({ authorUserId: 'user-sam', authorName: 'Sam Torres' })],
    });
    const label = inboxRowAccessibilityLabel({
      conversation: convo,
      needsReply: true,
      viewerId: 'viewer-1',
    });
    expect(label).toBe(
      'Open conversation with Marcus Reed. Sam Torres: Gate 4 is confirmed for BC-10482.. Waiting on your reply'
    );
  });

  it('announces "No messages" for an empty thread', () => {
    const convo = conversation({ messages: [] });
    const label = inboxRowAccessibilityLabel({
      conversation: convo,
      needsReply: false,
      viewerId: 'viewer-1',
    });
    expect(label).toBe('Open conversation with Marcus Reed. No messages');
  });
});
