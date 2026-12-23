import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { controlClasses, Input, Select, Textarea } from './Field';

describe('Field controls (AU Native, 21 Dec)', () => {
  it('inputs, selects and text boxes have 6px corners (rounded-au), not the old rounded-lg', () => {
    expect(controlClasses).toContain('rounded-au');
    expect(controlClasses).not.toMatch(/rounded-(lg|xl)/);
    // Native date/time inputs must shrink inside a 2-column grid (iOS Safari has a wide minimum).
    expect(controlClasses).toContain('min-w-0');
    render(
      <>
        <Input label="Name" />
        <Select label="Sport" options={[{ value: '1', label: 'Badminton' }]} />
        <Textarea label="Reason" />
      </>,
    );
    for (const control of [
      screen.getByRole('textbox', { name: 'Name' }),
      screen.getByRole('combobox', { name: 'Sport' }),
      screen.getByRole('textbox', { name: 'Reason' }),
    ]) {
      expect(control).toHaveClass('rounded-au', 'border-control', 'bg-white');
    }
  });

  it('labels are semibold ink; hints are slate and describe the control', () => {
    render(<Input label="Their Ahmedabad University email" hint="name@ahduni.edu.in" />);
    const label = screen.getByText('Their Ahmedabad University email');
    expect(label).toHaveClass('font-semibold', 'text-ink');
    expect(screen.getByText('name@ahduni.edu.in')).toHaveClass('text-slate');
    expect(screen.getByRole('textbox')).toHaveAccessibleDescription('name@ahduni.edu.in');
  });

  it('marks an optional field "(optional)" in the label, and a required one required', () => {
    render(
      <>
        <Input label="Note" required={false} />
        <Input label="Reason" required />
      </>,
    );
    expect(screen.getByRole('textbox', { name: 'Note (optional)' })).not.toBeRequired();
    expect(screen.getByRole('textbox', { name: 'Reason' })).toBeRequired();
  });

  it('a hidden label still names the control', () => {
    render(<Input label="Search" hideLabel />);
    expect(screen.getByText('Search')).toHaveClass('sr-only');
    expect(screen.getByRole('textbox', { name: 'Search' })).toBeInTheDocument();
  });

  it('a select shows its placeholder first, disabled when the field is required', () => {
    render(
      <Select
        label="Court"
        placeholder="Choose one"
        required
        options={[{ value: '1', label: 'Court 1' }]}
      />,
    );
    const placeholder = screen.getByRole('option', { name: 'Choose one' });
    expect(placeholder).toBeDisabled();
    expect(screen.getAllByRole('option')[0]).toBe(placeholder);
  });

  it('typing goes into the control; an id given is used', async () => {
    render(<Input label="Name" id="staff-name" />);
    const input = screen.getByRole('textbox', { name: 'Name' });
    expect(input).toHaveAttribute('id', 'staff-name');
    await userEvent.type(input, 'Ravi');
    expect(input).toHaveValue('Ravi');
  });
});

describe('Field error — raters, 22 Dec 2026', () => {
  it('a two-line error keeps its icon on the first line, not centred between the lines', () => {
    render(<Input label="Reason" error="Keep the reason to 120 characters or fewer." />);
    const error = screen.getByRole('alert');
    expect(error).toHaveClass('items-start');
    expect(error).not.toHaveClass('items-center');
    expect(error.querySelector('svg')).toHaveClass('mt-0.5');
  });
});
