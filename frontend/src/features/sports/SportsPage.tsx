import { Check, LandPlot, Pencil, Plus, Power, RotateCcw } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  Banner,
  Button,
  Card,
  EmptyState,
  PageHeader,
  Skeleton,
  Stepper,
  Tag,
  useToast,
} from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import type { AdminSport } from '@/lib/api/types';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import { ConfirmSheet, type ConfirmTarget } from './ConfirmSheet';
import { NameSheet } from './NameSheet';
import { useAdminSports, useUpdateSport } from './queries';
import { bookingsWord, countChange, courtsWord, MAX_COURTS } from './sportsModel';

/**
 * Sports & courts (Super admin only; decision of 18 Dec 2026, ADR-014). One card per sport: how
 * many whole courts it has (a stepper, "Court 1" to "Court N"), rename, close or reopen. Adding
 * courts saves straight away; retiring courts and closing a sport cancel bookings, so they open a
 * warning with the numbers first. There is no per-court page, no capacity and no delete: a retired
 * court keeps its history and comes back when the number goes up again.
 */
export default function SportsPage() {
  const sports = useAdminSports();
  // Before the skeleton: a load-error notice stays while its "Try again" runs (round 3).
  const sportsLoad = useLoadFailure(sports);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<AdminSport | null>(null);
  const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
  const list = sports.data ?? [];

  return (
    <div>
      <PageHeader
        title="Sports & courts"
        subtitle="Add a sport and say how many courts it has. Each court is booked whole by one student."
        actions={
          list.length > 0 ? (
            <Button leadingIcon={Plus} onClick={() => setAdding(true)}>
              Add a sport
            </Button>
          ) : undefined
        }
      />

      {sports.isPending && !sportsLoad.failed ? (
        <div
          className="flex flex-col gap-3"
          role="status"
          aria-busy="true"
          aria-label="Loading sports"
        >
          <Skeleton className="h-36 rounded-au" />
          <Skeleton className="h-36 rounded-au" />
        </div>
      ) : sportsLoad.failed ? (
        <Banner
          tone="danger"
          title="We couldn't load the sports"
          text={getErrorMessage(sportsLoad.error)}
          action={<TryAgainButton retry={sportsLoad} failedText="Still couldn't load." />}
        />
      ) : list.length === 0 ? (
        <EmptyState
          icon={LandPlot}
          title="No sports yet"
          text="Add a sport and its courts so students can start booking."
          action={
            <Button leadingIcon={Plus} onClick={() => setAdding(true)}>
              Add a sport
            </Button>
          }
        />
      ) : (
        <ul className="flex flex-col gap-4">
          {list.map((sport) => (
            <SportCard
              key={sport.id}
              sport={sport}
              onRename={() => setRenaming(sport)}
              onConfirm={setConfirm}
            />
          ))}
        </ul>
      )}

      {adding && <NameSheet onClose={() => setAdding(false)} />}
      {renaming && <NameSheet sport={renaming} onClose={() => setRenaming(null)} />}
      {confirm && <ConfirmSheet target={confirm} onClose={() => setConfirm(null)} />}
    </div>
  );
}

function SportCard({
  sport,
  onRename,
  onConfirm,
}: {
  sport: AdminSport;
  onRename: () => void;
  onConfirm: (target: ConfirmTarget) => void;
}) {
  const toast = useToast();
  const update = useUpdateSport();
  const [draft, setDraft] = useState<number | null>(null);
  const wanted = draft ?? sport.court_count;
  const change = countChange(sport, wanted);
  const headingId = `sport-${sport.id}`;
  // A second tap lands before `isPending` re-renders the buttons: one request, one toast.
  const sending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const countActions = useRef<HTMLDivElement>(null);

  /**
   * "Save" and "Undo" go away once the count is back in step (review of #354, round 3): focus
   * moves to the sport's name first, if it was on them (or already on <body>), so it never drops
   * to <body>. Before "Save" opens the confirm sheet too, so closing the sheet comes back here.
   */
  function keepFocusInCard() {
    const active = document.activeElement;
    if (!active || active === document.body || countActions.current?.contains(active)) {
      heading.current?.focus();
    }
  }

  function saveCount() {
    if (sending.current || update.isPending || change === 'none') return;
    update.reset();
    if (change === 'retire') {
      keepFocusInCard();
      onConfirm({ kind: 'courts', sport, to: wanted });
      setDraft(null);
      return;
    }
    sending.current = true;
    update.mutate(
      { id: sport.id, patch: { court_count: wanted } },
      {
        onSettled: () => {
          sending.current = false;
        },
        onSuccess: () => {
          toast.show({
            tone: 'success',
            icon: Check,
            message: `${sport.name} now has ${courtsWord(wanted)}.`,
          });
          keepFocusInCard();
          setDraft(null);
        },
      },
    );
  }

  function reopen() {
    if (sending.current || update.isPending) return;
    sending.current = true;
    update.mutate(
      { id: sport.id, patch: { is_active: true } },
      {
        onSettled: () => {
          sending.current = false;
        },
        onSuccess: () =>
          toast.show({ tone: 'success', message: `${sport.name} is open for bookings.` }),
      },
    );
  }

  return (
    <Card as="li" aria-labelledby={headingId} className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="min-w-0 font-display text-[1.5rem] leading-tight font-normal text-ink [overflow-wrap:anywhere]"
        >
          {sport.name}
        </h2>
        {sport.is_active ? (
          <Tag tone="green">Open</Tag>
        ) : (
          <Tag tone="amber">Closed to students</Tag>
        )}
        <p className="ml-auto text-[0.9375rem] text-slate">
          {bookingsWord(sport.upcoming_bookings_count)} to come
        </p>
      </div>

      {!sport.is_active && (
        <p className="text-[0.9375rem] text-slate">
          Students can&apos;t book {sport.name} while it is closed. Reopening restores no cancelled
          bookings.
        </p>
      )}

      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <Stepper
          label={`Courts for ${sport.name}`}
          value={wanted}
          min={1}
          max={MAX_COURTS}
          onChange={setDraft}
          disabled={update.isPending}
          formatValue={(n) => String(n)}
        />
        {change !== 'none' && (
          <div ref={countActions} className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              leadingIcon={Check}
              loading={update.isPending}
              onClick={saveCount}
              aria-label={`Save ${courtsWord(wanted)} for ${sport.name}`}
            >
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              leadingIcon={RotateCcw}
              disabled={update.isPending}
              onClick={() => {
                if (sending.current || update.isPending) return;
                keepFocusInCard();
                setDraft(null);
                update.reset();
              }}
              aria-label={`Undo the change to ${sport.name}`}
            >
              Undo
            </Button>
          </div>
        )}
      </div>
      {change === 'retire' && (
        <p className="text-[0.9375rem] text-slate">
          Retires the{' '}
          {sport.court_count - wanted === 1
            ? 'highest-numbered court'
            : `${sport.court_count - wanted} highest-numbered courts`}
          . You will see how many bookings that cancels before anything is saved.
        </p>
      )}
      {change === 'add' && (
        <p className="text-[0.9375rem] text-slate">
          {wanted - sport.court_count === 1
            ? 'Adds one court'
            : `Adds ${wanted - sport.court_count} courts`}
          , reopening retired ones first.
        </p>
      )}

      <div className="flex flex-wrap gap-2 border-t border-line pt-3">
        <Button variant="secondary" size="sm" leadingIcon={Pencil} onClick={onRename}>
          <span aria-hidden="true">Rename</span>
          <span className="sr-only">Rename {sport.name}</span>
        </Button>
        {sport.is_active ? (
          <Button
            variant="dangerOutline"
            size="sm"
            leadingIcon={Power}
            onClick={() => onConfirm({ kind: 'close', sport })}
          >
            <span aria-hidden="true">Close sport</span>
            <span className="sr-only">Close {sport.name}</span>
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={Power}
            loading={update.isPending}
            onClick={reopen}
          >
            <span aria-hidden="true">Reopen sport</span>
            <span className="sr-only">Reopen {sport.name}</span>
          </Button>
        )}
      </div>
      {update.error ? <Banner tone="danger" text={getErrorMessage(update.error)} /> : null}
    </Card>
  );
}
