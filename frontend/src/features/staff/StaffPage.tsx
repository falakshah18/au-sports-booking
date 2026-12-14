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
import { useSettings } from '@/lib/api/queries';
import type { StaffMember } from '@/lib/api/types';
import { AddStaffSheet } from './AddStaffSheet';
import { ChangeRoleSheet } from './ChangeRoleSheet';
import { useStaff } from './queries';
import { RoleMatrix } from './RoleMatrix';
import { StaffRoleTag } from './StaffRoleTag';

/**
 * AD05, AD06 — Staff & roles (Super admin). Staff list with role tags and "Change role",
 * "What each role can do" in words, and "Add staff member" (role picker).
 */
export default function StaffPage() {
  const { me } = useSession();
  const staff = useStaff();
  const { data: settings } = useSettings();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<StaffMember | null>(null);
  const receptionApprovesIds = settings?.id_approver_roles.includes('reception_admin') ?? true;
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

      {staff.isPending ? (
        <Skeleton className="mb-6 h-64 rounded-xl" />
      ) : staff.error ? (
        <Banner
          tone="danger"
          className="mb-6"
          title="We couldn't load the staff list"
          text={getErrorMessage(staff.error)}
          action={
            <Button size="sm" variant="secondary" onClick={() => void staff.refetch()}>
              Try again
            </Button>
          }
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
            className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1fr)_auto] gap-4 bg-offwhite px-5 py-2.5 text-sm font-semibold text-charcoal md:grid"
          >
            <span>Name</span>
            <span>Role</span>
            <span>Last active</span>
            <span className="w-28" />
          </div>
          <ul>
            {list.map((member) => {
              const name = member.full_name ?? member.email;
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
                        <span className="min-w-0 wrap-anywhere">{name}</span>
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
                      <p className="text-[0.9375rem] wrap-anywhere text-slate">{member.email}</p>
                    </div>
                  </div>
                  <div>
                    <StaffRoleTag role={member.role} />
                  </div>
                  <p className="text-[0.9375rem] text-charcoal md:text-base">
                    <span className="md:sr-only">Last active: </span>
                    {lastActiveLabel(member.last_sign_in_at)}
                  </p>
                  <button
                    type="button"
                    onClick={() => setEditing(member)}
                    aria-label={`Change role for ${name}`}
                    className="col-start-2 row-start-2 min-h-11 w-28 rounded-lg px-2 text-right font-semibold text-au-red hover:bg-au-red-tint md:col-start-auto md:row-start-auto"
                  >
                    Change role
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <RoleMatrix receptionApprovesIds={receptionApprovesIds} />

      {adding && (
        <AddStaffSheet
          receptionApprovesIds={receptionApprovesIds}
          onClose={() => setAdding(false)}
        />
      )}
      {editing && (
        <ChangeRoleSheet
          member={editing}
          receptionApprovesIds={receptionApprovesIds}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
