import { describe, expect, it } from 'vitest';
import { conversationTitle } from './conversation-title-contract';

describe('conversationTitle', () => {
  it('titles a load-linked conversation by the load number', () => {
    expect(
      conversationTitle({ driverName: 'Marcus Reed', loadNumber: 'BC-10482' })
    ).toBe('BC-10482');
  });

  it('falls back to the counterparty name with no load', () => {
    expect(conversationTitle({ driverName: 'Marcus Reed', loadNumber: null })).toBe(
      'Marcus Reed'
    );
  });

  it('reads "Conversation" while the thread has not loaded yet', () => {
    expect(conversationTitle(null)).toBe('Conversation');
  });
});
