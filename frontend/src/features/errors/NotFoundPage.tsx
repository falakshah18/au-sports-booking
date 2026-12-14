import { House, SearchX } from 'lucide-react';
import { ButtonLink, EmptyState } from '@/components/ui';

export default function NotFoundPage() {
  return (
    <main id="main" className="flex min-h-dvh items-center justify-center px-4">
      <EmptyState
        icon={SearchX}
        headingLevel={1}
        title="We can't find that page"
        text="The link may be old or mistyped. Go back to your home page to carry on."
        action={
          <ButtonLink to="/" leadingIcon={House}>
            Go to home
          </ButtonLink>
        }
      />
    </main>
  );
}
