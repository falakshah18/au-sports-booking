import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PillNumber, PillSelect, PillStepper, PillTime, RuleSentence } from './RuleParts';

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

describe('PillNumber and PillStepper', () => {
  it('PillStepper steps with +/- buttons using aria-disabled at bounds', async () => {
    const onChange = vi.fn();
    const onStep = vi.fn();
    const { rerender } = render(
      <PillStepper
        label="Each booking lasts"
        value="60"
        min={15}
        max={240}
        step={15}
        onChange={onChange}
        onStep={onStep}
      />,
    );
    const user = userEvent.setup();
    expect(screen.getByRole('spinbutton', { name: 'Each booking lasts' })).toHaveValue(60);
    await user.click(screen.getByRole('button', { name: 'Decrease Each booking lasts' }));
    await user.click(screen.getByRole('button', { name: 'Increase Each booking lasts' }));
    expect(onStep.mock.calls).toEqual([[-1], [1]]);

    rerender(
      <PillStepper
        label="Each booking lasts"
        value="15"
        min={15}
        max={240}
        step={15}
        onChange={onChange}
        onStep={onStep}
      />,
    );
    const dec = screen.getByRole('button', { name: 'Decrease Each booking lasts' });
    expect(dec).toHaveAttribute('aria-disabled', 'true');
    expect(dec).not.toBeDisabled();
    await user.click(dec);
    expect(onStep).toHaveBeenCalledTimes(2);
  });

  it('PillNumber renders a numeric spinbutton with optional placeholder', () => {
    render(
      <PillNumber
        label="Different courts per student per day"
        value=""
        placeholder="Any"
        min={1}
        max={20}
        onChange={vi.fn()}
      />,
    );
    const input = screen.getByRole('spinbutton', { name: 'Different courts per student per day' });
    expect(input).toHaveAttribute('placeholder', 'Any');
    expect(input).toHaveValue(null);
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
