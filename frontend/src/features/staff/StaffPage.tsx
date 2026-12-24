import { UserPlus, Users } from 'lucide-react';
import { useState } from 'react';
import { useSession } from '@/auth/useSession';
import {
  Avatar,
  Banner,
  Button,
  Card,
  EmptyState,
  PageHeader,
  Skeleton,
  Tag,
} from '@/components/ui';
import { lastActiveLabel } from '@/features/history/dates';
import { getErrorMessage } from '@/lib/api/errors';
import type { StaffMember } from '@/lib/api/types';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import { AddStaffSheet } from './AddStaffSheet';
import { ChangeRoleSheet } from './ChangeRoleSheet';
import { useStaff } from './queries';
import { RoleMatrix } from './RoleMatrix';
import { StaffRoleTag } from './StaffRoleTag';

/**
 * AD05, AD06 — Staff & roles. Staff list with role tags and "Change role", "What each role can
 * do" in words, and "Add staff member". Super admins manage everyone; Admins add and remove
 * Admins only (the API enforces it), so Super admin rows have no button for them.
 */
export default function StaffPage() {
  const { me } = useSession();
  const staff = useStaff();
  // Before the skeleton: a load-error notice stays while its "Try again" runs (round 3).
  const staffLoad = useLoadFailure(staff);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<StaffMember | null>(null);
  const isSuperAdmin = me?.role === 'super_admin';
  const list = staff.data ?? [];

  return (
    <div>
      <PageHeader
        title="Staff & roles"
        subtitle="Who can use the sports office panel, and what each person can do."
        actions={
          <Button leadingIcon={UserPlus} onClick={() => setAdding(true)}>
            Add staff member
          </Button>
        }
      />

      {staff.isPending && !staffLoad.failed ? (
        <Skeleton className="mb-6 h-64 rounded-au" />
      ) : staffLoad.failed ? (
        <Banner
          tone="danger"
          className="mb-6"
          title="We couldn't load the staff list"
          text={getErrorMessage(staffLoad.error)}
          action={<TryAgainButton retry={staffLoad} failedText="Still couldn't load." />}
        />
      ) : list.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No staff yet"
          text="Add the people who run the sports office."
        />
      ) : (
        <Card as="section" padding="none" className="mb-6 overflow-hidden" aria-label="Staff list">
          <div
            aria-hidden="true"
            className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1fr)_auto] gap-4 bg-paper px-5 py-2.5 text-sm font-semibold text-charcoal md:grid"
          >
            <span>Name</span>
            <span>Role</span>
            <span>Last active</span>
            <span className="w-28" />
          </div>
          <ul>
            {list.map((member) => {
              const name = member.full_name ?? member.email;
              // An invite not signed in yet has no name: its email is the name, said once.
              const named = Boolean(member.full_name);
              const isMe = me?.id === member.id;
              return (
                <li
                  key={member.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-t border-line px-4 py-3 first:border-t-0 md:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1fr)_auto] md:px-5"
                >
                  <div className="col-span-2 flex min-w-0 items-center gap-3 md:col-span-1">
                    <Avatar name={member.full_name ?? member.email} tone="gold" />
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 font-semibold text-ink">
                        {/* An email is cut short (with the whole address on hover), never broken
                            mid-word ("…ahduni.edu.i / n"; raters, 22 Dec 2026). */}
                        <span
                          className={
                            named ? 'min-w-0 wrap-anywhere' : 'max-w-full min-w-0 truncate'
                          }
                          title={named ? undefined : name}
                        >
                          {name}
                        </span>
                        {member.pending_first_sign_in && (
                          <Tag size="sm" tone="amber">
                            Not signed in yet
                          </Tag>
                        )}
                        {isMe && (
                          <Tag size="sm" tone="neutral">
                            You
                          </Tag>
                        )}
                      </p>
                      {named && (
                        <p className="truncate text-[0.9375rem] text-slate" title={member.email}>
                          {member.email}
                        </p>
                      )}
                    </div>
                  </div>
                  <div>
                    <StaffRoleTag role={member.role} />
                  </div>
                  <p className="text-[0.9375rem] text-charcoal md:text-base">
                    <span className="md:sr-only">Last active: </span>
                    {lastActiveLabel(member.last_sign_in_at)}
                  </p>
                  {isSuperAdmin || member.role === 'admin' ? (
                    <button
                      type="button"
                      onClick={() => setEditing(member)}
                      aria-label={`${isSuperAdmin ? 'Change role for' : 'Manage'} ${name}`}
                      className="col-start-2 row-start-2 -mr-2 min-h-11 w-28 justify-self-end rounded-au px-2 text-right font-semibold text-au-red hover:bg-au-red-tint md:col-start-auto md:row-start-auto"
                    >
                      {isSuperAdmin ? 'Change role' : 'Manage'}
                    </button>
                  ) : (
                    <span className="w-28" aria-hidden="true" />
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <RoleMatrix />

      {adding && <AddStaffSheet canChooseRole={isSuperAdmin} onClose={() => setAdding(false)} />}
      {editing && (
        <ChangeRoleSheet
          member={editing}
          canChooseRole={isSuperAdmin}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
