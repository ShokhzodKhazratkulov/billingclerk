import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ChoiceChipGroup } from './form-components';

type HostProps = {
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: { checked?: boolean; disabled?: boolean };
  children?: ReactNode;
  disabled?: boolean;
};

// Render the real choice group and expose the native accessibility contract
// through host attributes. This does not simulate TalkBack or layout.
vi.mock('react-native', async () => {
  const { createElement } = await import('react');
  const host = (props: HostProps) => createElement('div', {
    'aria-label': props.accessibilityLabel, role: props.accessibilityRole,
  }, props.children);
  return {
    Alert: { alert: vi.fn() }, Modal: host, Text: host, TextInput: host, View: host,
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    useColorScheme: () => 'light',
  };
});

vi.mock('./mobile-components', async () => {
  const { createElement } = await import('react');
  return { FieldPressable: (props: HostProps) => createElement('button', {
    'aria-label': props.accessibilityLabel,
    'aria-checked': props.accessibilityState?.checked,
    'aria-disabled': props.accessibilityState?.disabled,
    disabled: props.disabled,
    role: props.accessibilityRole,
  }, props.children) };
});
vi.mock('./keyboard-safe-area', () => ({ KeyboardSafeView: () => null }));
vi.mock('@/components/symbol-view', () => ({ SymbolView: () => null }));

const options = [{ label: 'Bill customer', value: 'BILL' }, { label: 'Collect at pickup', value: 'COP' }];

describe('choice accessibility contract', () => {
  it('exposes single-choice checked state and group context', () => {
    const markup = renderToStaticMarkup(createElement(ChoiceChipGroup, {
      label: 'Payment method', multiple: false, onChange: vi.fn(), options, values: ['COP'],
    }));
    expect(markup).toContain('aria-label="Payment method" role="radiogroup"');
    expect(markup).toContain('aria-label="Payment method: Bill customer" aria-checked="false"');
    expect(markup).toContain('aria-label="Payment method: Collect at pickup" aria-checked="true"');
  });

  it('exposes pending choices as disabled while retaining their current value', () => {
    const markup = renderToStaticMarkup(createElement(ChoiceChipGroup, {
      disabled: true, label: 'Payment method', multiple: false, onChange: vi.fn(), options, values: ['COP'],
    }));
    expect(markup.match(/aria-disabled="true" disabled=""/g)).toHaveLength(2);
    expect(markup).toContain('aria-label="Payment method: Collect at pickup" aria-checked="true"');
  });

  it('preserves checkable semantics for multiple choices', () => {
    const markup = renderToStaticMarkup(createElement(ChoiceChipGroup, {
      label: 'Required evidence', onChange: vi.fn(), options, values: ['BILL', 'COP'],
    }));
    expect(markup.match(/aria-checked="true"/g)).toHaveLength(2);
    expect(markup.match(/role="checkbox"/g)).toHaveLength(2);
    expect(markup).not.toContain('role="radiogroup"');
  });
});
