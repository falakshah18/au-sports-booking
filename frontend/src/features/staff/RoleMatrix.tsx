import { CircleCheck, Minus } from 'lucide-react';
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
  return (
    <span className="inline-flex items-center gap-1.5 text-slate">
      <Minus aria-hidden="true" size={18} strokeWidth={2} />
      No
    </span>
  );
}

/**
 * "What each role can do" — the permission matrix in words (AD05).
 *
 * Raters, 22 Dec 2026: on a phone the 512 px table hid the role columns off the card's edge with
 * no cue that it scrolls. Below `sm` each role is its own short list instead; wider screens keep
 * the table.
 */
export function RoleMatrix() {
  const rows = roleMatrix();
  return (
    <Card as="section" padding="none" className="overflow-hidden" aria-labelledby="role-matrix">
      <h2 id="role-matrix" className="px-4 py-4 text-[1.0625rem] font-semibold text-ink md:px-5">
        What each role can do
      </h2>
      <div data-testid="role-matrix-phone" className="flex flex-col sm:hidden">
        {ROLE_ORDER.map((role) => (
          <section
            key={role}
            aria-labelledby={`role-matrix-${role}`}
            className="border-t border-line px-4 py-3"
          >
            <h3 id={`role-matrix-${role}`} className="mb-2">
              <StaffRoleTag role={role} />
              <span className="sr-only"> can:</span>
            </h3>
            <ul className="flex flex-col gap-2">
              {rows.map((row) => (
                <li
                  key={row.capability}
                  className="grid grid-cols-[4.75rem_minmax(0,1fr)] items-start gap-2 text-ink"
                >
                  <Cell access={row.access[role]} />
                  <span className="pt-px">{row.capability}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {/* A sideways-scrolling region must be keyboard-focusable (WCAG 2.1.1, axe scrollable-region-focusable). */}
      <div
        className="hidden overflow-x-auto sm:block"
        role="region"
        aria-label="Role permissions table, scrolls sideways"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
      >
        <table className="w-full min-w-[32rem] text-left">
          <thead className="bg-paper">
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
    </Card>
  );
}
