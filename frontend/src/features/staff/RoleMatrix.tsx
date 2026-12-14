import { CircleCheck, Eye, KeyRound, Minus } from 'lucide-react';
import { Card } from '@/components/ui';
import { ROLE_ORDER, roleMatrix, type Access } from './roleCopy';
import { StaffRoleTag } from './StaffRoleTag';

function Cell({ access }: { access: Access }) {
  if (access === 'can') {
    return (
      <span className="inline-flex items-center gap-1.5 font-semibold text-green">
        <CircleCheck aria-hidden="true" size={18} strokeWidth={2} />
        Can do
      </span>
    );
  }
  if (access === 'see') {
    return (
      <span className="inline-flex items-center gap-1.5 text-slate">
        <Eye aria-hidden="true" size={18} strokeWidth={2} />
        Can see only
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-slate">
      <Minus aria-hidden="true" size={18} strokeWidth={2} />
      No
    </span>
  );
}

/** "What each role can do" — the permission matrix in words (AD05). */
export function RoleMatrix({ receptionApprovesIds }: { receptionApprovesIds: boolean }) {
  const rows = roleMatrix(receptionApprovesIds);
  return (
    <Card as="section" padding="none" className="overflow-hidden" aria-labelledby="role-matrix">
      <h2
        id="role-matrix"
        className="flex items-center gap-2 px-4 py-4 text-lg font-bold text-ink md:px-5"
      >
        <KeyRound aria-hidden="true" size={20} strokeWidth={2} className="text-charcoal" />
        What each role can do
      </h2>
      {/* A sideways-scrolling region must be keyboard-focusable (WCAG 2.1.1, axe scrollable-region-focusable). */}
      <div
        className="overflow-x-auto"
        role="region"
        aria-label="Role permissions table, scrolls sideways"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
      >
        <table className="w-full min-w-[40rem] text-left">
          <thead className="bg-offwhite">
            <tr>
              <th scope="col" className="px-4 py-2.5 md:px-5">
                <span className="sr-only">Task</span>
              </th>
              {ROLE_ORDER.map((role) => (
                <th key={role} scope="col" className="px-3 py-2.5">
                  <StaffRoleTag role={role} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.capability} className="border-t border-line">
                <th scope="row" className="px-4 py-3 font-normal text-ink md:px-5">
                  {row.capability}
                </th>
                {ROLE_ORDER.map((role) => (
                  <td key={role} className="px-3 py-3">
                    <Cell access={row.access[role]} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!receptionApprovesIds && (
        <p className="border-t border-line px-4 py-3 text-[0.9375rem] text-slate md:px-5">
          Reception admins don&apos;t approve IDs right now — you can change that in Booking rules.
        </p>
      )}
    </Card>
  );
}
