/**
 * The terms and conditions the mock serves (`GET /terms`, #150): a copy of `TERMS_VERSION` and
 * `TERMS_RULES` in backend/app/services/terms.py. backend/tests/unit/test_terms.py reads this file
 * and fails when the two differ, so change both together.
 */
import type { AdminTerms, Terms } from '@/lib/api/types';
import { toIstDateString, toIstTimeString } from '@/lib/time';

export const MOCK_TERMS: Terms = {
  version: '2026-12-21',
  rules: [
    'Sports facilities are for current Ahmedabad University students and employees only. You can book once your ID check is approved. Outsiders are not allowed in the sports complex.',
    'Book only for yourself, using your own University account, and carry your University ID card at all times: staff may ask to see it.',
    'Each booking is for one hour. Keep to the booking limits shown in the app: how many bookings you can make a day, when booking opens and until when you can cancel.',
    'Arrive on time. If you cannot come, cancel in the app so that others can use the court.',
    'Wear proper sports attire and suitable sports shoes. Use non-marking shoes on indoor courts; shoes with spikes or heels are not allowed on courts.',
    'Follow the rules of the game and of each facility. Food is not allowed on the courts and grounds; only non-PET water bottles are permitted.',
    'Liquor, cigarettes, drugs and other intoxicants are prohibited in the sports complex.',
    "Vandalism, physical altercations, unsafe conduct and inappropriate behaviour are not tolerated and are dealt with under the University's discipline policy.",
    'Use facilities and equipment with care. Misuse or damage may lead to penalties, including paying the replacement cost. The app records who booked each court and when, and the Sports Office may use these records if damage or an incident is reported.',
    'The University is not responsible for the loss or theft of personal belongings. Use the lockers in the University Centre.',
    'The Sports Office may block a court or cancel a booking for team training, competitions, events, maintenance or safety, and will email you when this happens. Courts are closed when the surface is wet.',
    'If you break these rules, the University may suspend your access to the sports facilities.',
    'You accept these terms each time you send your ID card photos, including when you renew.',
  ],
};

/**
 * Locked rules, like `LOCKED_RULES` in backend/app/services/terms.py. None since #291
 * (19 Dec 2026, #89): the alumni sentence left the default text and Super admins edit every rule.
 */
export const MOCK_LOCKED_RULES: readonly string[] = [];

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
