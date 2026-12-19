import { ChevronRight, LogOut } from 'lucide-react';
import { Link } from 'react-router';
import { useSession } from '@/auth/useSession';
import { Avatar, Button, Card, PageHeader } from '@/components/ui';
import { StaffRoleTag } from '@/features/staff/StaffRoleTag';
import {
  BOOKING_NAV,
  MORE_NAV,
  visibleNavItems,
  type StaffNavId,
  type StaffNavItem,
} from '@/layouts/staffNav';
import { isStaffRole } from '@/lib/api/types';

/** One line under each menu item (AM10). */
const DESCRIPTIONS: Partial<Record<StaffNavId, string>> = {
  history: 'Past bookings and downloads',
  staff: 'Who can use this panel',
  sports: 'Add sports and set how many courts each has',
  settings: 'Hours, limits, cancel time',
  rules: 'What everyone agrees to before booking',
  audit: 'Who changed what, and when',
  book: 'Book a court for yourself',
  mybookings: 'Your own bookings',
};

/**
 * AM10 — More: profile card, your own bookings (staff who can book, ADR-017), the "More" pages this
 * role can use (hidden otherwise), Sign out.
 */
export default function MorePage() {
  const { me, signOut } = useSession();
  const items = visibleNavItems(me, MORE_NAV);
  const booking = visibleNavItems(me, BOOKING_NAV);
  const role = me && isStaffRole(me.role) ? me.role : null;

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="More" className="lg:mb-6 max-lg:sr-only" />

      {me && (
        <Card className="mb-4 flex items-center gap-4">
          <Avatar name={me.full_name} tone="gold" size="lg" />
          <div className="min-w-0 flex-1">
            <p className="text-lg font-semibold wrap-anywhere text-ink">{me.full_name}</p>
            <p className="text-[0.9375rem] wrap-anywhere text-slate">{me.email}</p>
          </div>
          {role && <StaffRoleTag role={role} className="shrink-0" />}
        </Card>
      )}

      {booking.length > 0 && <NavCard label="Your bookings" items={booking} />}
      <NavCard label="More pages" items={items} />

      <p className="mb-2">
        <Link
          to="/privacy"
          className="inline-flex min-h-11 items-center font-semibold text-au-red underline"
        >
          How we use your data
        </Link>
      </p>

      <Button variant="secondary" fullWidth leadingIcon={LogOut} onClick={() => void signOut()}>
        Sign out
      </Button>
    </div>
  );
}

function NavCard({ label, items }: { label: string; items: StaffNavItem[] }) {
  return (
    <Card padding="none" className="mb-4 overflow-hidden">
      <nav aria-label={label}>
        <ul>
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.id} className="border-t border-line first:border-t-0">
                <Link
                  to={item.to}
                  className="flex min-h-16 items-center gap-4 px-4 py-3 transition-colors hover:bg-offwhite/60"
                >
                  <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-offwhite text-charcoal">
                    <Icon aria-hidden="true" size={24} strokeWidth={2} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-lg font-semibold text-ink">{item.label}</span>
                    {DESCRIPTIONS[item.id] && (
                      <span className="block text-[0.9375rem] text-slate">
                        {DESCRIPTIONS[item.id]}
                      </span>
                    )}
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    size={22}
                    strokeWidth={2}
                    className="text-slate"
                  />
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </Card>
  );
}
