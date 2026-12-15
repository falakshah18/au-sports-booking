import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import DevSignIn from './DevSignIn';

describe('DevSignIn', () => {
  it('sends a test:<email>:<name> token', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<DevSignIn onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText(/email/i), 'a.b@ahduni.edu.in');
    await user.type(screen.getByLabelText(/full name/i), 'Asha Bose');
    await user.click(screen.getByRole('button', { name: 'Sign in as this user' }));
    expect(onSubmit).toHaveBeenCalledWith('test:a.b@ahduni.edu.in:Asha Bose');
  });
});
