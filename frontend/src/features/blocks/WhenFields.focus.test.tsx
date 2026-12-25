import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { initialDraft, type BlockRules } from './blockModel';
import { WhenFields } from './WhenFields';

/*
 * F-10 (QA 25 Dec 2026): Block courts' own time and date fields showed no focus ring on some parts
 * (Chromium's AM/PM). The ring is on `:focus-within`, from one rule in index.css for every native
 * date and time field (src/styles/nativeFieldFocus.test.ts), as checked in a real browser by
 * e2e/super-admin-native-fields.spec.ts. This keeps every field here a native one that the rule
 * covers, with no ring of its own.
 */
const RULES: BlockRules = {
  today: '2026-12-25',
  maxSeriesDays: 183,
  granularity: 15,
  opening: '08:00',
  closing: '21:00',
};

const NATIVE = { Starts: 'time', Ends: 'time', 'First day': 'date', Until: 'date' } as const;

describe.each(['panel', 'wizard'] as const)('WhenFields (%s): the focus ring', (variant) => {
  it('is on Starts, Ends, First day and Until', () => {
    const draft = { ...initialDraft(RULES, '2026-12-25T08:50:00Z'), repeat: true };
    render(
      <WhenFields draft={draft} onChange={vi.fn()} rules={RULES} errors={{}} variant={variant} />,
    );
    for (const [label, type] of Object.entries(NATIVE)) {
      const field = screen.getByLabelText(new RegExp(`^${label}`));
      expect(field).toHaveAttribute('type', type);
      expect(field.className).not.toMatch(/focus-within:|outline-(none|hidden|0)\b/);
    }
  });
});
