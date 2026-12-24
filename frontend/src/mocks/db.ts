/**
 * In-memory mock database with a realistic seed for TODAY (IST, mock clock).
 * Rebuilt on every page load; mutations last until reload. Shapes mirror
 * docs/03-architecture/database.md. One booking takes the whole court (capacity 1, decision #61).
 *
 * Page agents: read/write `db.*` from your handlers; add seed rows here if your screen needs them.
 */
import type {
  AuditEntry,
  EmailOutboxItem,
  JobRunSummary,
  BlockRecurrence,
  BookingStatus,
  RejectionCode,
  Role,
  Settings,
  Sport,
  Venue,
  VerificationStatus,
  Weekday,
} from '@/lib/api/types';
import { VERIFICATION_EXPIRED } from '@/lib/cancellationReason';
import { addDays, addMinutes, istDateTime, istWeekday } from '@/lib/time';
import { mockToday } from './clock';
import { MOCK_TERMS, resetMockTerms } from './terms';

/* ───────────────────────────── Row types ───────────────────────────── */

export interface DbUser {
  id: string;
  email: string;
  /** Null for staff added by email who have not signed in yet. */
  full_name: string | null;
  role: Role;
  verification_status: VerificationStatus;
  onboarding_complete: boolean;
  verified_until: string | null;
  /** Reason the student reads after a rejection (status REVOKED). */
  rejection_reason: string | null;
  /** `reason_code` of the rejection; seeded rejections without one read as OTHER. */
  rejection_code?: RejectionCode | null;
  rejected_at: string | null;
  rejected_by_name: string | null;
  /**
   * `users.allow_reupload` (H16): whether a REVOKED student may send new photos themselves.
   * Undefined reads as true (the column defaults to true).
   */
  allow_reupload?: boolean;
  id_card_uploaded_at: string | null;
  /**
   * Mock-only: the photos sent with `POST /me/onboarding` (already compressed by the client).
   * `GET /admin/users/{id}/id-card/{side}` can serve these; seeded users have none (use idCardSvg).
   */
  id_card_photos?: { front: Blob; back: Blob };
  /** When the student ticked the storage consent (database.md `id_card_consent_at`). */
  id_card_consent_at?: string | null;
  /**
   * The last acceptance of the terms and its version (#150, ADR-014); both null until then and
   * cleared on every approval or renewal: the student accepts after their ID is approved.
   */
  terms_accepted_at: string | null;
  terms_version: string | null;
  /**
   * The last agreement to the privacy notice and its version (`privacy_versions`, or `built-in`
   * before the first publication). Product owner, 22 Dec 2026: stamped with the terms by
   * `POST /me/terms`; a new notice asks everyone again.
   */
  privacy_accepted_at: string | null;
  privacy_version: string | null;
  is_resubmission: boolean;
  approved_by_name: string | null;
  approved_at: string | null;
  created_at: string;
  /** NULL = never signed in (e.g. staff added by email). */
  last_sign_in_at: string | null;
}

export interface DbBooking {
  id: string;
  user_id: string;
  venue_id: number;
  sport_id: number;
  booking_date: string;
  start_time: string;
  end_time: string;
  status: BookingStatus;
  cancellation_reason: string | null;
  /** When it was cancelled (`bookings.cancelled_at`, migration 0026); null/absent otherwise. */
  cancelled_at?: string | null;
  /** Always 1: one booking takes the whole court. */
  spot_no: number;
  /** Total party size (1 + companions) entered at booking time; optional in mock seed rows. */
  player_count?: number | null;
  created_at: string;
  /**
   * The block row whose save cancelled this booking (`bookings.cancelled_by_block_id`, #58, G39),
   * so "N students told by email" stays right after the block's reason is edited.
   */
  cancelled_by_block_id?: string | null;
}

export interface DbBlock {
  id: string;
  venue_id: number;
  recurrence_group_id: string | null;
  /** Mock-only: how the series was created (the real table stores just recurrence_group_id). */
  recurrence: BlockRecurrence | null;
  block_date: string;
  start_time: string;
  end_time: string;
  reason: string;
  created_by_name: string;
  created_at: string;
}

export type DbSport = Omit<Sport, 'venues'>;

export interface MockDb {
  settings: Settings;
  sports: DbSport[];
  venues: Venue[];
  users: DbUser[];
  bookings: DbBooking[];
  blocks: DbBlock[];
  audit: AuditEntry[];
  /** Email outbox rows (#81); empty by default, tests seed FAILED ones. */
  emailOutbox: EmailOutboxItem[];
  jobRuns: JobRunSummary[];
  /**
   * Published privacy notices (the API's `privacy_versions`, 21 Dec 2026), oldest first. Empty in
   * the seed: `/privacy` shows the built-in notice until a Super admin publishes one. Kept here so
   * `resetDb()` forgets them like everything else.
   */
  privacyVersions: DbPrivacyVersion[];
}

export interface DbPrivacyVersion {
  version: string;
  body: string;
  published_at: string;
  published_by_name: string | null;
}

/** The API's `BUILT_IN_PRIVACY_VERSION`: the notice version before the first publication. */
export const MOCK_BUILT_IN_PRIVACY_VERSION = 'built-in';

/* ───────────────────────────── Helpers ───────────────────────────── */

let idCounter = 0;
/** Unique id for new rows (`newId('b')` → "b-1042"). */
export function newId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${1000 + idCounter}`;
}

/** Deterministic PRNG so the seed is the same on every load. */
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function emailFor(name: string): string {
  return `${name
    .toLowerCase()
    .replace(/[^a-z ]/g, '')
    .trim()
    .replace(/\s+/g, '.')}@ahduni.edu.in`;
}

function baseUser(partial: Partial<DbUser> & Pick<DbUser, 'id' | 'full_name' | 'role'>): DbUser {
  const user: DbUser = {
    email: partial.full_name ? emailFor(partial.full_name) : '',
    verification_status: 'APPROVED',
    onboarding_complete: true,
    verified_until: null,
    rejection_reason: null,
    rejected_at: null,
    rejected_by_name: null,
    id_card_uploaded_at: null,
    is_resubmission: false,
    approved_by_name: null,
    approved_at: null,
    created_at: '2026-07-20T10:00:00+05:30',
    last_sign_in_at: '2026-12-01T09:00:00+05:30',
    terms_accepted_at: null,
    terms_version: null,
    privacy_accepted_at: null,
    privacy_version: null,
    ...partial,
  };
  // A student with photos accepted the current terms a minute before sending them (the rules come
  // before the photos, ADR-014), unless the seed says otherwise: so a rejected or expired student
  // must accept again before sending new photos. Staff, and students who have not started, have
  // accepted nothing.
  if (user.role === 'student' && !('terms_version' in partial)) {
    if ('terms_accepted_at' in partial) {
      user.terms_version = user.terms_accepted_at ? MOCK_TERMS.version : null;
    } else if (user.id_card_uploaded_at) {
      user.terms_accepted_at = new Date(
        Date.parse(user.id_card_uploaded_at) - 60_000,
      ).toISOString();
      user.terms_version = MOCK_TERMS.version;
    } else if (user.verification_status === 'APPROVED') {
      user.terms_accepted_at = user.approved_at ?? user.created_at;
      user.terms_version = MOCK_TERMS.version;
    }
  }
  // The same tick agreed to the privacy notice (the built-in one in the seed), unless the seed
  // says otherwise (22 Dec 2026).
  if (!('privacy_version' in partial) && user.terms_accepted_at) {
    user.privacy_accepted_at = user.terms_accepted_at;
    user.privacy_version = MOCK_BUILT_IN_PRIVACY_VERSION;
  }
  return user;
}

/* ───────────────────────────── Seed ───────────────────────────── */

const SETTINGS_DEFAULTS: Settings = {
  opening_time: '08:00',
  closing_time: '21:00',
  slot_duration_mins: 60,
  block_granularity_mins: 15,
  max_block_series_days: 183,
  quota_scope: 'per_sport',
  default_daily_quota: 1,
  max_courts_per_day: null,
  walk_in_cutoff_mins: 15,
  enable_self_cancellation: true,
  self_cancel_cutoff_mins: 30,
  advance_booking_days: 0,
  // ADR-012: everyone renews every 6 months (the seed writes 6, editable on Booking rules).
  verification_validity_months: 6,
  expiry_reminder_days: 30,
  updated_by_name: 'Sonia Mehta',
  updated_at: '2026-12-01T11:30:00+05:30',
};

const SPORTS: DbSport[] = [
  {
    id: 1,
    name: 'Badminton',
    is_active: true,
    daily_quota_override: null,
    slot_duration_override: null,
  },
  {
    id: 4,
    name: 'Squash',
    is_active: true,
    daily_quota_override: null,
    slot_duration_override: null,
  },
  {
    id: 2,
    name: 'Table tennis',
    is_active: true,
    daily_quota_override: null,
    slot_duration_override: null,
  },
  {
    id: 5,
    name: 'Futsal',
    is_active: true,
    daily_quota_override: null,
    slot_duration_override: null,
  },
  {
    id: 6,
    name: 'Football',
    is_active: true,
    daily_quota_override: null,
    slot_duration_override: null,
  },
  {
    id: 7,
    name: 'Basketball',
    is_active: true,
    daily_quota_override: null,
    slot_duration_override: null,
  },
  {
    id: 3,
    name: 'Lawn tennis',
    is_active: true,
    daily_quota_override: null,
    slot_duration_override: null,
  },
  {
    id: 8,
    name: 'Pickleball',
    is_active: true,
    daily_quota_override: null,
    slot_duration_override: null,
  },
  {
    id: 9,
    name: 'Cricket',
    is_active: true,
    daily_quota_override: null,
    slot_duration_override: null,
  },
  {
    id: 10,
    name: 'Volleyball',
    is_active: true,
    daily_quota_override: null,
    slot_duration_override: null,
  },
];

/**
 * AU's sports and court counts as the user listed them on 18 Dec 2026 (Badminton 5, Squash 2,
 * Table tennis 2 tables, Futsal 1, Football 1 ground, Basketball 1, Lawn tennis 2, Pickleball 2,
 * Cricket 2 nets, Volleyball 2). Every court is booked whole by one student (capacity 1, decision
 * #61). Squash Court 3 is retired (H23): never bookable again.
 */
const VENUES: Venue[] = [
  { id: 1, sport_id: 1, name: 'Court 1', capacity: 1, is_active: true },
  { id: 2, sport_id: 1, name: 'Court 2', capacity: 1, is_active: true },
  { id: 3, sport_id: 1, name: 'Court 3', capacity: 1, is_active: true },
  { id: 4, sport_id: 1, name: 'Court 4', capacity: 1, is_active: true },
  { id: 8, sport_id: 1, name: 'Court 5', capacity: 1, is_active: true },
  { id: 5, sport_id: 2, name: 'Table 1', capacity: 1, is_active: true },
  { id: 6, sport_id: 2, name: 'Table 2', capacity: 1, is_active: true },
  { id: 7, sport_id: 3, name: 'Court 1', capacity: 1, is_active: true },
  { id: 9, sport_id: 3, name: 'Court 2', capacity: 1, is_active: true },
  { id: 10, sport_id: 4, name: 'Court 1', capacity: 1, is_active: true },
  { id: 11, sport_id: 4, name: 'Court 2', capacity: 1, is_active: true },
  { id: 21, sport_id: 4, name: 'Court 3', capacity: 1, is_active: false },
  { id: 12, sport_id: 5, name: 'Court 1', capacity: 1, is_active: true },
  { id: 13, sport_id: 6, name: 'Ground 1', capacity: 1, is_active: true },
  { id: 14, sport_id: 7, name: 'Court 1', capacity: 1, is_active: true },
  { id: 15, sport_id: 8, name: 'Court 1', capacity: 1, is_active: true },
  { id: 16, sport_id: 8, name: 'Court 2', capacity: 1, is_active: true },
  { id: 17, sport_id: 9, name: 'Net 1', capacity: 1, is_active: true },
  { id: 18, sport_id: 9, name: 'Net 2', capacity: 1, is_active: true },
  { id: 19, sport_id: 10, name: 'Court 1', capacity: 1, is_active: true },
  { id: 20, sport_id: 10, name: 'Court 2', capacity: 1, is_active: true },
];

/**
 * Booked (1) or free (0) per hourly slot today (index 0 = 8:00 … 11 = 19:00). With the default
 * mock clock (2:20 PM) slots 0–5 are over and 6–11 show free / booked / closed.
 * null = covered by the "Practice" block (no bookings). Table 1 at 5 PM (index 9) is left free
 * for the approved persona's own booking.
 */
const TODAY_PATTERN: Record<number, (0 | 1 | null)[]> = {
  1: [1, 1, 1, 0, 0, 1, 1, 1, 0, 1, null, 1],
  2: [1, 1, 1, 0, 1, 1, 1, 0, 0, 1, null, 0],
  3: [0, 1, 0, 1, 1, 0, 1, 1, 1, 0, 1, 0],
  4: [0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 1, 1],
  8: [1, 0, 0, 1, 1, 1, 0, 1, 0, 1, 1, 0],
  5: [1, 1, 0, 1, 1, 0, 1, 1, 0, 0, 1, 0],
  6: [1, 0, 1, 1, 0, 1, 1, 0, 0, 1, 0, 1],
  7: [1, 0, 1, 1, 0, 1, 1, 0, 0, 1, 0, 1],
  9: [0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 1, 1],
  10: [1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  11: [0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 0],
  12: [1, 1, 0, 1, 1, 0, 0, 1, 1, 1, 1, 0],
  13: [0, 0, 1, 0, 1, 0, 1, 0, 1, 1, 1, 1],
  14: [1, 0, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1],
  15: [0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 1, 0],
  16: [1, 0, 1, 0, 0, 1, 1, 1, 0, 0, 1, 1],
  17: [1, 1, 0, 0, 1, 1, 0, 1, 1, 0, 0, 1],
  18: [0, 1, 1, 1, 0, 0, 1, 0, 1, 1, 0, 0],
  19: [1, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0],
  20: [0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 1],
};

const FIRST_NAMES = [
  'Arjun',
  'Priya',
  'Rahul',
  'Sneha',
  'Karan',
  'Aditya',
  'Nisha',
  'Siddharth',
  'Kavya',
  'Varun',
  'Tara',
  'Dev',
  'Ira',
  'Yash',
  'Zoya',
  'Manav',
  'Aisha',
  'Harsh',
  'Mihir',
  'Sana',
  'Jay',
  'Riddhi',
  'Om',
  'Krisha',
  'Parth',
  'Esha',
  'Nikhil',
  'Anika',
  'Rohan',
  'Maya',
];
const LAST_NAMES = ['Reddy', 'Nair', 'Verma', 'Kulkarni', 'Malhotra', 'Bhatt', 'Agarwal', 'Jain'];

const WAITING_STUDENTS: Array<{ id: string; name: string; hoursAgo: number }> = [
  { id: 'u-aarav', name: 'Aarav Patel', hoursAgo: 5 },
  { id: 'u-neha', name: 'Neha Sharma', hoursAgo: 7 },
  { id: 'u-kabir', name: 'Kabir Mehta', hoursAgo: 20 },
  { id: 'u-ishaan', name: 'Ishaan Rao', hoursAgo: 22 },
  { id: 'u-diya', name: 'Diya Joshi', hoursAgo: 26 },
  { id: 'u-meera', name: 'Meera Vora', hoursAgo: 30 },
  { id: 'u-riya', name: 'Riya Shah', hoursAgo: 49 },
];

function createSeed(): MockDb {
  const today = mockToday();
  const yesterday = addDays(today, -1);
  const at = (date: string, hhmm: string) => istDateTime(date, hhmm);

  /* Users ---------------------------------------------------------------- */
  const users: DbUser[] = [];

  // Staff
  users.push(
    baseUser({
      id: 'u-sonia',
      full_name: 'Sonia Mehta',
      role: 'super_admin',
      last_sign_in_at: at(today, '08:45'),
    }),
    baseUser({
      id: 'u-ravi',
      full_name: 'Ravi Kumar',
      role: 'admin',
      last_sign_in_at: at(today, '07:58'),
      // Has booked a court for himself before, so he accepted the rules (ADR-017); Sonia has not
      // yet and is asked on her first "Book a court".
      terms_accepted_at: at(addDays(today, -3), '18:00'),
      terms_version: MOCK_TERMS.version,
    }),
    baseUser({
      id: 'u-pooja',
      full_name: 'Pooja Desai',
      role: 'admin',
      last_sign_in_at: at(yesterday, '17:10'),
    }),
    baseUser({
      id: 'u-kunal',
      full_name: null,
      email: 'kunal.shah@ahduni.edu.in',
      role: 'admin',
      created_at: at(addDays(today, -2), '15:20'),
      last_sign_in_at: null,
    }),
  );

  // Personas
  users.push(
    baseUser({
      id: 'u-student-new',
      full_name: 'Tanvi Kapoor',
      role: 'student',
      verification_status: 'PENDING',
      onboarding_complete: false,
      created_at: at(today, '13:55'),
    }),
    baseUser({
      id: 'u-student-rejected',
      full_name: 'Rohan Gupta',
      role: 'student',
      verification_status: 'REVOKED',
      id_card_uploaded_at: at(addDays(today, -2), '19:30'),
      rejection_reason:
        'The photo is blurry or too dark to read. Retake it in good light with all 4 corners showing.',
      rejected_at: at(yesterday, '16:40'),
      rejected_by_name: 'Pooja Desai',
    }),
    baseUser({
      id: 'u-student-approved',
      full_name: 'Ananya Iyer',
      role: 'student',
      verified_until: '2027-05-31',
      id_card_uploaded_at: '2026-08-02T10:15:00+05:30',
      approved_by_name: 'Ravi Kumar',
      approved_at: '2026-08-02T15:00:00+05:30',
      terms_accepted_at: '2026-08-02T15:20:00+05:30',
    }),
    // Accepted an earlier version of the rules: asked to agree to the new one before booking
    // (ADR-014; approval itself does not ask).
    baseUser({
      id: 'u-student-terms',
      full_name: 'Meher Shah',
      role: 'student',
      verified_until: '2027-06-17',
      id_card_uploaded_at: at(today, '09:10'),
      approved_by_name: 'Ravi Kumar',
      approved_at: at(today, '11:05'),
      terms_accepted_at: at(today, '09:00'),
      terms_version: '2026-12-14',
    }),
    baseUser({
      id: 'u-student-expired',
      full_name: 'Vikram Nair',
      role: 'student',
      verification_status: 'EXPIRED',
      verified_until: yesterday,
      id_card_uploaded_at: '2026-01-10T09:00:00+05:30',
      approved_by_name: 'Ravi Kumar',
      approved_at: '2026-01-10T12:00:00+05:30',
    }),
  );

  // 7 students waiting for an ID check (Aarav is also the "Student – waiting" persona)
  for (const w of WAITING_STUDENTS) {
    const submitted = addMinutes(at(today, '14:00'), -w.hoursAgo * 60).toISOString();
    users.push(
      baseUser({
        id: w.id,
        full_name: w.name,
        role: 'student',
        verification_status: 'PENDING',
        id_card_uploaded_at: submitted,
        created_at: submitted,
        is_resubmission: w.id === 'u-ishaan',
      }),
    );
  }

  // Approved students whose access ends within 30 days (ID checks → "Expiring soon").
  for (const [id, name, days] of [
    ['u-expiring-1', 'Farhan Qureshi', 9],
    ['u-expiring-2', 'Lavanya Pillai', 23],
  ] as const) {
    users.push(
      baseUser({
        id,
        full_name: name,
        role: 'student',
        verified_until: addDays(today, days),
        id_card_uploaded_at: '2026-06-20T11:00:00+05:30',
        approved_by_name: 'Ravi Kumar',
        approved_at: '2026-06-20T15:30:00+05:30',
        terms_accepted_at: '2026-06-20T16:00:00+05:30',
      }),
    );
  }

  // Approved student pool who fill the courts
  const pool: DbUser[] = [];
  const rand = mulberry32(42);
  LAST_NAMES.forEach((last, li) => {
    FIRST_NAMES.forEach((first, fi) => {
      if ((fi + li) % 2 !== 0) return; // 120 unique names
      pool.push(
        baseUser({
          id: `u-p${pool.length + 1}`,
          full_name: `${first} ${last}`,
          role: 'student',
          verified_until: '2027-05-31',
          approved_by_name: rand() > 0.5 ? 'Ravi Kumar' : 'Pooja Desai',
          approved_at: '2026-08-05T12:00:00+05:30',
          terms_accepted_at: '2026-08-05T13:00:00+05:30',
        }),
      );
    });
  });
  users.push(...pool);

  /* Bookings ------------------------------------------------------------- */
  const bookings: DbBooking[] = [];
  const sportOf = (venueId: number) => VENUES.find((v) => v.id === venueId)!.sport_id;
  // Each sport starts at a different student, so the same names don't repeat across sports.
  const sportCursor: Record<number, number> = Object.fromEntries(
    SPORTS.map((sport, index) => [sport.id, index * 37]),
  );

  function addBooking(b: Omit<DbBooking, 'id' | 'sport_id' | 'spot_no'> & Partial<DbBooking>) {
    bookings.push({ id: newId('b'), sport_id: sportOf(b.venue_id), spot_no: 1, ...b });
  }

  // Today
  for (const [venueKey, pattern] of Object.entries(TODAY_PATTERN)) {
    const venueId = Number(venueKey);
    const sportId = sportOf(venueId);
    pattern.forEach((booked, index) => {
      if (!booked) return;
      const start = at(today, `${String(8 + index).padStart(2, '0')}:00`);
      const end = at(today, `${String(9 + index).padStart(2, '0')}:00`);
      const student = pool[sportCursor[sportId] % pool.length];
      sportCursor[sportId] += 1;
      addBooking({
        user_id: student.id,
        venue_id: venueId,
        booking_date: today,
        start_time: start,
        end_time: end,
        status: 'CONFIRMED',
        cancellation_reason: null,
        created_at: addMinutes(start, -90 - (index % 4) * 7).toISOString(),
      });
    });
  }
  // Pooja (Admin) played Badminton Court 1 yesterday at 6 PM, booked for herself (ADR-017):
  // History marks it "Staff" (open item 35). Its Activity log row below is what makes it a staff
  // booking. Not a persona's, so the staff personas' own bookings and quota start empty.
  const staffBookingId = 'b-pooja-staff';
  addBooking({
    id: staffBookingId,
    user_id: 'u-pooja',
    venue_id: 1,
    booking_date: yesterday,
    start_time: at(yesterday, '18:00'),
    end_time: at(yesterday, '19:00'),
    status: 'CONFIRMED',
    cancellation_reason: null,
    created_at: at(yesterday, '07:40'),
  });
  // A self-cancelled booking today (does not count as booked).
  addBooking({
    user_id: pool[7].id,
    venue_id: 3,
    booking_date: today,
    start_time: at(today, '16:00'),
    end_time: at(today, '17:00'),
    status: 'CANCELLED_BY_USER',
    cancellation_reason: null,
    created_at: at(today, '09:30'),
    cancelled_at: at(today, '11:10'),
  });

  // The approved persona: one court today (Table tennis, Table 1, 5 PM) + some history.
  const ananya = 'u-student-approved';
  addBooking({
    user_id: ananya,
    venue_id: 5,
    booking_date: today,
    start_time: at(today, '17:00'),
    end_time: at(today, '18:00'),
    status: 'CONFIRMED',
    cancellation_reason: null,
    created_at: at(today, '10:05'),
  });
  addBooking({
    user_id: ananya,
    venue_id: 2,
    booking_date: addDays(today, -3),
    start_time: at(addDays(today, -3), '18:00'),
    end_time: at(addDays(today, -3), '19:00'),
    status: 'CONFIRMED',
    cancellation_reason: null,
    created_at: at(addDays(today, -3), '12:10'),
  });
  addBooking({
    user_id: ananya,
    venue_id: 7,
    booking_date: addDays(today, -5),
    start_time: at(addDays(today, -5), '08:00'),
    end_time: at(addDays(today, -5), '09:00'),
    status: 'CANCELLED_BY_USER',
    cancellation_reason: null,
    created_at: at(addDays(today, -5), '07:20'),
    cancelled_at: at(addDays(today, -5), '07:45'),
  });
  addBooking({
    user_id: ananya,
    venue_id: 1,
    booking_date: addDays(today, -8),
    start_time: at(addDays(today, -8), '18:00'),
    end_time: at(addDays(today, -8), '19:00'),
    status: 'CANCELLED_BY_ADMIN',
    cancellation_reason: 'Practice',
    created_at: at(addDays(today, -8), '11:00'),
    // Cancelled before migration 0026: no time on record, so My bookings signs "Sports office".
    cancelled_at: null,
  });
  // Yesterday's game cancelled by the office (S09 "Cancelled by office" card with the reason).
  addBooking({
    user_id: ananya,
    venue_id: 2,
    booking_date: yesterday,
    start_time: at(yesterday, '18:00'),
    end_time: at(yesterday, '19:00'),
    status: 'CANCELLED_BY_ADMIN',
    cancellation_reason: 'Court closed for inter-college practice. Sorry!',
    created_at: at(yesterday, '09:40'),
    cancelled_at: at(yesterday, '14:15'),
  });

  // The expired persona: tonight's booking was cancelled by the expiry sweep (no email that day).
  addBooking({
    user_id: 'u-student-expired',
    venue_id: 7,
    booking_date: today,
    start_time: at(today, '19:00'),
    end_time: at(today, '20:00'),
    status: 'CANCELLED_BY_ADMIN',
    cancellation_reason: VERIFICATION_EXPIRED,
    created_at: at(addDays(today, -2), '18:30'),
    // The nightly sweep, just after midnight.
    cancelled_at: at(today, '00:05'),
  });

  // Previous 7 days for History & export
  const histRand = mulberry32(7);
  for (let daysAgo = 1; daysAgo <= 7; daysAgo += 1) {
    const date = addDays(today, -daysAgo);
    for (const venue of VENUES.filter((v) => v.is_active)) {
      for (let hour = 8; hour < 20; hour += 1) {
        if (histRand() < 0.4) continue; // court left free
        const roll = histRand();
        const status: BookingStatus =
          roll < 0.85 ? 'CONFIRMED' : roll < 0.94 ? 'CANCELLED_BY_USER' : 'CANCELLED_BY_ADMIN';
        const student = pool[Math.floor(histRand() * pool.length)];
        const start = at(date, `${String(hour).padStart(2, '0')}:00`);
        addBooking({
          user_id: student.id,
          venue_id: venue.id,
          booking_date: date,
          start_time: start,
          end_time: at(date, `${String(hour + 1).padStart(2, '0')}:00`),
          status,
          cancellation_reason: status === 'CANCELLED_BY_ADMIN' ? 'Court maintenance' : null,
          created_at: addMinutes(start, -120).toISOString(),
          cancelled_at: status === 'CONFIRMED' ? null : addMinutes(start, -60).toISOString(),
        });
      }
    }
  }

  /* Blocks --------------------------------------------------------------- */
  const blocks: DbBlock[] = [];
  const todayWd = istWeekday(at(today, '12:00'));
  const practiceWeekdays = [
    ...new Set([todayWd, (todayWd + 2) % 7, (todayWd + 4) % 7]),
  ].sort() as Weekday[];
  const practiceRecurrence: BlockRecurrence = {
    weekdays: practiceWeekdays,
    from_date: addDays(today, -7),
    to_date: addDays(today, 90),
  };
  for (let offset = -7; offset <= 28; offset += 1) {
    const date = addDays(today, offset);
    if (!practiceWeekdays.includes(istWeekday(at(date, '12:00')) as Weekday)) continue;
    for (const venueId of [1, 2]) {
      blocks.push({
        id: newId('blk'),
        venue_id: venueId,
        recurrence_group_id: 'rg-practice',
        recurrence: practiceRecurrence,
        block_date: date,
        start_time: at(date, '18:00'),
        end_time: at(date, '19:00'),
        reason: 'Practice',
        created_by_name: 'Sonia Mehta',
        created_at: at(addDays(today, -10), '10:30'),
      });
    }
  }
  const tomorrow = addDays(today, 1);
  blocks.push({
    id: newId('blk'),
    venue_id: 7,
    recurrence_group_id: null,
    recurrence: null,
    block_date: tomorrow,
    start_time: at(tomorrow, '08:00'),
    end_time: at(tomorrow, '12:00'),
    reason: 'Inter-college tournament',
    created_by_name: 'Sonia Mehta',
    created_at: at(today, '09:00'),
  });
  // Blocks page: a block in 2 days that cancelled 2 students' bookings ("2 students told by email").
  const inTwoDays = addDays(today, 2);
  const practiceBlockId = newId('blk');
  blocks.push({
    id: practiceBlockId,
    venue_id: 2,
    recurrence_group_id: null,
    recurrence: null,
    block_date: inTwoDays,
    start_time: at(inTwoDays, '16:00'),
    end_time: at(inTwoDays, '18:00'),
    reason: 'Inter-college practice',
    created_by_name: 'Sonia Mehta',
    created_at: at(today, '10:15'),
  });
  for (const [index, hour] of [16, 17].entries()) {
    addBooking({
      user_id: pool[21 + index].id,
      venue_id: 2,
      booking_date: inTwoDays,
      start_time: at(inTwoDays, `${hour}:00`),
      end_time: at(inTwoDays, `${hour + 1}:00`),
      status: 'CANCELLED_BY_ADMIN',
      cancellation_reason: 'Inter-college practice',
      cancelled_by_block_id: practiceBlockId,
      created_at: at(today, '08:30'),
      cancelled_at: at(today, '08:45'),
    });
  }

  /* Activity log ---------------------------------------------------------- */
  const audit: AuditEntry[] = [
    entry(
      'u-sonia',
      'Sonia Mehta',
      'super_admin',
      'BLOCK_CREATED',
      'block',
      'blk-tournament',
      'Lawn tennis · Court 1',
      'Sonia Mehta closed Lawn tennis Court 1 tomorrow 8 AM – 12 PM for "Inter-college tournament".',
      { after: { reason: 'Inter-college tournament' } },
      at(today, '09:00'),
    ),
    entry(
      'u-ravi',
      'Ravi Kumar',
      'admin',
      'ID_APPROVED',
      'user',
      'u-p12',
      'Kavya Verma',
      "Ravi Kumar approved Kavya Verma's ID.",
      { after: { verification_status: 'APPROVED' } },
      at(today, '08:20'),
    ),
    entry(
      'u-pooja',
      'Pooja Desai',
      'admin',
      'ID_REJECTED',
      'user',
      'u-student-rejected',
      'Rohan Gupta',
      "Pooja Desai rejected Rohan Gupta's ID photos: blurry or dark photo.",
      { reason: 'The photo is blurry or too dark to read.' },
      at(yesterday, '16:40'),
    ),
    entry(
      'u-pooja',
      'Pooja Desai',
      'admin',
      'BOOKING_CANCELLED_BY_STAFF',
      'booking',
      'b-cancel-1',
      'Table tennis · Table 2, 5 PM',
      "Pooja Desai cancelled a player's booking on Table 2 (5 PM): Table needs repair.",
      { reason: 'Table needs repair' },
      at(yesterday, '15:05'),
    ),
    entry(
      'u-sonia',
      'Sonia Mehta',
      'super_admin',
      'STAFF_ADDED',
      'staff',
      'u-kunal',
      'kunal.shah@ahduni.edu.in',
      'Sonia Mehta added kunal.shah@ahduni.edu.in as Admin.',
      { after: { role: 'admin' } },
      at(addDays(today, -2), '15:20'),
    ),
    entry(
      'u-sonia',
      'Sonia Mehta',
      'super_admin',
      'VENUE_UPDATED',
      'venue',
      '21',
      'Squash · Court 3',
      'Sonia Mehta closed Squash Court 3 for new bookings.',
      { before: { is_active: true }, after: { is_active: false } },
      at(addDays(today, -6), '10:10'),
    ),
    entry(
      'u-sonia',
      'Sonia Mehta',
      'super_admin',
      'SETTINGS_UPDATED',
      'settings',
      '1',
      'Booking rules',
      'Sonia Mehta changed "Students can cancel up to" from 60 to 30 minutes.',
      { before: { self_cancel_cutoff_mins: 60 }, after: { self_cancel_cutoff_mins: 30 } },
      '2026-12-01T11:30:00+05:30',
    ),
    entry(
      'u-sonia',
      'Sonia Mehta',
      'super_admin',
      'BLOCK_CREATED',
      'block',
      'rg-practice',
      'Badminton · Courts 1–2',
      'Sonia Mehta closed Badminton Courts 1–2, 6–7 PM on repeat for "Practice".',
      { after: { reason: 'Practice', weekdays: practiceWeekdays } },
      at(addDays(today, -10), '10:30'),
    ),
    entry(
      'u-sonia',
      'Sonia Mehta',
      'super_admin',
      'STAFF_ADDED',
      'staff',
      'u-pooja',
      'Pooja Desai',
      'Sonia Mehta added pooja.desai@ahduni.edu.in as Admin.',
      { after: { role: 'admin' } },
      '2026-09-01T10:00:00+05:30',
    ),
    entry(
      'u-pooja',
      'Pooja Desai',
      'admin',
      'BOOKING_STAFF_SELF_CREATED',
      'booking',
      staffBookingId,
      'Badminton Court 1',
      'Pooja Desai booked Badminton Court 1 for themselves',
      { after: { status: 'CONFIRMED', spot_no: 1 } },
      at(yesterday, '07:40'),
    ),
  ];

  return {
    settings: { ...SETTINGS_DEFAULTS },
    sports: SPORTS.map((s) => ({ ...s })),
    venues: VENUES.map((v) => ({ ...v })),
    users,
    bookings,
    blocks,
    audit,
    emailOutbox: [],
    jobRuns: [],
    privacyVersions: [],
  };
}

function entry(
  actorId: string,
  actorName: string,
  actorRole: Role,
  action: string,
  targetType: string,
  targetId: string,
  targetLabel: string,
  summary: string,
  details: AuditEntry['details'],
  createdAt: string,
): AuditEntry {
  return {
    id: newId('a'),
    actor_id: actorId,
    actor_name: actorName,
    // The role at the time (G32); the Activity log handler fills in email and current role.
    actor_role: actorRole,
    action_type: action,
    target_type: targetType,
    target_id: targetId,
    target_label: targetLabel,
    summary,
    details,
    created_at: createdAt,
  };
}

export const db: MockDb = createSeed();

/**
 * A staff member's own booking (ADR-017, open item 35), as the API decides it
 * (app/repositories/staff_bookings.py): its holder wrote a `BOOKING_STAFF_SELF_CREATED` row for
 * it. Read from the Activity log, so a later role change does not move the mark.
 */
export function isStaffBooking(booking: Pick<DbBooking, 'id' | 'user_id'>): boolean {
  return db.audit.some(
    (row) =>
      row.action_type === 'BOOKING_STAFF_SELF_CREATED' &&
      row.target_type === 'booking' &&
      row.target_id === booking.id &&
      row.actor_id === booking.user_id,
  );
}

/** Rebuild the seed (used by tests). */
export function resetDb(): void {
  resetMockTerms();
  Object.assign(db, createSeed());
}

/** Append an Activity log row (every staff mutation must call this). */
export function logAudit(
  input: Omit<AuditEntry, 'id' | 'created_at'> & { created_at?: string },
): AuditEntry {
  const row: AuditEntry = {
    ...input,
    id: newId('a'),
    created_at: input.created_at ?? new Date().toISOString(),
  };
  db.audit.unshift(row);
  return row;
}

/** Text for an SVG/XML text node or attribute. */
function xmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Placeholder ID-card image (SVG) for `GET /admin/users/{id}/id-card/{side}`.
 * Draws the student's name so staff screens have something realistic to compare.
 */
export function idCardSvg(user: DbUser, side: 'front' | 'back'): string {
  // Escaped: a name with "&" or "<" must not break the image or add elements to it.
  const name = xmlText(user.full_name ?? 'Unknown');
  const id = `AU${[...String(user.id)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9_000_000, 0) + 1_000_000}`;
  // The AU card is portrait (54 x 85.6 mm): drawn at x10. Layout only, no real card's details.
  const body =
    side === 'front'
      ? `<rect width="540" height="856" rx="34" fill="#FBFAF8" stroke="#D8D2CA" stroke-width="2"/>
         <path d="M0 34a34 34 0 0 1 34-34h472a34 34 0 0 1 34 34v136H0z" fill="#801214"/>
         <rect x="70" y="52" width="56" height="56" rx="4" fill="none" stroke="#fff" stroke-width="3"/>
         <text x="98" y="89" font-size="24" font-weight="700" fill="#fff" text-anchor="middle">AU</text>
         <text x="146" y="76" font-size="26" font-weight="700" fill="#fff">Ahmedabad</text>
         <text x="146" y="106" font-size="26" font-weight="700" fill="#fff">University</text>
         <rect x="170" y="220" width="200" height="236" rx="8" fill="#E4E0DB"/>
         <circle cx="270" cy="306" r="46" fill="#CFC9C1"/>
         <path d="M190 456c10-56 50-84 80-84s70 28 80 84z" fill="#CFC9C1"/>
         <text x="270" y="520" font-size="34" font-weight="700" fill="#1E2222" text-anchor="middle">${name}</text>
         <text x="270" y="562" font-size="22" fill="#5F6566" text-anchor="middle">Student</text>
         <text x="270" y="600" font-size="22" fill="#5F6566" text-anchor="middle">ID ${id}</text>
         <text x="270" y="640" font-size="20" fill="#939598" text-anchor="middle">Valid until 2027</text>`
      : `<rect width="540" height="856" rx="34" fill="#F3E3E3" stroke="#D8C6C6" stroke-width="2"/>
         <circle cx="270" cy="130" r="54" fill="#fff"/>
         <text x="270" y="141" font-size="30" font-weight="700" fill="#801214" text-anchor="middle">AU</text>
         <text x="270" y="236" font-size="22" fill="#5F2A2B" text-anchor="middle">If found, please return to</text>
         <text x="270" y="268" font-size="22" fill="#5F2A2B" text-anchor="middle">Ahmedabad University,</text>
         <text x="270" y="300" font-size="22" fill="#5F2A2B" text-anchor="middle">Navrangpura, Ahmedabad</text>
         <rect x="40" y="660" width="460" height="104" rx="6" fill="#fff"/>
         ${Array.from({ length: 34 }, (_, i) => `<rect x="${62 + i * 12.6}" y="676" width="${i % 3 === 0 ? 6 : 3}" height="56" fill="#1E2222"/>`).join('')}
         <text x="270" y="754" font-size="16" fill="#5F6566" text-anchor="middle">${id}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 856" width="540" height="856" font-family="sans-serif">
    ${body}
    <text x="270" y="830" font-size="17" fill="#939598" text-anchor="middle">Mock ID card, not a real document</text>
  </svg>`;
}
