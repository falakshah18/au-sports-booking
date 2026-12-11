import { Check, UserMinus } from 'lucide-react';
import { useState } from 'react';
import { ROLE_META } from '@/auth/roles';
import { useSession } from '@/auth/useSession';
import { Banner, Button, Sheet, useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage, messageForCode } from '@/lib/api/errors';
import type { StaffMember, StaffRole } from '@/lib/api/types';
import { useRemoveStaff, useUpdateStaffRole } from './queries';
import { RoleCards } from './RoleCards';
import { SuperAdminConfirm } from './SuperAdminConfirm';

function errorText(error: unknown) {
  return isApiError(error, 'LAST_SUPER_ADMIN')
    ? messageForCode('LAST_SUPER_ADMIN')
    : getErrorMessage(error);
}

/** Change a staff member's role, or remove them (the last Super admin is protected by the API). */
export function ChangeRoleSheet({
  member,
  receptionApprovesIds,
  onClose,
}: {
  member: StaffMember;
  receptionApprovesIds: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const { me, refresh } = useSession();
  const [role, setRole] = useState<StaffRole>(member.role);
  const [confirmSuper, setConfirmSuper] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const update = useUpdateStaffRole();
  const remove = useRemoveStaff();
  const name = member.full_name ?? member.email;
  const firstName = member.full_name?.split(' ')[0] ?? member.email;
  const isMe = me?.id === member.id;
  const unchanged = role === member.role;

  function save() {
    if (unchanged) return;
    if (role === 'super_admin' && !confirmSuper) {
      setConfirmSuper(true);
      return;
    }
    update.mutate(
      { id: member.id, role },
      {
        onSuccess: () => {
          toast.show({
            tone: 'success',
            icon: Check,
            message: `${name} is now ${ROLE_META[role].label}. It applies from their next click.`,
          });
          onClose();
          if (isMe) void refresh();
        },
        onSettled: () => setConfirmSuper(false),
      },
    );
  }

  function removeMember() {
    remove.mutate(member.id, {
      onSuccess: () => {
        toast.show({ tone: 'success', message: `${name} no longer has staff access.` });
        onClose();
        if (isMe) void refresh();
      },
      onSettled: () => setConfirmRemove(false),
    });
  }

  const error = update.error ?? remove.error;

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        size="lg"
        title={`Change role for ${name}`}
        description={member.full_name ? member.email : 'Not signed in yet'}
        footer={
          <>
            <Button
              leadingIcon={Check}
              loading={update.isPending && !confirmSuper}
              aria-disabled={unchanged || undefined}
              onClick={save}
            >
              {unchanged
                ? `Keep as ${ROLE_META[role].label}`
                : `Change to ${ROLE_META[role].label}`}
            </Button>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-5">
          <RoleCards
            name={`role-${member.id}`}
            legend="Their role"
            value={role}
            onChange={(next) => {
              update.reset();
              setRole(next);
            }}
            receptionApprovesIds={receptionApprovesIds}
          />
          {isMe && !unchanged && role !== 'super_admin' && (
            <Banner
              tone="warn"
              text="This is your own account. You will lose access to Staff & roles and the other Super admin pages."
            />
          )}
          {error ? <Banner tone="danger" text={errorText(error)} /> : null}
          <div className="border-t border-line pt-4">
            <Button
              variant="dangerOutline"
              size="sm"
              leadingIcon={UserMinus}
              onClick={() => setConfirmRemove(true)}
            >
              Remove from staff
            </Button>
          </div>
        </div>
      </Sheet>

      {confirmSuper && (
        <SuperAdminConfirm
          who={name}
          confirmLabel="Yes, make Super admin"
          loading={update.isPending}
          onConfirm={save}
          onCancel={() => setConfirmSuper(false)}
        />
      )}

      {confirmRemove && (
        <Sheet
          open
          onClose={() => setConfirmRemove(false)}
          role="alertdialog"
          size="sm"
          title={`Remove ${name} from staff?`}
          footer={
            <>
              <Button
                variant="danger"
                leadingIcon={UserMinus}
                loading={remove.isPending}
                onClick={removeMember}
              >
                Remove {firstName}
              </Button>
              <Button variant="secondary" onClick={() => setConfirmRemove(false)}>
                Keep them
              </Button>
            </>
          }
        >
          <p className="text-ink">
            {isMe
              ? 'You will lose access to the sports office panel straight away.'
              : `${firstName} loses access to the sports office panel straight away.`}{' '}
            {member.last_sign_in_at
              ? 'The account becomes a normal student account.'
              : 'They have not signed in yet, so the invitation is simply deleted.'}
          </p>
        </Sheet>
      )}
    </>
  );
}
