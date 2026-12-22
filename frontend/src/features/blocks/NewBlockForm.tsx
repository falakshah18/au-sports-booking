import { Ban } from 'lucide-react';
import { useState } from 'react';
import { Banner, Button, Input } from '@/components/ui';
import type { Sport } from '@/lib/api/types';
import { QuestionHeading } from './BlockPanel';
import { blockErrorText, reasonCounter, type BlockRules } from './blockModel';
import { ClashSummary } from './ClashSummary';
import { CourtPicker } from './CourtPicker';
import { useNewBlock } from './useNewBlock';
import { WhenFields } from './WhenFields';

export interface NewBlockFormProps {
  sports: Sport[];
  rules: BlockRules;
  venueName: (venueId: number) => string;
  onClose: () => void;
}

/** Desktop "New block" (AD04): the three numbered questions, the clash check and one button. */
export function NewBlockForm({ sports, rules, venueName, onClose }: NewBlockFormProps) {
  const block = useNewBlock(rules, onClose);
  const [tried, setTried] = useState(false);
  const shown = tried ? block.errors : { ...block.errors, courts: undefined, reason: undefined };

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        block.submit();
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

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant={block.affectedCount > 0 && !block.refused ? 'danger' : 'primary'}
          leadingIcon={Ban}
          loading={block.saving}
          disabled={Boolean(block.previewError)}
          aria-disabled={block.checking || undefined}
        >
          {block.buttonLabel}
        </Button>
      </div>
    </form>
  );
}
