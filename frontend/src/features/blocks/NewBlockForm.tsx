import { Ban } from 'lucide-react';
import { useEffect, useState, type MutableRefObject } from 'react';
import { Banner, Button, Input } from '@/components/ui';
import type { Sport } from '@/lib/api/types';
import { PANEL_ACTIONS, QuestionHeading } from './BlockPanel';
import { blockErrorText, reasonCounter, type BlockRules } from './blockModel';
import { ClashSummary } from './ClashSummary';
import { CourtPicker } from './CourtPicker';
import { useNewBlock, type NewBlockDraftStore } from './useNewBlock';
import { WhenFields } from './WhenFields';

export interface NewBlockFormProps {
  sports: Sport[];
  rules: BlockRules;
  venueName: (venueId: number) => string;
  onClose: () => void;
  /** True while the save is in flight so the page won't close the panel mid-request. */
  savingRef?: MutableRefObject<boolean>;
  /** The page's copy of the draft (kept when the screen turns and the wizard takes over). */
  store?: NewBlockDraftStore;
}

/** Desktop "New block" (AD04): the three numbered questions, the clash check and one button. */
export function NewBlockForm({
  sports,
  rules,
  venueName,
  onClose,
  savingRef,
  store,
}: NewBlockFormProps) {
  const block = useNewBlock(rules, onClose, store);
  const [tried, setTried] = useState(false);
  const shown = tried ? block.errors : { ...block.errors, courts: undefined, reason: undefined };

  useEffect(() => {
    if (!savingRef) return;
    savingRef.current = block.saving;
    return () => {
      savingRef.current = false;
    };
  }, [block.saving, savingRef]);

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        if (block.submit() && savingRef) savingRef.current = true;
      }}
      className="flex flex-col gap-6"
    >
      <div>
        <QuestionHeading number={1}>Which courts?</QuestionHeading>
        <CourtPicker
          sports={sports}
          value={block.draft.venueIds}
          onChange={(venueIds) => block.update({ venueIds })}
          legend="Which courts?"
          hideLegend
          error={shown.courts}
        />
      </div>

      <div>
        <QuestionHeading number={2}>When?</QuestionHeading>
        <WhenFields
          draft={block.draft}
          onChange={block.update}
          rules={rules}
          errors={shown}
          variant="panel"
        />
      </div>

      <div>
        <QuestionHeading number={3}>Reason students will see</QuestionHeading>
        <Input
          label="Reason students will see"
          hideLabel
          value={block.draft.reason}
          placeholder="For example: Team training"
          onChange={(e) => block.update({ reason: e.target.value })}
          hint={
            <>
              Shown on the closed times and in the email to students whose bookings are cancelled.{' '}
              <span>{reasonCounter(block.draft.reason)}</span>
            </>
          }
          error={shown.reason}
          required
        />
      </div>

      <ClashSummary
        idle={!block.previewable}
        preview={block.preview}
        loading={block.previewLoading}
        error={block.previewError}
        retry={block.checkRetry}
        variant="panel"
        venueName={venueName}
      />

      {block.saveError ? (
        <Banner
          tone="danger"
          title="The block wasn't saved"
          text={blockErrorText(block.saveError)}
        />
      ) : null}

      {/* Sticks to the bottom of the panel's scroll, so the button is always in view (SAD-07). */}
      <div className={PANEL_ACTIONS}>
        <Button
          variant="secondary"
          disabled={block.saving}
          onClick={() => {
            if (!savingRef?.current && !block.saving) onClose();
          }}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          variant={block.affectedCount > 0 && !block.refused ? 'danger' : 'primary'}
          leadingIcon={Ban}
          loading={block.saving}
          // aria-disabled, not disabled: a check that fails after a failed save (offline) turned
          // it off while it had focus, which drops focus to <body> (round 3).
          aria-disabled={
            block.checking || block.refused || Boolean(block.previewError) || undefined
          }
        >
          {block.buttonLabel}
        </Button>
      </div>
    </form>
  );
}
