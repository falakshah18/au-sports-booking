import { useQueryClient } from '@tanstack/react-query';
import { Check, FlaskConical, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { homePathFor } from '@/auth/stage';
import { meQueryOptions } from '@/lib/api/queries';
import { queryKeys } from '@/lib/api/queryKeys';
import { cn } from '@/lib/cn';
import {
  CLOCK_OPTIONS,
  getClockSetting,
  setClockSetting,
  type MockClockSetting,
} from '@/mocks/clock';
import {
  getPersonaId,
  getSimulateRace,
  PERSONAS,
  setPersonaId,
  setSimulateRace,
  type PersonaId,
} from '@/mocks/personas';

/**
 * Dev-only floating "Mock persona" menu (rendered only when VITE_USE_MOCKS=true).
 * Switching persona re-fetches /me, resets cached data and navigates to that persona's home.
 */
export default function PersonaSwitcher() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [persona, setPersona] = useState<PersonaId>(getPersonaId);
  const [clock, setClock] = useState<MockClockSetting>(getClockSetting);
  const [race, setRace] = useState(getSimulateRace);
  const panelId = useId();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    function onPointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  async function switchTo(id: PersonaId) {
    setPersonaId(id);
    setPersona(id);
    setOpen(false);
    const me = await queryClient.fetchQuery({ ...meQueryOptions(), staleTime: 0 });
    await navigate(homePathFor(me), { replace: true });
    void queryClient.resetQueries({ predicate: (query) => query.queryKey[0] !== queryKeys.me[0] });
  }

  function changeClock(value: MockClockSetting) {
    setClockSetting(value);
    setClock(value);
    void queryClient.invalidateQueries();
  }

  return (
    <div
      ref={containerRef}
      // Names the dev-only pill, so an e2e hit test can set it aside (it floats over the page).
      data-mock-persona-switcher=""
      // Also above the install card while it shows (--install-card-space, features/install).
      className="fixed right-3 bottom-[max(calc(var(--spacing-tabbar)+4.75rem+env(safe-area-inset-bottom)),calc(var(--install-card-space,0px)+0.5rem))] z-[65] lg:right-4 lg:bottom-[max(1rem,calc(var(--install-card-space,0px)+0.5rem))]"
    >
      {open && (
        <div
          id={panelId}
          className="absolute right-0 bottom-full mb-2 w-72 rounded-xl border border-line bg-white p-3 text-ink shadow-xl"
        >
          <div className="mb-2 flex items-center justify-between">
            <p className="font-bold">Mock persona</p>
            <button
              type="button"
              aria-label="Close mock persona menu"
              onClick={() => setOpen(false)}
              className="inline-flex size-9 items-center justify-center rounded-lg text-slate hover:bg-offwhite"
            >
              <X aria-hidden="true" size={18} />
            </button>
          </div>
          <ul className="flex flex-col">
            {PERSONAS.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  aria-current={p.id === persona ? 'true' : undefined}
                  onClick={() => void switchTo(p.id)}
                  className={cn(
                    'flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left text-[0.9375rem] hover:bg-offwhite',
                    p.id === persona && 'font-bold text-au-red',
                  )}
                >
                  <Check
                    aria-hidden="true"
                    size={16}
                    className={p.id === persona ? 'opacity-100' : 'opacity-0'}
                  />
                  {p.label}
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-3 border-t border-line pt-3">
            <label className="block text-sm font-semibold" htmlFor={`${panelId}-clock`}>
              Mock clock (server &quot;now&quot;)
            </label>
            <select
              id={`${panelId}-clock`}
              value={clock}
              onChange={(event) => changeClock(event.target.value as MockClockSetting)}
              className="mt-1 min-h-10 w-full rounded-lg border border-line-strong bg-white px-2"
            >
              {CLOCK_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <label className="mt-3 flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={race}
                onChange={(event) => {
                  setSimulateRace(event.target.checked);
                  setRace(event.target.checked);
                }}
                className="mt-0.5 size-4 accent-au-red"
              />
              Next booking fails with SLOT_FULL (someone else got the court) (screen S08)
            </label>
          </div>
        </div>
      )}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-11 items-center gap-2 rounded-full border border-gold bg-gold-tint px-4 text-sm font-bold text-gold-dark shadow-lg hover:bg-white"
      >
        <FlaskConical aria-hidden="true" size={18} strokeWidth={2} />
        Mock persona
      </button>
    </div>
  );
}
