import { istDateTime, toIstDateString } from '@/lib/time';

/**
 * Mock server clock. By default "now" starts at 14:20 IST today when the page loads and then
 * ticks in real time, so the seeded grid always shows a mix of past / open / full slots.
 * Change it from the persona menu (stored in localStorage).
 */
export type MockClockSetting = 'real' | '09:10' | '14:20' | '18:40';

export const CLOCK_OPTIONS: readonly { value: MockClockSetting; label: string }[] = [
  { value: '09:10', label: 'Morning (9:10 AM)' },
  { value: '14:20', label: 'Afternoon (2:20 PM)' },
  { value: '18:40', label: 'Evening (6:40 PM)' },
  { value: 'real', label: 'Real time' },
];

const CLOCK_KEY = 'au-mock-clock';

export function getClockSetting(): MockClockSetting {
  try {
    const stored = localStorage.getItem(CLOCK_KEY);
    return CLOCK_OPTIONS.some((o) => o.value === stored) ? (stored as MockClockSetting) : '14:20';
  } catch {
    return '14:20';
  }
}

export function setClockSetting(value: MockClockSetting): void {
  try {
    localStorage.setItem(CLOCK_KEY, value);
  } catch {
    // ignore (private mode)
  }
  offsetMs = computeOffset(value);
}

function computeOffset(setting: MockClockSetting): number {
  if (setting === 'real') return 0;
  const realNow = Date.now();
  const target = new Date(istDateTime(toIstDateString(realNow), setting)).getTime();
  return target - realNow;
}

let offsetMs = computeOffset(getClockSetting());

/** The mock server's "now". */
export function mockNow(): Date {
  return new Date(Date.now() + offsetMs);
}

export function mockToday(): string {
  return toIstDateString(mockNow());
}
