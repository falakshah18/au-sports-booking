import { Check, UserMinus } from 'lucide-react';
import { useRef, useState } from 'react';
import { ROLE_META } from '@/auth/roles';
import { useSession } from '@/auth/useSession';
import { Banner, Button, Sheet, useToast } from '@/components/ui';
import { isApiError } from '@/lib/api/client';
import { getErrorMessage, messageForCode } from '@/lib/api/errors';
import type { StaffMember, StaffRole } from '@/lib/api/types';
import { useSingleFlight } from '@/lib/useSingleFlight';
import { useRemoveStaff, useUpdateStaffRole } from './queries';
import { RoleCards } from './RoleCards';
import { SuperAdminConfirm } from './SuperAdminConfirm';

function errorText(error: unknown) {
  return isApiError(error, 'LAST_SUPER_ADMIN')
    ? messageForCode('LAST_SUPER_ADMIN')
    : getErrorMessage(error);
}

/** "2 upcoming bookings", "1 upcoming booking". */
function upcoming(count: number) {
  return `${count} upcoming booking${count === 1 ? '' : 's'}`;
}

/**
 * Change a staff member's role, or remove them (the last Super admin is protected by the API).
 * Admins manage Admins only: they get no role choice, just "Remove from staff".
 *
 * Raters, 22 Dec 2026: the last signed-in Super admin is not offered a demotion or removal (the
 * sheet says why; the API's 409 stays for a list that was out of date), the remove confirm says
 * how many of their upcoming bookings it cancels, and a double tap sends one request.
 */
export function ChangeRoleSheet({
  member,
  canChooseRole,
  onClose,
}: {
  member: StaffMember;
  /** Super admins only; an Admin can't grant Super admin. */
  canChooseRole: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const { me, refresh } = useSession();
  const [role, setRole] = useState<StaffRole>(member.role);
  const [confirmSuper, setConfirmSuper] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const update = useUpdateStaffRole();
  const remove = useRemoveStaff();
  const updating = useSingleFlight(update.isPending);
  const removing = useSingleFlight(remove.isPending);
  // From the tap until the change settles: a reset()/close while it is in flight would drop its
  // toast/close/error (see Edit block), and `isPending` only arrives with a later render.
  const savingRole = useRef(false);
  const removingMember = useRef(false);
  const busy = update.isPending || remove.isPending;
  const bookings = member.upcoming_bookings_count;
  /** The only signed-in Super admin: nothing here can change (business-rules.md, last SA). */
  const locked = member.is_last_super_admin && member.role === 'super_admin';
  const name = member.full_name ?? member.email;
  const firstName = member.full_name?.split(' ')[0] ?? member.email;
  const isMe = me?.id === member.id;
  const unchanged = role === member.role;

  // A close (Escape, the close button, the safe button) waits for the write already on its way.
  function close() {
    if (savingRole.current || removingMember.current || busy) return;
    onClose();
  }

  function closeSuper() {
    if (savingRole.current || update.isPending) return;
    setConfirmSuper(false);
  }

  function closeRemove() {
    if (removingMember.current || remove.isPending) return;
    setConfirmRemove(false);
  }

  function save() {
    if (unchanged || removingMember.current || remove.isPending) return;
    if (role === 'super_admin' && !confirmSuper) {
      setConfirmSuper(true);
      return;
    }
    updating.run((done) => {
      savingRole.current = true;
      update.mutate(
        { id: member.id, role },
        {
          onSuccess: () => {
            toast.show({
              tone: 'success',
              icon: Check,
              message: `${name} is now ${ROLE_META[role].label}. It applies from their next action.`,
            });
            onClose();
            if (isMe) void refresh();
          },
          onSettled: () => {
            savingRole.current = false;
            done();
            setConfirmSuper(false);
          },
        },
      );
    });
  }

  function removeMember() {
    if (savingRole.current || update.isPending) return;
    removing.run((done) => {
      removingMember.current = true;
      remove.mutate(member.id, {
        onSuccess: () => {
          const cancelled =
            bookings > 0
              ? ` ${isMe ? 'Your' : 'Their'} ${upcoming(bookings)} ${bookings === 1 ? 'was' : 'were'} cancelled.`
              : '';
          toast.show({
            tone: 'success',
            message: `${isMe ? 'You no longer have' : `${name} no longer has`} staff access.${cancelled}`,
          });
          onClose();
          if (isMe) void refresh();
        },
        onSettled: () => {
          removingMember.current = false;
          done();
          setConfirmRemove(false);
        },
      });
    });
  }

  const error = update.error ?? remove.error;

  return (
    <>
      <Sheet
        open
        onClose={close}
        size="lg"
        title={canChooseRole ? `Change role for ${name}` : name}
        description={member.full_name ? member.email : 'Not signed in yet'}
        footer={
          canChooseRole && !locked ? (
            <>
              <Button
                leadingIcon={Check}
                loading={update.isPending && !confirmSuper}
                aria-disabled={unchanged || remove.isPending || undefined}
                onClick={save}
              >
                {unchanged
                  ? `Keep as ${ROLE_META[role].label}`
                  : `Change to ${ROLE_META[role].label}`}
              </Button>
              <Button variant="secondary" disabled={busy} onClick={close}>
                Cancel
              </Button>
            </>
          ) : (
            <Button variant="secondary" disabled={busy} onClick={close}>
              Close
            </Button>
          )
        }
      >
        <div className="flex flex-col gap-5">
          {locked ? (
            <Banner
              tone="info"
              text={
                isMe
                  ? 'You are the only Super admin who has signed in, so your role stays until another Super admin signs in. Make someone else a Super admin first.'
                  : `${name} is the only Super admin who has signed in, so their role stays until another Super admin signs in. Make someone else a Super admin first.`
              }
            />
          ) : canChooseRole ? (
            <RoleCards
              name={`role-${member.id}`}
              legend="Their role"
              value={role}
              onChange={(next) => {
                if (savingRole.current || removingMember.current || busy) return;
                update.reset();
                setRole(next);
              }}
            />
          ) : (
            <p className="text-ink">
              {isMe ? 'You are an Admin.' : `${name} is an Admin.`} Only a Super admin can change
              someone&apos;s role.
            </p>
          )}
          {isMe && !unchanged && role !== 'super_admin' && (
            <Banner
              tone="warn"
              text="This is your own account. You will lose access to the Booking rules page."
            />
          )}
          {error ? <Banner tone="danger" text={errorText(error)} /> : null}
          {!locked && (
            <div className="border-t border-line pt-4">
              <Button
                variant="dangerOutline"
                size="sm"
                leadingIcon={UserMinus}
                disabled={busy}
                onClick={() => {
                  if (savingRole.current || removingMember.current || busy) return;
                  setConfirmRemove(true);
                }}
              >
                Remove from staff
              </Button>
            </div>
          )}
        </div>
      </Sheet>

      {confirmSuper && (
        <SuperAdminConfirm
          who={name}
          confirmLabel="Yes, make Super admin"
          loading={update.isPending}
          onConfirm={save}
          onCancel={closeSuper}
        />
      )}

      {confirmRemove && (
        <Sheet
          open
          onClose={closeRemove}
          role="alertdialog"
          size="sm"
          // Removing yourself is allowed (business-rules.md: an Admin may remove Admins, only the
          // last Super admin is protected), so it is said in so many words, naming you (raters,
          // 22 Dec 2026).
          title={isMe ? 'Remove yourself from staff?' : `Remove ${name} from staff?`}
          footer={
            <>
              <Button
                variant="danger"
                leadingIcon={UserMinus}
                loading={remove.isPending}
                onClick={removeMember}
              >
                {isMe ? 'Remove myself' : `Remove ${firstName}`}
              </Button>
              <Button variant="secondary" disabled={remove.isPending} onClick={closeRemove}>
                {isMe ? 'Keep my access' : 'Keep them'}
              </Button>
            </>
          }
        >
          <p className="text-ink">
            {isMe
              ? `You are removing yourself (${name}) — you'll lose staff access straight away. Only a Super admin or an Admin can add you back.`
              : `${firstName} loses access to the sports office panel straight away.`}{' '}
            {member.last_sign_in_at
              ? 'The account becomes a normal student account.'
              : 'They have not signed in yet, so the invitation is simply deleted.'}
            {bookings > 0 &&
              ` ${isMe ? 'Your' : 'Their'} ${upcoming(bookings)} will be cancelled, and ${isMe ? 'you are' : 'they are'} told by email.`}
          </p>
        </Sheet>
      )}
    </>
  );
}
