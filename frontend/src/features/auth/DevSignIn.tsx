import { useState, type FormEvent } from 'react';
import { Button, Input } from '@/components/ui';

/**
 * Developer / E2E sign-in under Google's button (dev server with `VITE_DEV_LOGIN=true` only).
 * Sends `test:<email>:<Full Name>` as the id token; the API accepts that only with
 * `AUTH_TEST_MODE=true` (development / test). Never part of a production build.
 */
export default function DevSignIn({
  disabled,
  onSubmit,
}: {
  disabled?: boolean;
  onSubmit: (token: string) => void;
}) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    onSubmit(`test:${email.trim()}:${name.trim()}`);
  }

  return (
    <form
      onSubmit={handleSubmit}
      aria-label="Developer sign-in"
      className="mt-6 flex flex-col gap-3 border-t border-dashed border-control pt-4"
    >
      <h2 className="text-sm font-bold tracking-wider text-slate uppercase">Developer sign-in</h2>
      <Input
        label="Email"
        type="email"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="aarav.p@ahduni.edu.in"
      />
      <Input
        label="Full name"
        required
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Aarav Patel"
      />
      <Button type="submit" variant="secondary" disabled={disabled}>
        Sign in as this user
      </Button>
    </form>
  );
}
