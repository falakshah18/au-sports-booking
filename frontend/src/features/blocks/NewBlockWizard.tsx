import { ArrowLeft, ArrowRight, Ban, CalendarDays, Clock, MapPin, Repeat } from 'lucide-react';
import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Banner,
  Button,
  ErrorSummary,
  IconButton,
  Input,
  ProgressBar,
  useFocusTrap,
} from '@/components/ui';
import type { Sport } from '@/lib/api/types';
import { formatDate } from '@/lib/time';
import {
  blockErrorText,
  compactHhmmRange,
  longShortDate,
  reasonCounter,
  weekdaysPhrase,
  type BlockRules,
} from './blockModel';
import { ClashSummary } from './ClashSummary';
import { CourtPicker } from './CourtPicker';
import { useNewBlock, type NewBlockDraftStore } from './useNewBlock';
import { whenErrorItems } from './whenErrors';
import { WhenFields } from './WhenFields';

export interface NewBlockWizardProps {
  sports: Sport[];
  rules: BlockRules;
  venueName: (venueId: number) => string;
  venueShortName: (venueId: number) => string;
  onClose: () => void;
  /** True while the save is in flight so Escape/Back won't leave the screen mid-request. */
  savingRef?: MutableRefObject<boolean>;
  /** The page's copy of the draft (kept when the screen turns and the panel takes over). */
  store?: NewBlockDraftStore;
}

type Step = 1 | 2 | 3;

/**
 * Mobile "New block" (AM07–AM09): one question per step — courts → when → reason & check —
 * full screen with its own app bar, a progress bar and the button at the bottom.
 */
export function NewBlockWizard(props: NewBlockWizardProps) {
  if (typeof document === 'undefined') return null;
  return createPortal(<Wizard {...props} />, document.body);
}

function Wizard({
  sports,
  rules,
  venueName,
  venueShortName,
  onClose,
  savingRef,
  store,
}: NewBlockWizardProps) {
  const block = useNewBlock(rules, onClose, store);
  const [step, setStep] = useState<Step>(1);
  const [tried, setTried] = useState<Record<Step, boolean>>({ 1: false, 2: false, 3: false });
  const [failedNext, setFailedNext] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!savingRef) return;
    savingRef.current = block.saving;
    return () => {
      savingRef.current = false;
    };
  }, [block.saving, savingRef]);

  useFocusTrap(containerRef, {
    onEscape: () => {
      if (!savingRef?.current && !block.saving) onClose();
    },
    initialFocusRef: headingRef,
  });

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const { draft, errors } = block;
  const courtNames = draft.venueIds.map(venueShortName);
  const courtsText =
    courtNames.length === 0
      ? 'these courts'
      : courtNames.length === 1
        ? courtNames[0]
        : `${courtNames.length} courts`;

  function next() {
    setTried((t) => ({ ...t, [step]: true }));
    if (step === 1 && !errors.courts) setStep(2);
    if (step === 2) {
      if (whenErrorItems(errors).length === 0) setStep(3);
      else setFailedNext((n) => n + 1);
    }
    if (step === 3 && block.submit() && savingRef) savingRef.current = true;
  }

  function back() {
    if (savingRef?.current || block.saving) return;
    if (step === 1) onClose();
    else setStep((s) => (s - 1) as Step);
  }

  const headings: Record<Step, string> = {
    1: 'Which courts should be closed?',
    2: `When should ${courtsText} be closed?`,
    3: 'Check and confirm',
  };

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label="New block"
      className="fixed inset-0 z-40 flex flex-col bg-canvas"
    >
      {/* Safe areas: an iPhone held sideways puts the notch over the edges (raters, SA-IPH-01). */}
      {/* At least 56 px, taller with large text, like the other app bars (F-06): at 200% text
          "New block" takes two lines and the back button 88 px, which spilled over the top of
          the screen and over the progress bar (QA 26 Dec 2026, round 3). */}
      <header className="on-dark shrink-0 bg-au-red pt-[env(safe-area-inset-top)] text-white">
        <div className="flex min-h-appbar items-center gap-2 pr-[max(0.5rem,env(safe-area-inset-right))] pl-[max(0.5rem,env(safe-area-inset-left))]">
          <IconButton
            icon={ArrowLeft}
            label={step === 1 ? 'Close new block' : 'Back'}
            variant="onDark"
            disabled={block.saving}
            onClick={back}
          />
          <p className="flex-1 text-lg font-semibold">New block</p>
          <p className="pr-3 text-[0.9375rem] font-semibold text-white/85">Step {step} of 3</p>
        </div>
        <ProgressBar
          value={step}
          max={3}
          label={`Step ${step} of 3`}
          tone="gold"
          size="sm"
          onDark
        />
      </header>

      <div className="flex-1 overflow-y-auto pt-5 pr-[max(1rem,env(safe-area-inset-right))] pb-6 pl-[max(1rem,env(safe-area-inset-left))]">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="mb-5 font-display text-[1.75rem] leading-tight font-semibold text-charcoal"
        >
          {headings[step]}
        </h2>

        {step === 1 && (
          <CourtPicker
            sports={sports}
            value={draft.venueIds}
            onChange={(venueIds) => block.update({ venueIds })}
            legend={headings[1]}
            hideLegend
            error={tried[1] ? errors.courts : undefined}
          />
        )}

        {step === 2 && tried[2] && (
          <ErrorSummary errors={whenErrorItems(errors)} focusSignal={failedNext} />
        )}

        {step === 2 && (
          <WhenFields
            draft={draft}
            onChange={block.update}
            rules={rules}
            errors={errors}
            variant="wizard"
          />
        )}

        {step === 3 && (
          <div className="flex flex-col gap-5">
            <Input
              label="Reason students will see"
              value={draft.reason}
              placeholder="For example: Team training"
              hint={reasonCounter(draft.reason)}
              onChange={(e) => block.update({ reason: e.target.value })}
              error={tried[3] ? errors.reason : undefined}
              required
            />
            <dl className="rounded-au border border-line bg-white p-4">
              <SummaryRow icon={MapPin} label="Court">
                {draft.venueIds.map(venueName).join(', ')}
              </SummaryRow>
              <SummaryRow icon={Clock} label="Time">
                {compactHhmmRange(draft.start, draft.end)}
              </SummaryRow>
              {draft.repeat ? (
                <>
                  <SummaryRow icon={Repeat} label="Repeats">
                    {weekdaysPhrase(draft.weekdays)}
                  </SummaryRow>
                  <SummaryRow icon={CalendarDays} label="Until">
                    {longShortDate(draft.until)}
                  </SummaryRow>
                </>
              ) : (
                <SummaryRow icon={CalendarDays} label="Day">
                  {formatDate(draft.firstDay)}
                </SummaryRow>
              )}
            </dl>
            <ClashSummary
              idle={!block.previewable}
              preview={block.preview}
              loading={block.previewLoading}
              error={block.previewError}
              retry={block.checkRetry}
              variant="wizard"
              venueName={venueName}
            />
            {block.saveError ? (
              <Banner
                tone="danger"
                title="The block wasn't saved"
                text={blockErrorText(block.saveError)}
              />
            ) : null}
          </div>
        )}
      </div>

      <footer className="shrink-0 border-t border-line bg-white pt-3 pr-[max(1rem,env(safe-area-inset-right))] pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))]">
        {step < 3 ? (
          <Button fullWidth trailingIcon={ArrowRight} onClick={next}>
            {step === 1 ? 'Next: when' : 'Next: reason & check'}
          </Button>
        ) : (
          <div className="flex flex-col gap-1">
            <Button
              fullWidth
              variant={block.affectedCount > 0 && !block.refused ? 'danger' : 'primary'}
              leadingIcon={Ban}
              loading={block.saving}
              // aria-disabled, not disabled: see NewBlockForm (focus stays on it).
              aria-disabled={
                block.checking || block.refused || Boolean(block.previewError) || undefined
              }
              onClick={next}
            >
              {block.buttonLabel}
            </Button>
            <Button fullWidth variant="ghost" disabled={block.saving} onClick={back}>
              Back
            </Button>
          </div>
        )}
      </footer>
    </div>
  );
}

function SummaryRow({
  icon: Icon,
  label,
  children,
}: {
  icon: typeof MapPin;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 py-1.5">
      <dt className="flex w-28 shrink-0 items-center gap-2 text-slate">
        <Icon aria-hidden="true" size={20} strokeWidth={2} />
        {label}
      </dt>
      <dd className="min-w-0 flex-1 text-right font-semibold text-ink">{children}</dd>
    </div>
  );
}
