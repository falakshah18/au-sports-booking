import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { initialDraft, type BlockRules } from './blockModel';
import { WhenFields } from './WhenFields';

/*
 * F-10 (QA 25 Dec 2026): Block courts' own time and date fields showed no focus ring on some parts
 * (Chromium's AM/PM). The ring is on `:focus-within` now, as checked in a real browser by
 * e2e/super-admin-native-fields.spec.ts; this keeps the classes on every field.
 */
const RULES: BlockRules = {
  today: '2026-12-25',
  maxSeriesDays: 183,
  granularity: 15,
  opening: '08:00',
  closing: '21:00',
};

const RING = [
  'focus-within:outline-3',
  'focus-within:outline-offset-2',
  'focus-within:outline-blue',
  'focus-within:outline-solid',
];

describe.each(['panel', 'wizard'] as const)('WhenFields (%s): the focus ring', (variant) => {
  it('is on Starts, Ends, First day and Until', () => {
    const draft = { ...initialDraft(RULES, '2026-12-25T08:50:00Z'), repeat: true };
    render(
      <WhenFields draft={draft} onChange={vi.fn()} rules={RULES} errors={{}} variant={variant} />,
    );
    for (const label of ['Starts', 'Ends', /^First day/, /^Until/]) {
      const field = screen.getByLabelText(label);
      expect(field).toHaveClass(...RING);
    }
  });
});
