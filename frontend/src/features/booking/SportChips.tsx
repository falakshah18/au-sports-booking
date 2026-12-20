import { SportMark } from '@/components/brand/SportMark';
import { Chip, Skeleton } from '@/components/ui';
import type { BookableSport } from '@/lib/api/types';

export interface SportChipsProps {
  sports: BookableSport[];
  selectedId: number | undefined;
  onSelect: (sportId: number) => void;
  loading?: boolean;
}

/**
 * Sport picker in AU Native (handoff SPEC §4.2): a full-bleed row that scrolls sideways on phones
 * and wraps on desktop, a 28px SportMark in each chip, a hairline rule under the row.
 */
export function SportChips({ sports, selectedId, onSelect, loading }: SportChipsProps) {
  if (loading) {
    return (
      <div
        className="-mx-5 flex gap-2 border-b border-line px-5 py-3 md:mx-0 md:px-0"
        aria-hidden="true"
      >
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} className="h-11 w-32 rounded-au" />
        ))}
      </div>
    );
  }
  return (
    <div
      role="group"
      aria-label="Sport"
      className="-mx-5 flex gap-2 overflow-x-auto [scrollbar-width:none] border-b border-line px-5 py-3 md:mx-0 md:px-0 lg:flex-wrap lg:overflow-visible"
    >
      {sports.map((sport) => {
        const selected = sport.id === selectedId;
        return (
          <Chip
            key={sport.id}
            variant="native"
            selected={selected}
            // The mark's initials are aria-hidden; the explicit name keeps them out of every
            // browser's name computation ("Badminton", not "Bd Badminton").
            aria-label={sport.name}
            mark={<SportMark sportName={sport.name} size={28} mode={selected ? 'on' : 'line'} />}
            onClick={() => onSelect(sport.id)}
          >
            {sport.name}
          </Chip>
        );
      })}
    </div>
  );
}
