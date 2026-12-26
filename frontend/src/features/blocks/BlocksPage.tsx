import { CalendarCheck, History, Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { can } from '@/auth/permissions';
import { useSession } from '@/auth/useSession';
import { Banner, Button, EmptyState, PageHeader, Sheet, Skeleton } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import { addDays } from '@/lib/time';
import { useLoadFailure } from '@/lib/useLoadFailure';
import { TryAgainButton } from '@/components/ui/TryAgainButton';
import { BlockCard } from './BlockCard';
import { groupBlocks, type BlockDraft, type BlockGroup } from './blockModel';
import { BlockPanel } from './BlockPanel';
import { EditBlockForm } from './EditBlockForm';
import { useBlockRules, useCourts } from './hooks';
import { NewBlockForm } from './NewBlockForm';
import { NewBlockWizard } from './NewBlockWizard';
import { useBlocks } from './queries';
import { RemoveBlockSheet } from './RemoveBlockSheet';
import { useIsDesktop } from './useIsDesktop';

type Mode = { kind: 'list' } | { kind: 'new' } | { kind: 'edit'; group: BlockGroup };

/**
 * AD04, AM07, AM08, AM09 — Block courts (Super admin and Admin).
 * Desktop: "Coming up" cards with the New block panel on the right. Mobile: the list with one
 * "New block" button that opens the 3-step wizard; editing opens a sheet.
 */
export default function BlocksPage() {
  const isDesktop = useIsDesktop();
  const rules = useBlockRules();
  const courts = useCourts();
  const [mode, setMode] = useState<Mode>(() => (isDesktop ? { kind: 'new' } : { kind: 'list' }));
  const [removing, setRemoving] = useState<BlockGroup | null>(null);
  const [showPast, setShowPast] = useState(false);
  // The new block's draft lives here, not in the form: at 1024 px the panel and the phone wizard
  // swap (a tablet turned, a window resized), and each used to start again empty (raters,
  // 22 Dec 2026). Closing, cancelling or saving starts the next one fresh.
  const [newDraft, setNewDraft] = useState<BlockDraft | null>(null);
  const draftStore = { draft: newDraft, setDraft: setNewDraft };
  // Leaving "new" (list, edit) drops the draft; adjusted while rendering, not in an effect.
  const [draftMode, setDraftMode] = useState(mode.kind);
  if (draftMode !== mode.kind) {
    setDraftMode(mode.kind);
    if (mode.kind !== 'new') setNewDraft(null);
  }
  /** The control that opened the desktop panel: focus returns there when it closes. */
  const panelTrigger = useRef<HTMLElement | null>(null);
  const newBlockButton = useRef<HTMLButtonElement>(null);
  /** An edit redraws its card, so its Edit button is gone when the panel closes (round 3). */
  const comingUpHeading = useRef<HTMLHeadingElement>(null);
  /** "Show past blocks" goes away when tapped: focus moves to the section it opens. */
  const focusPast = useRef(false);
  /** The desktop panel's column (its heading takes focus from a courts Try again that worked). */
  const panelColumn = useRef<HTMLDivElement>(null);

  const upcoming = useBlocks({ from_date: rules.today });
  const past = useBlocks(
    { from_date: addDays(rules.today, -30), to_date: addDays(rules.today, -1) },
    { enabled: showPast },
  );
  // Before the skeleton: a load-error notice stays while its "Try again" runs (round 3).
  const upcomingLoad = useLoadFailure(upcoming, rules.today);
  const pastLoad = useLoadFailure(past, rules.today);
  const serverNow = rules.serverTime ? Date.parse(rules.serverTime) : undefined;
  const groups = groupBlocks(
    (upcoming.data ?? []).filter(
      (b) => serverNow === undefined || Date.parse(b.end_time) > serverNow,
    ),
  );
  // A block that ended earlier today belongs to neither list otherwise: "Coming up" drops what
  // has ended, and the past query stops at yesterday, so it was invisible until midnight.
  const endedToday =
    serverNow === undefined
      ? []
      : (upcoming.data ?? []).filter((b) => Date.parse(b.end_time) <= serverNow);
  const pastGroups = groupBlocks([...(past.data ?? []), ...endedToday]).reverse();

  const close = () => setMode({ kind: 'list' });
  const newSavingRef = useRef(false);
  const closeNew = () => {
    if (!newSavingRef.current) close();
  };
  const editSavingRef = useRef(false);
  const closeEdit = () => {
    if (!editSavingRef.current) close();
  };
  const panelOpen = isDesktop && mode.kind !== 'list';

  // The courts (`GET /sports`) failed, or none is open for booking: one notice, where the form
  // goes (the panel on desktop, under New block on a phone). It was a bare line at the top with no
  // Try again, and the panel stayed a skeleton for good (QA 25 Dec 2026, F-10).
  const courtsLoad = useLoadFailure(courts.query);
  const { me } = useSession();
  const canSetUp = can(me, 'manage_setup');
  const noCourts =
    !courtsLoad.failed &&
    courts.query.data !== undefined &&
    courts.sports.every((sport) => sport.venues.length === 0);
  const courtsNotice = courtsLoad.failed ? (
    <Banner
      tone="danger"
      title="We couldn't load the courts"
      text={getErrorMessage(courtsLoad.error)}
      action={
        <TryAgainButton
          retry={courtsLoad}
          failedText="Still couldn't load."
          // The form that takes the notice's place: the panel's heading, or the page's on a phone.
          focusTarget={() => panelColumn.current?.querySelector('h2')}
        />
      }
    />
  ) : noCourts ? (
    <Banner
      tone="info"
      title="There are no courts to block"
      text={
        // Sports & courts is Super admin only (manage_setup): an Admin was sent to a page they
        // cannot open (QA 25 Dec 2026, round 2).
        canSetUp ? (
          <>
            No sport has a court open for booking. Courts are added in{' '}
            <Link to="/admin/sports" className="font-semibold underline underline-offset-2">
              Sports &amp; courts
            </Link>
            .
          </>
        ) : (
          'No sport has a court open for booking. Ask a Super admin to open one in Sports & courts.'
        )
      }
    />
  ) : null;

  // A new block's hour comes from the server's clock, so the form waits for Home's answer.
  const formReady =
    !courtsNotice && courts.sports.length > 0 && rules.serverTimeSettled && mode.kind === 'new';
  const newForm =
    mode.kind !== 'new' ? null : isDesktop ? (
      formReady || courtsNotice ? (
        // One panel for the notice and the form: a Try again that works swaps what is inside.
        <BlockPanel
          title="New block"
          onClose={closeNew}
          returnFocusTo={panelTrigger}
          fallbackFocusTo={newBlockButton}
        >
          {formReady ? (
            <NewBlockForm
              key="new"
              sports={courts.sports}
              rules={rules}
              venueName={courts.venueName}
              onClose={close}
              savingRef={newSavingRef}
              store={draftStore}
            />
          ) : (
            courtsNotice
          )}
        </BlockPanel>
      ) : null
    ) : formReady ? (
      <NewBlockWizard
        sports={courts.sports}
        rules={rules}
        venueName={courts.venueName}
        venueShortName={courts.venueShortName}
        onClose={close}
        savingRef={newSavingRef}
        store={draftStore}
      />
    ) : null;

  const editForm =
    mode.kind === 'edit' ? (
      isDesktop ? (
        <BlockPanel
          // One panel per block: Edit on another block while one is open starts a new panel, so
          // closing it returns focus to that block's Edit, not the first one (round 4, r3-9).
          key={mode.group.key}
          title="Edit block"
          onClose={closeEdit}
          returnFocusTo={panelTrigger}
          fallbackFocusTo={comingUpHeading}
        >
          <EditBlockForm
            key={mode.group.key}
            group={mode.group}
            rules={rules}
            venueName={courts.venueName}
            onClose={close}
            savingRef={editSavingRef}
          />
        </BlockPanel>
      ) : (
        <Sheet open onClose={closeEdit} title="Edit block" size="lg">
          <EditBlockForm
            group={mode.group}
            rules={rules}
            venueName={courts.venueName}
            onClose={close}
            savingRef={editSavingRef}
          />
        </Sheet>
      )
    ) : null;

  return (
    <div>
      <PageHeader
        title="Block courts"
        subtitle={
          isDesktop
            ? 'Close courts for practice, events or repairs. Students who had booked get an email with your reason.'
            : 'Close courts for practice, events or repairs.'
        }
        actions={
          isDesktop ? (
            <Button
              ref={newBlockButton}
              leadingIcon={Plus}
              onClick={(event) => {
                panelTrigger.current = event.currentTarget;
                setMode({ kind: 'new' });
              }}
            >
              New block
            </Button>
          ) : undefined
        }
      />

      {!isDesktop && (
        <Button
          fullWidth
          leadingIcon={Plus}
          onClick={() => setMode({ kind: 'new' })}
          className="mb-5 min-h-14 text-lg"
        >
          New block
        </Button>
      )}

      {!isDesktop && courtsNotice ? <div className="mb-4">{courtsNotice}</div> : null}

      <div
        className={
          panelOpen
            ? // The list keeps 18rem; the panel takes the rest up to 34rem (at 1024 the list was
              // squeezed to 128 px; raters, 22 Dec 2026). The form works at phone widths.
              'grid items-start gap-6 lg:grid-cols-[minmax(18rem,1fr)_minmax(0,34rem)]'
            : 'max-w-3xl'
        }
      >
        <section aria-labelledby="blocks-coming-up" className="min-w-0">
          <h2
            id="blocks-coming-up"
            ref={comingUpHeading}
            tabIndex={-1}
            className="mb-3 text-[1.0625rem] font-semibold text-ink"
          >
            Coming up
          </h2>
          {upcoming.isPending && !upcomingLoad.failed ? (
            <div className="flex flex-col gap-3" aria-busy="true">
              <Skeleton className="h-32 rounded-au" />
              <Skeleton className="h-32 rounded-au" />
            </div>
          ) : upcomingLoad.failed ? (
            <Banner
              tone="danger"
              title="We couldn't load the blocks"
              text={getErrorMessage(upcomingLoad.error)}
              action={
                <TryAgainButton
                  retry={upcomingLoad}
                  failedText="Still couldn't load."
                  focusTarget={() => document.getElementById('blocks-coming-up')}
                />
              }
            />
          ) : groups.length === 0 ? (
            <EmptyState
              icon={CalendarCheck}
              title="No blocks coming up"
              text="Every open court can be booked. Add a block to close courts for practice, events or repairs."
            />
          ) : (
            <ul className="flex flex-col gap-3">
              {groups.map((group) => (
                <BlockCard
                  key={group.key}
                  group={group}
                  now={serverNow}
                  opening={rules.opening}
                  closing={rules.closing}
                  onEdit={(event) => {
                    panelTrigger.current = event.currentTarget;
                    setMode({ kind: 'edit', group });
                  }}
                  onRemove={() => setRemoving(group)}
                />
              ))}
            </ul>
          )}

          <div className="mt-6">
            {!showPast ? (
              <Button
                variant="ghost"
                size="sm"
                leadingIcon={History}
                onClick={() => {
                  focusPast.current = true;
                  setShowPast(true);
                }}
              >
                Show past blocks (last 30 days)
              </Button>
            ) : (
              <section aria-labelledby="blocks-past">
                <h2
                  id="blocks-past"
                  tabIndex={-1}
                  ref={(heading) => {
                    if (!heading || !focusPast.current) return;
                    focusPast.current = false;
                    const active = document.activeElement;
                    if (!active || active === document.body) heading.focus();
                  }}
                  className="mb-3 text-[1.0625rem] font-semibold text-ink"
                >
                  Past 30 days
                </h2>
                {past.isPending && !pastLoad.failed ? (
                  <Skeleton className="h-24 rounded-au" />
                ) : pastLoad.failed ? (
                  // A failed or offline request is not "no blocks" (round 3, staff-r2-2).
                  <Banner
                    tone="danger"
                    title="We couldn't load past blocks"
                    text={getErrorMessage(pastLoad.error)}
                    action={
                      <TryAgainButton
                        retry={pastLoad}
                        failedText="Still couldn't load."
                        focusTarget={() => document.getElementById('blocks-past')}
                      />
                    }
                  />
                ) : pastGroups.length === 0 ? (
                  <p className="text-slate">No blocks in the last 30 days.</p>
                ) : (
                  <ul className="flex flex-col gap-3 opacity-90">
                    {pastGroups.map((group) => (
                      <BlockCard
                        key={group.key}
                        group={group}
                        now={serverNow}
                        opening={rules.opening}
                        closing={rules.closing}
                      />
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>
        </section>

        {panelOpen && (
          <div ref={panelColumn} className="min-w-0">
            {newForm ?? editForm ?? <Skeleton className="h-96 rounded-au" />}
          </div>
        )}
      </div>

      {!isDesktop && (newForm ?? editForm)}
      {removing && <RemoveBlockSheet group={removing} onClose={() => setRemoving(null)} />}
    </div>
  );
}
