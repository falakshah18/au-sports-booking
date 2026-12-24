import { House } from 'lucide-react';
import { ButtonLink } from '@/components/ui';
import { ErrorPageLayout } from './ErrorPageLayout';

/**
 * Unknown paths. The tab says "Page not found" (the route's `handle`, or RouteErrorBoundary when
 * the router itself answers 404). "Home" is sign-in for a signed-out visitor.
 */
export default function NotFoundPage() {
  return (
    <ErrorPageLayout
      title="We can't find that page"
      text="The link may be old or mistyped."
      actions={
        <ButtonLink to="/" leadingIcon={House}>
          Go to the home page
        </ButtonLink>
      }
    />
  );
}
