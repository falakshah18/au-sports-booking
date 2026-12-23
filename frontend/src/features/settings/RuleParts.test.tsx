import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PillSelect, PillTime, RuleSentence } from './RuleParts';

const OPTIONS = [
  { value: '3', label: '3 months' },
  { value: '6', label: '6 months' },
];

describe('PillSelect (<ValuePill>, no "Not set yet" state since ADR-012)', () => {
  it('is a native select named by its sentence, showing the current value', () => {
    render(
      <PillSelect label="Approved access lasts" value="6" options={OPTIONS} onChange={vi.fn()} />,
    );
    const select = screen.getByRole('combobox', { name: 'Approved access lasts' });
    expect(select).toHaveDisplayValue('6 months');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      '3 months',
      '6 months',
    ]);
  });

  it('shrinks with the sentence at 200% text instead of widening the page', () => {
    render(
      <>
        <PillSelect label="Approved access lasts" value="6" options={OPTIONS} onChange={vi.fn()} />
        <PillTime label="Courts open at" value="08:00" onChange={vi.fn()} />
      </>,
    );
    const select = screen.getByRole('combobox');
    expect(select).toHaveClass('min-w-0', 'max-w-full');
    expect(select.parentElement).toHaveClass('min-w-0', 'max-w-full');
    expect(screen.getByLabelText('Courts open at')).toHaveClass('min-w-0', 'max-w-full');
  });

  it('reports the picked value as a string', () => {
    const onChange = vi.fn();
    render(
      <PillSelect label="Approved access lasts" value="6" options={OPTIONS} onChange={onChange} />,
    );
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '3' } });
    expect(onChange).toHaveBeenCalledWith('3');
  });

  it('never wears the old amber not-set look; only "changed" adds a ring', () => {
    const { rerender } = render(
      <PillSelect label="Approved access lasts" value="6" options={OPTIONS} onChange={vi.fn()} />,
    );
    const select = screen.getByRole('combobox');
    expect(select.className).not.toMatch(/amber/);
    expect(select.className).not.toMatch(/ring-gold/);
    // Only the chevron icon: no warning triangle.
    expect(select.parentElement!.querySelectorAll('svg')).toHaveLength(1);

    rerender(
      <PillSelect
        label="Approved access lasts"
        value="6"
        options={OPTIONS}
        onChange={vi.fn()}
        changed
      />,
    );
    expect(screen.getByRole('combobox').className).toMatch(/ring-gold/);
  });
});

describe('RuleSentence', () => {
  it('shows the help under the sentence and an error when there is one', () => {
    render(
      <RuleSentence help="Then everyone renews." error="Not valid.">
        <span>Approved access lasts</span>
      </RuleSentence>,
    );
    expect(screen.getByText('Then everyone renews.')).toBeInTheDocument();
    expect(screen.getByText('Not valid.')).toBeInTheDocument();
  });
});
