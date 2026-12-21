import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { ErrorSummary } from './ErrorSummary';

const errors = [
  { id: 'program', message: 'Choose your programme' },
  { id: 'year', message: 'Choose the year you joined Ahmedabad University' },
];

describe('ErrorSummary', () => {
  it('renders nothing without errors', () => {
    const { container } = render(<ErrorSummary errors={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('is a labelled alert region listing each error as a link', () => {
    render(<ErrorSummary errors={errors} />);
    const region = screen.getByRole('alert');
    const heading = screen.getByRole('heading', { name: 'There is a problem' });
    expect(region).toHaveAttribute('aria-labelledby', heading.id);
    expect(region).toHaveAttribute('tabindex', '-1');
    const links = screen.getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual(errors.map((e) => e.message));
    expect(links[0]).toHaveAttribute('href', '#program');
  });

  it('takes focus when focusSignal increases, not on first render with 0', () => {
    const { rerender } = render(<ErrorSummary errors={errors} focusSignal={0} />);
    expect(screen.getByRole('alert')).not.toHaveFocus();
    rerender(<ErrorSummary errors={errors} focusSignal={1} />);
    expect(screen.getByRole('alert')).toHaveFocus();
  });

  it('a link focuses its field and does not change the URL hash', async () => {
    const user = userEvent.setup();
    render(
      <>
        <ErrorSummary errors={errors} />
        <input id="program" aria-label="Programme" />
        <input id="year" aria-label="Year" />
      </>,
    );
    await user.click(
      screen.getByRole('link', { name: 'Choose the year you joined Ahmedabad University' }),
    );
    expect(screen.getByLabelText('Year')).toHaveFocus();
    expect(window.location.hash).toBe('');
  });

  it('keeps focus on the summary while the list changes under it', () => {
    function Harness() {
      const [list, setList] = useState(errors);
      return (
        <>
          <button onClick={() => setList(list.slice(1))}>fix</button>
          <ErrorSummary errors={list} focusSignal={1} />
        </>
      );
    }
    render(<Harness />);
    const region = screen.getByRole('alert');
    expect(region).toHaveFocus();
    act(() => screen.getByText('fix').click());
    // same element stays mounted and focused
    expect(screen.getByRole('alert')).toBe(region);
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('shows HTML in a message as plain text', () => {
    const evil = '<img src=x onerror=alert(1)><b>bold</b>';
    const { container } = render(<ErrorSummary errors={[{ id: 'a', message: evil }]} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByRole('link').textContent).toBe(evil);
  });

  it('wraps very long messages instead of overflowing', () => {
    const long = 'x'.repeat(5000);
    render(<ErrorSummary errors={[{ id: 'a', message: long }]} />);
    const link = screen.getByRole('link');
    expect(link.textContent).toHaveLength(5000);
    expect(link.className).toContain('wrap-anywhere');
  });

  it('handles field ids with quotes, brackets, spaces and colons', async () => {
    const user = userEvent.setup();
    const odd = ['a.b', 'c[0]', 'd"e', "f'g", 'h i', ':r1:', '#x'];
    render(
      <>
        <ErrorSummary errors={odd.map((id) => ({ id, message: `err ${id}` }))} />
        {odd.map((id) => (
          <input key={id} id={id} aria-label={`field ${id}`} />
        ))}
      </>,
    );
    for (const id of odd) {
      await user.click(screen.getByRole('link', { name: `err ${id}` }));
      expect(screen.getByLabelText(`field ${id}`)).toHaveFocus();
    }
  });

  it('does nothing harmful when the field has unmounted', async () => {
    const user = userEvent.setup();
    render(<ErrorSummary errors={[{ id: 'gone', message: 'Fix this' }]} />);
    await user.click(screen.getByRole('link', { name: 'Fix this' }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('keys by id so duplicate messages both render', () => {
    render(
      <ErrorSummary
        errors={[
          { id: 'a', message: 'Same' },
          { id: 'b', message: 'Same' },
        ]}
      />,
    );
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });
});
