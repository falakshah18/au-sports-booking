import { RefreshCw, TriangleAlert } from 'lucide-react';
import { Button, EmptyState } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';

export interface FullPageErrorProps {
  title?: string;
  error?: unknown;
  onRetry?: () => void;
}

/** Whole-page error with a retry button (e.g. `GET /me` failed because the server is down). */
export function FullPageError({
  title = "We couldn't load this page",
  error,
  onRetry,
}: FullPageErrorProps) {
  return (
    <div className="flex min-h-[60dvh] items-center justify-center">
      <EmptyState
        icon={TriangleAlert}
        title={title}
        text={error ? getErrorMessage(error) : 'Please try again in a moment.'}
        action={
          onRetry && (
            <Button variant="secondary" leadingIcon={RefreshCw} onClick={onRetry}>
              Try again
            </Button>
          )
        }
      />
    </div>
  );
}
