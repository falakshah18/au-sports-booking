import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import DevSignIn from './DevSignIn';

describe('DevSignIn', () => {
  it('is headed "Developer sign-in", the marker CI greps the production build for', () => {
    render(<DevSignIn onSubmit={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Developer sign-in' })).toBeInTheDocument();
    expect(screen.getByRole('form', { name: 'Developer sign-in' })).toBeInTheDocument();
  });

  it('sends a test:<email>:<name> token', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<DevSignIn onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText(/email/i), 'a.b@ahduni.edu.in');
    await user.type(screen.getByLabelText(/full name/i), 'Asha Bose');
    await user.click(screen.getByRole('button', { name: 'Sign in as this user' }));
    expect(onSubmit).toHaveBeenCalledWith('test:a.b@ahduni.edu.in:Asha Bose');
  });

  it('trims both fields and keeps colons, accents and emoji in the name', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<DevSignIn onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText(/email/i), '  A.B@ahduni.edu.in ');
    await user.type(screen.getByLabelText(/full name/i), ' Ānanya: the 2nd 😀  ');
    await user.click(screen.getByRole('button', { name: 'Sign in as this user' }));
    expect(onSubmit).toHaveBeenCalledWith('test:A.B@ahduni.edu.in:Ānanya: the 2nd 😀');
  });

  it('cannot be submitted again while a sign-in is in flight', () => {
    render(<DevSignIn disabled onSubmit={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Sign in as this user' })).toBeDisabled();
  });
});
