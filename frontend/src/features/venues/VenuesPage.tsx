import { LandPlot, Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import {
  Banner,
  Button,
  EmptyState,
  PageHeader,
  Skeleton,
  Tag,
  Toggle,
  useToast,
} from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import { useSettings } from '@/lib/api/queries';
import type { Sport } from '@/lib/api/types';
import { CloseConfirmSheet, type CloseTarget } from './CloseConfirmSheet';
import { CourtRow } from './CourtRow';
import { CourtSheet, type CourtSheetMode } from './CourtSheet';
import { useAdminSports, useUpdateSport } from './queries';
import { SportSheet } from './SportSheet';

/**
 * AD07, AM11 — Courts & spots (Super admin). "Add new sport" and "Add new court" (R2). A court is
 * retired for good with "Permanently retire court" behind a warning popup (H23); a retired court
 * stays listed and is never reopened here. A sport can be closed (it warns first, the same way)
 * and opened again. Retiring a court or closing a sport cancels its future bookings and emails
 * those students. Every court is a whole court for now (decision #61, G30): the players-per-slot
 * control is hidden (#152); there is no closed reason or note (F23).
 */
export default function VenuesPage() {
  const toast = useToast();
  const sports = useAdminSports();
  const { data: settings } = useSettings();
  const updateSport = useUpdateSport();
  const [closeTarget, setCloseTarget] = useState<CloseTarget | null>(null);
  const [courtSheet, setCourtSheet] = useState<CourtSheetMode | null>(null);
  const [sportSheet, setSportSheet] = useState<{ sport?: Sport } | null>(null);

  const list = sports.data ?? [];

  function openSport(sport: Sport) {
    updateSport.mutate(
      { id: sport.id, input: { is_active: true } },
      {
        onSuccess: () =>
          toast.show({ tone: 'success', message: `${sport.name} is open for bookings.` }),
      },
    );
  }

  const quickError = updateSport.error;

  return (
    <div>
      <PageHeader
        title="Courts & spots"
        subtitle="Add sports and courts, close a sport for a while, or retire a court. One booking takes a whole court."
        actions={
          list.length > 0 ? (
            <>
              <Button variant="ghost" leadingIcon={Plus} onClick={() => setSportSheet({})}>
                Add new sport
              </Button>
              <Button
                variant="secondary"
                leadingIcon={Plus}
                onClick={() => setCourtSheet({ kind: 'add' })}
              >
                Add new court
              </Button>
            </>
          ) : undefined
        }
      />

      {quickError ? (
        <Banner tone="danger" className="mb-5" text={getErrorMessage(quickError)} />
      ) : null}

      {sports.isPending ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-48 rounded-xl" />
          <Skeleton className="h-32 rounded-xl" />
        </div>
      ) : sports.error ? (
        <Banner
          tone="danger"
          title="We couldn't load the courts"
          text={getErrorMessage(sports.error)}
          action={
            <Button size="sm" variant="secondary" onClick={() => void sports.refetch()}>
              Try again
            </Button>
          }
        />
      ) : list.length === 0 ? (
        <EmptyState
          icon={LandPlot}
          title="No sports yet"
          text="Add new sport, then add its courts or tables."
          action={
            <Button leadingIcon={Plus} onClick={() => setSportSheet({})}>
              Add new sport
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-8 lg:gap-6">
          {list.map((sport) => {
            const openCourts = sport.venues.filter((v) => v.is_active);
            const retired = sport.venues.filter((v) => !v.is_active);
            return (
              <section
                key={sport.id}
                aria-labelledby={`sport-${sport.id}`}
                className="lg:overflow-hidden lg:rounded-xl lg:border lg:border-line lg:bg-white"
              >
                <header className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 lg:mb-0 lg:bg-offwhite lg:px-5 lg:py-2">
                  <h2
                    id={`sport-${sport.id}`}
                    className="min-w-0 text-xl font-bold text-ink [overflow-wrap:anywhere] lg:text-lg"
                  >
                    {sport.name}{' '}
                    <span className="text-[0.9375rem] font-normal text-slate">
                      {openCourts.length} {openCourts.length === 1 ? 'court' : 'courts'}
                      {retired.length > 0 ? ` · ${retired.length} retired` : ''}
                    </span>
                  </h2>
                  {!sport.is_active && <Tag>Closed to students</Tag>}
                  <div className="ml-auto flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setSportSheet({ sport })}
                      aria-label={`Edit ${sport.name}`}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 font-semibold text-au-red hover:bg-au-red-tint"
                    >
                      <Pencil aria-hidden="true" size={16} strokeWidth={2} />
                      Edit
                    </button>
                    <Toggle
                      checked={sport.is_active}
                      onChange={(open) =>
                        open
                          ? openSport(sport)
                          : setCloseTarget({
                              kind: 'sport',
                              id: sport.id,
                              name: sport.name,
                              courts: openCourts.length,
                            })
                      }
                      label={`${sport.name} open for bookings`}
                      hideLabel
                      stateLabels={{ on: 'Open', off: 'Closed' }}
                    />
                  </div>
                </header>
                {!sport.is_active && (
                  <p className="mb-3 text-[0.9375rem] text-slate lg:mb-0 lg:px-5 lg:py-2">
                    Students can&apos;t book any {sport.name} court while the sport is closed.
                  </p>
                )}
                {sport.venues.length === 0 ? (
                  <p className="py-3 text-slate lg:px-5">No courts yet.</p>
                ) : (
                  <ul className="flex flex-col gap-3 lg:gap-0">
                    {/* Open courts first; retired ones stay listed (they keep their name). */}
                    {[...openCourts, ...retired].map((venue) => (
                      <CourtRow
                        key={venue.id}
                        venue={venue}
                        sportName={sport.name}
                        onRetire={() =>
                          setCloseTarget({
                            kind: 'court',
                            id: venue.id,
                            name: `${sport.name} ${venue.name}`,
                          })
                        }
                        onEdit={() => setCourtSheet({ kind: 'edit', venue })}
                      />
                    ))}
                  </ul>
                )}
                <div className="mt-2 lg:mt-0 lg:border-t lg:border-line lg:px-3 lg:py-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={Plus}
                    onClick={() => setCourtSheet({ kind: 'add', sportId: sport.id })}
                    aria-label={`Add new court to ${sport.name}`}
                  >
                    Add new court
                  </Button>
                </div>
              </section>
            );
          })}
        </div>
      )}

      {closeTarget && (
        <CloseConfirmSheet target={closeTarget} onClose={() => setCloseTarget(null)} />
      )}
      {courtSheet && (
        <CourtSheet mode={courtSheet} sports={list} onClose={() => setCourtSheet(null)} />
      )}
      {sportSheet && (
        <SportSheet
          sport={sportSheet.sport}
          settings={settings}
          onClose={() => setSportSheet(null)}
        />
      )}
    </div>
  );
}
