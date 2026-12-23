import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Segmented, type SegmentedProps } from './Segmented';

type Tab = 'upcoming' | 'past';
const OPTIONS = [
  { value: 'upcoming', label: 'Upcoming', count: 2 },
  { value: 'past', label: 'Past', count: 0 },
] as const;

function Controlled(props: Partial<SegmentedProps<Tab>>) {
  const [value, setValue] = useState<Tab>('upcoming');
  return (
    <Segmented<Tab>
      options={OPTIONS}
      value={value}
      onChange={setValue}
      label="Show bookings"
      {...props}
    />
  );
}

/** The <label> around a radio (the visible segment). */
const segment = (name: RegExp | string) => screen.getByRole('radio', { name }).closest('label')!;

describe('Segmented', () => {
  it.each(['pill', 'tabs', 'chips'] as const)(
    '%s: a named radio group; arrow keys and clicks change the choice',
    async (variant) => {
      const user = userEvent.setup();
      render(<Controlled variant={variant} />);
      expect(screen.getByRole('group', { name: 'Show bookings' })).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: /Upcoming/ })).toBeChecked();
      await user.click(screen.getByRole('radio', { name: /Past/ }));
      expect(screen.getByRole('radio', { name: /Past/ })).toBeChecked();
      await user.keyboard('{ArrowLeft}');
      expect(screen.getByRole('radio', { name: /Upcoming/ })).toBeChecked();
    },
  );

  it('chips: the chosen chip is ink-filled; the others are slate on white', () => {
    render(<Controlled variant="chips" />);
    expect(segment(/Upcoming/)).toHaveClass('bg-ink', 'text-white');
    expect(segment(/Past/)).not.toHaveClass('bg-ink');
    expect(segment(/Past/)).toHaveClass('text-slate');
    expect(segment(/Upcoming/).className).not.toMatch(/au-red/);
    expect(segment(/Upcoming/).parentElement).toHaveClass('bg-white', 'border-line', 'rounded-au');
  });

  it.each(['chips', 'tabs'] as const)(
    '%s: a count reads as its own word ("Upcoming 2"), a 0 included',
    (variant) => {
      render(<Controlled variant={variant} />);
      expect(screen.getByRole('radio', { name: 'Upcoming 2' })).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: 'Past 0' })).toBeInTheDocument();
    },
  );

  it('tabs: the chosen tab is AU Red with an underline', () => {
    render(<Controlled variant="tabs" />);
    expect(segment(/Upcoming/)).toHaveClass('text-au-red', 'font-semibold');
    expect(segment(/Past/)).not.toHaveClass('text-au-red');
  });

  it('pill (staff default): the chosen segment is white on the off-white track', () => {
    render(<Controlled />);
    expect(segment(/Upcoming/)).toHaveClass('bg-white');
    expect(segment(/Upcoming/).parentElement).toHaveClass('bg-offwhite');
  });

  it('pill labels shrink and wrap instead of forcing horizontal overflow', () => {
    render(<Controlled fullWidth />);
    for (const label of [segment(/Upcoming/), segment(/Past/)]) {
      expect(label).toHaveClass('min-w-0', 'flex-1');
      expect(label.className).not.toMatch(/whitespace-nowrap/);
    }
  });

  it('only calls onChange for a real change, with the option value', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Segmented<Tab>
        options={OPTIONS}
        value="upcoming"
        onChange={onChange}
        label="Show bookings"
        variant="chips"
      />,
    );
    await user.click(screen.getByRole('radio', { name: /Upcoming/ }));
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole('radio', { name: /Past/ }));
    expect(onChange).toHaveBeenCalledWith('past');
  });

  it('two groups on one page keep separate radio names', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Controlled label="First" />
        <Controlled label="Second" />
      </>,
    );
    const [firstPast] = screen.getAllByRole('radio', { name: /Past/ });
    await user.click(firstPast);
    const radios = screen.getAllByRole('radio', { name: /Upcoming/ });
    expect(radios[0]).not.toBeChecked();
    expect(radios[1]).toBeChecked();
  });
});
