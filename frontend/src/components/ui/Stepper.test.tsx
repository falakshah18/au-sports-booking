import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';
import { Stepper } from './Stepper';

/*
 * Review of #354, round 3: the − and + buttons were natively disabled at the limits, so pressing
 * + up to the maximum (or − down to the minimum) with the keyboard took the button away under the
 * focus, and focus fell to <body>. They are now aria-disabled at the limits: still focusable,
 * announced as unavailable ("dimmed"), drawn as before, and a press does nothing.
 */

function Controlled({
  start,
  min = 1,
  max = 3,
  disabled,
  onChange,
}: {
  start: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  onChange?: (value: number) => void;
}) {
  const [value, setValue] = useState(start);
  return (
    <Stepper
      label="Courts"
      value={value}
      min={min}
      max={max}
      disabled={disabled}
      onChange={(next) => {
        onChange?.(next);
        setValue(next);
      }}
    />
  );
}

const plus = () => screen.getByRole('button', { name: 'Increase Courts' });
const minus = () => screen.getByRole('button', { name: 'Decrease Courts' });
const shown = () => screen.getByRole('group', { name: 'Courts' }).querySelector('output')!;

describe('Stepper: the limits keep keyboard focus', () => {
  it('pressing + up to the maximum keeps focus on +, which is then unavailable', async () => {
    const user = userEvent.setup();
    render(<Controlled start={2} />);
    plus().focus();

    await user.keyboard('{Enter}');

    expect(shown()).toHaveTextContent('3');
    expect(plus()).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
    expect(plus()).toHaveAttribute('aria-disabled', 'true');
    expect(plus()).not.toHaveAttribute('disabled');
  });

  it('pressing − down to the minimum keeps focus on −, which is then unavailable', async () => {
    const user = userEvent.setup();
    render(<Controlled start={2} />);
    minus().focus();

    await user.keyboard(' ');

    expect(shown()).toHaveTextContent('1');
    expect(minus()).toHaveFocus();
    expect(minus()).toHaveAttribute('aria-disabled', 'true');
  });

  it('at a limit, Enter, Space and a click do nothing', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled start={3} onChange={onChange} />);
    plus().focus();

    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    await user.click(plus());
    fireEvent.click(plus());

    expect(onChange).not.toHaveBeenCalled();
    expect(shown()).toHaveTextContent('3');
    expect(plus()).toHaveFocus();
  });

  it('names stay the same; only the button at the limit is unavailable', () => {
    render(<Controlled start={1} />);
    expect(minus()).toHaveAttribute('aria-disabled', 'true');
    expect(plus()).toHaveAttribute('aria-disabled', 'false');
    expect(minus()).toHaveAccessibleName('Decrease Courts');
    expect(plus()).toHaveAccessibleName('Increase Courts');
  });

  it('still looks unavailable at a limit (the same dimmed style as before)', () => {
    render(<Controlled start={3} />);
    expect(plus().className).toMatch(/aria-disabled:opacity-40/);
    expect(plus().className).toMatch(/aria-disabled:cursor-not-allowed/);
  });

  it('Tab still reaches a button at its limit, and moves on past it', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Controlled start={3} />
        <button type="button">After</button>
      </>,
    );
    await user.tab();
    expect(minus()).toHaveFocus();
    await user.tab();
    expect(plus()).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'After' })).toHaveFocus();
  });

  it('the whole stepper disabled (while saving): both unavailable, presses ignored, focus kept', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<Controlled start={2} onChange={onChange} />);
    plus().focus();
    rerender(<Controlled start={2} onChange={onChange} disabled />);

    expect(plus()).toHaveFocus();
    expect(plus()).toHaveAttribute('aria-disabled', 'true');
    expect(minus()).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Enter}');
    fireEvent.click(minus());
    expect(onChange).not.toHaveBeenCalled();
  });
});

/* The real Sports page (MSW mock backend): the add sheet's "Number of courts" stops at 20. */
describe('Stepper on the Sports page', () => {
  beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
  beforeEach(() => resetDb());
  afterEach(() => server.resetHandlers());
  afterAll(() => server.close());

  it('pressing + to 20 courts in the add sheet keeps focus on + inside the sheet', async () => {
    const { user } = renderApp('/admin/sports', { persona: 'super_admin' });
    await user.click(await screen.findByRole('button', { name: 'Add a sport' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a sport' });
    const up = within(dialog).getByRole('button', { name: 'Increase Number of courts' });
    up.focus();

    for (let i = 0; i < 25; i++) await user.keyboard('{Enter}');

    const group = within(dialog).getByRole('group', { name: 'Number of courts' });
    expect(group).toHaveTextContent('20');
    expect(up).toHaveFocus();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(up).toHaveAttribute('aria-disabled', 'true');
    expect(within(dialog).getByText(/Makes Court 1 to Court 20\./)).toBeVisible();
  }, 30_000);
});
