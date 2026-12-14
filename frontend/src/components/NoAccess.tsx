import { House, Lock } from 'lucide-react';
import { ButtonLink, EmptyState } from '@/components/ui';

/** Shown when a staff member opens a page their role can't use (permissions.md §6). */
export function NoAccess() {
  return (
    <EmptyState
      icon={Lock}
      headingLevel={1}
      title="You don't have access to this page"
      text="Ask a Super admin if something needs fixing."
      action={
        <ButtonLink to="/admin" variant="secondary" leadingIcon={House}>
          Go to Home
        </ButtonLink>
      }
      className="min-h-[50dvh] justify-center"
    />
  );
}
