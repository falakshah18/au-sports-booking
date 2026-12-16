/**
 * The terms and conditions the mock serves (`GET /terms`, #150): a copy of `TERMS_VERSION` and
 * `TERMS_RULES` in backend/app/services/terms.py. backend/tests/unit/test_terms.py reads this file
 * and fails when the two differ, so change both together.
 */
import type { AdminTerms, Terms } from '@/lib/api/types';
import { toIstDateString, toIstTimeString } from '@/lib/time';

export const MOCK_TERMS: Terms = {
  version: '2026-12-14',
  rules: [
    'Only current Ahmedabad University students, faculty and staff whose ID check is approved may book and play.',
    'Alumni, past students and past faculty are not allowed to play; outside members and family are not allowed to play.',
    'Book only for yourself, and bring your AU ID card: staff may ask to see it at the court.',
    'Keep to the booking rules shown in the app: how many bookings a day, when you can book and until when you can cancel.',
    "Come on time. If you don't come, staff can mark you as a no-show.",
    "If you can't come, cancel in the app so someone else can play.",
    'The sports office may block a court or cancel a booking for an event, repairs or safety. We email you when that happens.',
    'If you break these rules, the sports office can stop your access.',
    'You accept these terms again each time you renew your ID check.',
  ],
};

/**
 * Locked (decided 16 Dec 2026, #89), like `LOCKED_RULES` in backend/app/services/terms.py: the
 * eligibility rule. Not part of the editable list; every published version starts with it.
 */
export const MOCK_LOCKED_RULES: readonly string[] = MOCK_TERMS.rules.filter((rule) =>
  rule.startsWith('Alumni, past students and past faculty'),
);

/** `rules` without the locked ones: what the editor edits (backend `editable_rules`). */
export function editableMockRules(rules: readonly string[]): string[] {
  return rules.filter((rule) => !MOCK_LOCKED_RULES.includes(rule));
}

/** Rules a Super admin published in this session (`POST /admin/terms`), oldest first. */
let published: (Terms & { published_at: string; published_by_name: string | null })[] = [];

const latest = () => published.at(-1) ?? null;

/** What students accept now: the latest published version, else the built-in one. */
export function currentMockTerms(): Terms {
  const row = latest();
  return row ? { version: row.version, rules: [...row.rules] } : MOCK_TERMS;
}

/** The `GET /admin/terms` body. */
export function adminMockTerms(): AdminTerms {
  const row = latest();
  const locked_rules = [...MOCK_LOCKED_RULES];
  return row
    ? { ...row, locked_rules, rules: editableMockRules(row.rules) }
    : {
        version: MOCK_TERMS.version,
        locked_rules,
        rules: editableMockRules(MOCK_TERMS.rules),
        published_at: null,
        published_by_name: null,
      };
}

/**
 * Publish the editable `rules` (the locked ones go first) as the next version, like `next_version` (backend/app/services/admin_terms.py):
 * the IST date, then `.2`, `.3` for later ones that day; never a version used before.
 */
export function publishMockTerms(rules: string[], by: string | null, now: Date): AdminTerms {
  const taken = new Set([MOCK_TERMS.version, ...published.map((row) => row.version)]);
  const day = toIstDateString(now);
  let version = day;
  for (let n = 2; taken.has(version); n++) version = `${day}.${n}`;
  published.push({
    version,
    rules: [...MOCK_LOCKED_RULES, ...rules],
    published_at: `${day}T${toIstTimeString(now)}:00+05:30`,
    published_by_name: by,
  });
  return adminMockTerms();
}

export function resetMockTerms(): void {
  published = [];
}
