/**
 * The terms and conditions the mock serves (`GET /terms`, #150): a copy of `TERMS_VERSION` and
 * `TERMS_RULES` in backend/app/services/terms.py. backend/tests/unit/test_terms.py reads this file
 * and fails when the two differ, so change both together.
 */
import type { AdminTerms, Terms } from '@/lib/api/types';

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

/** Rules a Super admin published in this session (`POST /admin/terms`); `null` until then. */
let published: (Terms & { published_at: string; published_by_name: string | null }) | null = null;

/** What students accept now: the latest published version, else the built-in one. */
export function currentMockTerms(): Terms {
  return published ? { version: published.version, rules: [...published.rules] } : MOCK_TERMS;
}

/** The `GET /admin/terms` body. */
export function adminMockTerms(): AdminTerms {
  return published
    ? { ...published, rules: [...published.rules] }
    : { ...MOCK_TERMS, published_at: null, published_by_name: null };
}

/** Publish `rules` as the next version (the date, then `.2`, `.3` for later ones that day). */
export function publishMockTerms(rules: string[], by: string | null, now: Date): AdminTerms {
  const taken = new Set([MOCK_TERMS.version, published?.version]);
  const day = now.toISOString().slice(0, 10);
  let version = day;
  for (let n = 2; taken.has(version); n++) version = `${day}.${n}`;
  published = { version, rules, published_at: now.toISOString(), published_by_name: by };
  return adminMockTerms();
}

export function resetMockTerms(): void {
  published = null;
}
