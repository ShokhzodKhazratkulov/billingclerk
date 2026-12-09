import { describe, expect, it } from 'vitest';
import { APP_ROLES } from './types';
import {
  codPromptResponseSchema,
  operationsActivitySchema,
  operationsInboxSchema,
} from '@/lib/schemas';
import { cents } from './format';
import {
  appendDemoMessage,
  demoActivityEvents,
  demoCodPrompt,
  demoConversations,
  demoLoads,
  demoProfile,
  visibleDemoLoads,
} from './fixtures';

describe('mobile role fixtures', () => {
  it('scopes driver demo data to the linked driver only', () => {
    const driverLoads = visibleDemoLoads('driver');
    expect(driverLoads.length).toBeGreaterThan(0);
    expect(driverLoads.every((load) => load.driver?.id === 'driver-001')).toBe(true);
    expect(driverLoads.length).toBeLessThan(demoLoads.length);
  });

  it('keeps every demo money field in integer cents', () => {
    for (const load of demoLoads) {
      for (const value of [
        load.driverPayCents,
        load.codAmountCents,
        load.grossRateCents,
        load.paidAmountCents,
      ]) {
        if (value !== null) expect(Number.isSafeInteger(value)).toBe(true);
      }
    }
    expect(() => cents(101.5)).toThrow('Money must be integer cents.');
  });
});

describe('demo inbox fixtures (M-20/M-40)', () => {
  it('grants messages.view to exactly the two roles the Inbox tab is visible to', () => {
    // `nativeTabsForRole` (role-navigation.ts) shows Inbox to dispatcher and
    // driver only — a capability granted to any OTHER role would enable a
    // query for a tab that role can never open; withholding it from either
    // of these two reproduces M-20's permanent "Loading conversations".
    for (const role of APP_ROLES) {
      const grants = demoProfile(role).capabilities.includes('messages.view');
      expect(grants).toBe(role === 'driver' || role === 'dispatcher');
    }
  });

  it('produces 3 conversations that satisfy the real inbox response schema', () => {
    const parsed = operationsInboxSchema.safeParse({
      conversations: demoConversations(),
    });
    expect(parsed.success).toBe(true);
    expect(demoConversations()).toHaveLength(3);
  });

  it('covers the two loads a tester actually opens, plus one from the driver', () => {
    const loadIds = demoConversations().map((conversation) => conversation.loadId);
    expect(loadIds).toEqual(
      expect.arrayContaining(['load-001', 'load-002'])
    );
    const driverAuthored = demoConversations()
      .flatMap((conversation) => conversation.messages)
      .some((message) => message.authorRole === 'driver');
    expect(driverAuthored).toBe(true);
  });

  it('appendDemoMessage appends to the matching conversation without touching the others', () => {
    const before = demoConversations();
    const message = {
      id: 'demo-message-test',
      authorUserId: 'demo-driver',
      authorDriverId: 'driver-001',
      authorRole: 'driver',
      authorName: 'Marcus Reed',
      body: 'On my way to the gate now.',
      createdAt: '2026-09-08T00:00:00.000Z',
    };
    const after = appendDemoMessage(before, message, { loadId: 'load-001' });
    const target = after.find((conversation) => conversation.loadId === 'load-001');
    expect(target?.messages.at(-1)).toEqual(message);
    expect(target?.lastMessageAt).toBe(message.createdAt);
    // Every other conversation is untouched, by reference.
    const others = after.filter((conversation) => conversation.loadId !== 'load-001');
    for (const conversation of others) {
      expect(before).toContainEqual(conversation);
    }
    // The input array itself is not mutated.
    expect(before.find((c) => c.loadId === 'load-001')?.messages).toHaveLength(1);
  });

  it('appendDemoMessage opens a new conversation when nothing matches', () => {
    const after = appendDemoMessage(demoConversations(), {
      id: 'demo-message-new',
      authorUserId: 'demo-driver',
      authorDriverId: 'driver-001',
      authorRole: 'driver',
      authorName: 'Marcus Reed',
      body: 'New question about a load with no thread yet.',
      createdAt: '2026-09-08T00:00:00.000Z',
    }, { loadId: 'load-999' });
    expect(after).toHaveLength(4);
    const created = after.find((conversation) => conversation.loadId === 'load-999');
    expect(created?.messages).toHaveLength(1);
  });

  it('produces activity rows that satisfy the real activity schema', () => {
    const parsed = operationsActivitySchema.safeParse({
      events: demoActivityEvents('load-001'),
    });
    expect(parsed.success).toBe(true);
    expect(demoActivityEvents('load-001').length).toBeGreaterThan(0);
  });

  it('answers an empty feed for a load the fixture does not know', () => {
    // Never another load's history: that is the defect this generator replaced.
    expect(demoActivityEvents('load-that-does-not-exist')).toEqual([]);
  });
});

describe('demoCodPrompt (M-41)', () => {
  it('answers the COD demo load (BC-10491) with a schema-valid, reportable prompt', () => {
    const load = demoLoads.find((candidate) => candidate.id === 'load-002');
    expect(load?.isCod).toBe(true);
    const prompt = demoCodPrompt('load-002');
    expect(codPromptResponseSchema.safeParse(prompt).success).toBe(true);
    expect(prompt.prompt.isCod).toBe(true);
    expect(prompt.prompt.maxCollectibleCents).toBe(load?.codAmountCents);
    expect(prompt.prompt.canReport).toBe(true);
  });

  it('answers an honest isCod: false prompt for a non-COD or unknown load, never a throw', () => {
    expect(() => demoCodPrompt('load-001')).not.toThrow();
    expect(demoCodPrompt('load-001').prompt.isCod).toBe(false);
    expect(() => demoCodPrompt('not-a-real-load')).not.toThrow();
    expect(demoCodPrompt('not-a-real-load').prompt.isCod).toBe(false);
    expect(
      codPromptResponseSchema.safeParse(demoCodPrompt('not-a-real-load')).success
    ).toBe(true);
  });
});
