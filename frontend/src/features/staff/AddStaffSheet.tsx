import { UserPlus } from 'lucide-react';
import { useRef, useState } from 'react';
import { ROLE_META } from '@/auth/roles';
import { Banner, Button, Input, Sheet, useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage, messageForCode } from '@/lib/api/errors';
import type { StaffRole } from '@/lib/api/types';
import { AU_EMAIL_DOMAIN } from '@/lib/constants';
import { useSingleFlight } from '@/lib/useSingleFlight';
import { useAddStaff } from './queries';
import { RoleCards } from './RoleCards';
import { SuperAdminConfirm } from './SuperAdminConfirm';

/**
 * AD06 — Add staff member: AU email + a role. Admin is pre-selected (least privilege), the
 * button repeats the choice, and Super admin asks once more. An Admin can only add Admins, so
 * they see no role choice (the API refuses anything else).
 */
export function AddStaffSheet({
  onClose,
  canChooseRole,
}: {
  onClose: () => void;
  /** Only Super admins may add a Super admin. */
  canChooseRole: boolean;
}) {
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<StaffRole>('admin');
  const [tried, setTried] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const add = useAddStaff();
  const flight = useSingleFlight(add.isPending);
  // From the tap until the request settles: a reset() while it is in flight would drop its
  // toast/close/error (see Edit block), and `isPending` only arrives with a later render.
  const saving = useRef(false);
  const label = ROLE_META[role].label;
  const clean = email.trim().toLowerCase();
  const domainOk = clean.endsWith(`@${AU_EMAIL_DOMAIN}`);
  // Google signs a Workspace user in with their main address, and those cannot contain "+": a +
  // address would be a staff row nobody can ever sign in to (raters, 22 Dec 2026).
  const plusAddress = clean.split('@')[0].includes('+');

  let emailError: string | undefined;
  if (tried && !clean) emailError = 'Enter their Ahmedabad University email.';
  else if (tried && !domainOk) {
    emailError = `Use their @${AU_EMAIL_DOMAIN} email. Other Google accounts can't sign in.`;
  } else if (tried && plusAddress) {
    emailError = `Use their main @${AU_EMAIL_DOMAIN} address, without a + part: Google signs them in with that address.`;
  } else if (isApiError(add.error, 'ALREADY_STAFF')) emailError = messageForCode('ALREADY_STAFF');
  else if (isApiError(add.error, 'DOMAIN_RESTRICTED')) emailError = getErrorMessage(add.error);
  const otherError =
    add.error &&
    !isApiError(add.error, 'ALREADY_STAFF') &&
    !isApiError(add.error, 'DOMAIN_RESTRICTED')
      ? add.error
      : null;

  function submit() {
    setTried(true);
    if (!clean || !domainOk || plusAddress) return;
    if (role === 'super_admin' && !confirming) {
      setConfirming(true);
      return;
    }
    flight.run((done) => {
      saving.current = true;
      add.mutate(
        { email: clean, role },
        {
          onSuccess: () => {
            toast.show({
              tone: 'success',
              icon: UserPlus,
              message: `Added ${clean} as ${label}. They get access the first time they sign in with Google.`,
            });
            onClose();
          },
          onSettled: () => {
            saving.current = false;
            done();
            setConfirming(false);
          },
        },
      );
    });
  }

  function close() {
    if (!saving.current && !add.isPending) onClose();
  }

  return (
    <>
      <Sheet
        open
        onClose={close}
        title="Add staff member"
        size="lg"
        footer={
          <>
            <Button leadingIcon={UserPlus} loading={add.isPending && !confirming} onClick={submit}>
              Add as {label}
            </Button>
            <Button variant="secondary" disabled={add.isPending} onClick={close}>
              Cancel
            </Button>
          </>
        }
      >
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          className="flex flex-col gap-6"
        >
          <Input
            label="Their Ahmedabad University email"
            type="email"
            inputMode="email"
            autoComplete="off"
            spellCheck={false}
            placeholder={`name@${AU_EMAIL_DOMAIN}`}
            hint="They sign in with this Google account. No password to share."
            value={email}
            onChange={(e) => {
              if (!saving.current) add.reset();
              setEmail(e.target.value);
            }}
            error={emailError}
            required
          />
          {canChooseRole ? (
            <RoleCards
              name="new-staff-role"
              legend="What should they be able to do?"
              value={role}
              onChange={setRole}
            />
          ) : (
            <p className="rounded-au bg-paper px-4 py-3 text-[0.9375rem] text-ink">
              They join as an <strong>Admin</strong>: they can do everything except change the
              booking rules. Only a Super admin can add another Super admin.
            </p>
          )}
          {otherError ? <Banner tone="danger" text={getErrorMessage(otherError)} /> : null}
        </form>
      </Sheet>
      {confirming && (
        <SuperAdminConfirm
          who={clean}
          confirmLabel="Yes, add as Super admin"
          loading={add.isPending}
          onConfirm={submit}
          onCancel={() => {
            if (!saving.current && !add.isPending) setConfirming(false);
          }}
        />
      )}
    </>
  );
}
