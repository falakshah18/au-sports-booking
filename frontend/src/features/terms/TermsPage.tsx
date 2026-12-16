import { useMutation } from '@tanstack/react-query';
import { Check, FileText } from 'lucide-react';
import { useId, useState } from 'react';
import { useSession } from '@/auth/useSession';
import { Banner, Button, Checkbox } from '@/components/ui';
import { acceptTerms, getErrorMessage } from '@/lib/api';
import { ActionBar } from '@/features/onboarding/ActionBar';
import { StatusHero } from '@/features/onboarding/StatusHero';
import { termsParagraphs } from './terms';

/**
 * Terms and conditions, shown every time a student's ID is approved or renewed (Dec 14 feedback).
 * The text is written by a Super admin on the Booking rules page. Booking stays closed until the
 * student accepts; the server enforces it too (403 TERMS_NOT_ACCEPTED).
 */
export default function TermsPage() {
  const { me, refresh } = useSession();
  const [agreed, setAgreed] = useState(false);
  const [showTickError, setShowTickError] = useState(false);
  const textId = useId();
  const accept = useMutation({
    mutationFn: acceptTerms,
    // The new /me no longer asks for the terms, so the guard moves the student on to /book.
    onSuccess: () => refresh(),
  });
  if (!me) return null;
  const paragraphs = termsParagraphs(me.settings.terms_text);

  function submit() {
    if (!agreed) {
      setShowTickError(true);
      return;
    }
    accept.mutate();
  }

  return (
    <div>
      <StatusHero icon={FileText} tone="neutral" title="Before you book">
        Your student ID is approved. Please read the sports office&apos;s terms and conditions. You
        see them each time your ID is approved or renewed.
      </StatusHero>

      <section
        id={textId}
        aria-label="Terms and conditions"
        // Focusable so keyboard users can scroll a long text (WCAG 2.1.1).
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        className="mt-6 max-h-[50vh] overflow-y-auto rounded-xl border border-line bg-white p-4 text-[0.9375rem] leading-relaxed text-charcoal md:text-base"
      >
        <h2 className="mb-3 text-lg font-bold text-ink">Terms and conditions</h2>
        {paragraphs.length > 0 ? (
          <div className="flex flex-col gap-3">
            {paragraphs.map((paragraph, index) => (
              <p key={index} className="whitespace-pre-line">
                {paragraph}
              </p>
            ))}
          </div>
        ) : (
          <p className="text-slate">The sports office hasn&apos;t added any terms yet.</p>
        )}
      </section>

      <Checkbox
        className="mt-4"
        checked={agreed}
        aria-describedby={textId}
        onChange={(event) => {
          setAgreed(event.target.checked);
          if (event.target.checked) setShowTickError(false);
        }}
        label="I have read and agree to the terms and conditions"
        error={showTickError ? 'Tick the box to accept the terms.' : undefined}
      />

      {accept.isError && (
        <Banner tone="danger" className="mt-4" text={getErrorMessage(accept.error)} />
      )}

      <ActionBar>
        <Button fullWidth leadingIcon={Check} loading={accept.isPending} onClick={submit}>
          Accept and continue
        </Button>
      </ActionBar>
    </div>
  );
}
