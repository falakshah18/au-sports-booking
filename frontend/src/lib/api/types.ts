/**
 * API DTOs for the FastAPI backend (`/api/v1`).
 *
 * Contract: docs/03-architecture/api-design.md (+ database.md, error-handling.md, permissions.md).
 * Field names match the docs exactly. Where the docs are silent the choice is marked
 * `// TODO(contract): not in api-design.md` so the backend and frontend can settle it.
 * Conventions: snake_case fields, ISO 8601 timestamps with offset, dates `YYYY-MM-DD`,
 * wall-clock times `HH:MM` (IST).
 */

/* ───────────────────────────── Shared primitives ───────────────────────────── */

/** ISO 8601 timestamp with offset, e.g. `2026-12-11T14:00:00+05:30`. */
export type IsoDateTime = string;
/** Calendar date `YYYY-MM-DD` (IST). */
export type IsoDate = string;
/** Wall-clock time `HH:MM` (IST). */
export type HhMm = string;
/** 0 = Monday … 6 = Sunday (`weekdays: [0-6]`, Python `date.weekday()` convention). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Paginated list: `items`, `total`, `page`, `page_size` (history, audit logs). */
export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

/* ───────────────────────────── Users, roles & auth ───────────────────────────── */

/** Two staff roles: Super admin, and Admin (everything except the Booking rules page). */
export type StaffRole = 'super_admin' | 'admin';
export type Role = 'student' | StaffRole;

export const STAFF_ROLES: readonly StaffRole[] = ['super_admin', 'admin'];

export function isStaffRole(role: Role | null | undefined): role is StaffRole {
  return role === 'super_admin' || role === 'admin';
}

/** Staff rows are always `APPROVED` with `verified_until = null` (staff never expire). */
export type VerificationStatus = 'PENDING' | 'APPROVED' | 'REVOKED' | 'EXPIRED';

/**
 * `settings` embedded in `GET /me` — exactly the api-design.md list. `max_block_series_days` is
 * added by #174 (Block courts for Admins, who can't read `GET /admin/settings`); it is
 * optional until that lands, and the block form falls back to the documented default.
 * `verification_validity_months` (#148, ADR-012) is for the student "renews every N months" copy;
 * read it through `renewalMonths()` / `renewalEvery()`, which fall back to 6.
 */
export type PublicSettings = Partial<Pick<Settings, 'max_block_series_days'>> &
  Pick<
    Settings,
    | 'opening_time'
    | 'closing_time'
    | 'slot_duration_mins'
    | 'block_granularity_mins'
    | 'quota_scope'
    | 'max_courts_per_day'
    | 'enable_self_cancellation'
    | 'self_cancel_cutoff_mins'
    | 'advance_booking_days'
    | 'default_daily_quota'
    | 'walk_in_cutoff_mins'
    | 'verification_validity_months'
  >;

/** `GET /me` — the signed-in user. */
export interface Me {
  id: string;
  email: string;
  /** The API sends `null` only for staff who have not signed in yet; a signed-in user always has a name. */
  full_name: string;
  role: Role;
  verification_status: VerificationStatus;
  verified_until: IsoDate | null;
  onboarding_complete: boolean;
  settings: PublicSettings;
  /**
   * Effective permissions computed by the server from the role matrix,
   * as sorted lowercase values ("view_dashboard", "block_courts", …) — see `Permission` in
   * auth/permissions.ts. Students get `[]`. Read through `can()` / `useCan()`.
   */
  permissions: string[];
  /** When both ID photos were last sent (ISO 8601, IST; S04 "Sent"); null until then and for staff. */
  id_card_uploaded_at: IsoDateTime | null;
  /** Set only while REVOKED (S11); plain text, never HTML; no staff name. Null otherwise. */
  rejection: MeRejection | null;
  /**
   * The acceptance of the terms and conditions (#150). Students always; staff who can book courts
   * too (ADR-017: the same rules for everyone who plays). Null for a personal-account Super admin,
   * who never books.
   */
  terms: MeTerms | null;
  /**
   * Whether this account may book courts for itself (ADR-017, 19 Dec 2026): an approved,
   * onboarded student whose access has not ended, or a staff member (Super admin or Admin) signed
   * in with an @ahduni.edu.in account. False for a personal-account Super admin (an address in
   * `SUPER_ADMIN_EMAILS` outside AU) and for students who are not approved. Booking still needs
   * the current rules accepted (`terms.must_accept`). A UI hint only: the API checks every
   * booking.
   */
  can_book: boolean;
  /**
   * Re-verify page (S13, #43): the date access ended (`verified_until` while the effective status
   * is EXPIRED, also before the nightly sweep), else null; always null for staff.
   */
  expired_on: IsoDate | null;
  /** Bookings cancelled as `VERIFICATION_EXPIRED` dated after `expired_on`; 0 when not expired. */
  cancelled_after_expiry_count: number;
}

/**
 * `GET /me` `terms` (#150, G27; ADR-014): which version of the terms (`GET /terms`) is current,
 * which one the student last accepted and whether they must accept before they send ID photos.
 * For staff who can book (ADR-017) `must_accept` is simply "has not accepted the current version":
 * they accept on `/terms` before their first booking and again when new rules are published.
 */
export interface MeTerms {
  current_version: string;
  /** Null until the student first accepts. */
  accepted_version: string | null;
  accepted_at: IsoDateTime | null;
  /**
   * The privacy notice version everyone agrees to now (`GET /privacy` version: the published IST
   * date, or `built-in` before the first publication). Product owner, 22 Dec 2026 (amends
   * ADR-019): the same tick on `/terms` agrees to it, and `POST /me/terms` sends it back as
   * `privacy_version`.
   */
  privacy_current_version: string;
  /** Null until the user first agrees (and for accounts from before 22 Dec 2026). */
  privacy_accepted_version: string | null;
  privacy_accepted_at: IsoDateTime | null;
  /**
   * True when the student has not accepted the current version (never, or the Super admin
   * published new rules: any status), and, for a student who has not sent photos yet, a rejected
   * one and an expired one, when their acceptance is older than their last upload, rejection or
   * approval: the rules come BEFORE the photos every time, renewals included (ADR-014, 18 Dec
   * 2026). The app shows `/terms` first; `POST /me/onboarding` and `POST /bookings` answer 403
   * `TERMS_NOT_ACCEPTED` until they accept. An approval does not clear the acceptance. Also true,
   * whatever the status, while `privacy_accepted_version` is not `privacy_current_version` (never
   * agreed, or a Super admin published a new privacy notice since; 22 Dec 2026).
   */
  must_accept: boolean;
}

/**
 * `POST /me/terms` body (ADR-014): the student ticked "I have read and agree" on `/terms`.
 * `terms_version` is the version shown (`GET /terms`) and `privacy_version` the privacy notice
 * version (`GET /me` `terms.privacy_current_version`, 22 Dec 2026); one that is not current is
 * 400 INVALID_ONBOARDING, a missing one 422.
 */
export interface AcceptTermsInput {
  terms_accepted: true;
  terms_version: string;
  privacy_version: string;
}

/** `GET /terms` — the current terms and conditions: plain sentences, never HTML. */
export interface Terms {
  version: string;
  rules: string[];
}

/**
 * `GET`/`POST /admin/terms` (R3, #89): the rules students agree to now, and who published them.
 * `locked_rules` (empty today) would come first for students and can't be
 * edited or removed; `rules` are the editable ones.
 */
export interface AdminTerms extends Terms {
  locked_rules: string[];
  /** `null` for the built-in first version (nobody has published yet). */
  published_at: IsoDateTime | null;
  published_by_name: string | null;
}

/**
 * `GET /privacy` (anyone): the privacy notice a Super admin last published (21 Dec 2026), or
 * `body: null` with version `built-in` before the first publication, when the page shows its
 * built-in notice. `body` is plain text: `## ` starts a heading, `- ` a bullet, blank lines split
 * paragraphs.
 */
export interface PrivacyNotice {
  version: string;
  body: string | null;
  published_at: IsoDateTime | null;
}

/** `GET`/`POST /admin/privacy` (Super admins): the notice as the editor sees it. */
export interface AdminPrivacy extends PrivacyNotice {
  published_by_name: string | null;
}

export interface MeRejection {
  reason_code: 'PHOTO_UNCLEAR' | 'NOT_AU_ID' | 'NAME_MISMATCH' | 'OTHER';
  message: string;
  rejected_at: IsoDateTime | null;
  /**
   * Whether the student may send new photos themselves (decision H16, 14 Dec 2026). False: they
   * are told to visit the sports office, and `POST /me/onboarding` refuses new photos.
   */
  allow_reupload: boolean;
}

/** Why an ID was rejected (`reason_code`); the server stores a default message per code. */
export type RejectionCode = MeRejection['reason_code'];

/** A staff member named on a student: who approved (`approved_by`) or rejected. */
export interface StaffRef {
  id: string;
  /** Null for staff added by email who have not signed in yet. */
  full_name: string | null;
}

/** The `/me` rejection plus who rejected (staff may see it; students never do). */
export interface StudentRejection extends MeRejection {
  rejected_by: StaffRef | null;
}

/**
 * Which rule produced `proposed_verified_until`: always `validity_months` = approval date +
 * `verification_validity_months` (ADR-012: everyone renews every 6 months).
 */
export type ProposedUntilSource = 'validity_months';

/**
 * One student on the ID checks pages: an item of `GET /admin/users`, `GET /admin/users/{id}`,
 * and what approve / reject / correct return (api-design.md "ID Checks", `AdminStudent`).
 */
export interface AdminStudent {
  id: string;
  email: string;
  full_name: string | null;
  /** Effective status: an approval past `verified_until` reads `EXPIRED`. */
  verification_status: VerificationStatus;
  verified_until: IsoDate | null;
  /** When both ID photos were sent (IST); null until then. */
  id_card_uploaded_at: IsoDateTime | null;
  has_front_photo: boolean;
  has_back_photo: boolean;
  /** `GET /admin/users/{id}/id-card/{side}` (with the `/api/v1` prefix); null when missing. */
  front_photo_url: string | null;
  back_photo_url: string | null;
  approved_at: IsoDateTime | null;
  approved_by: StaffRef | null;
  /** Set only while `REVOKED`. */
  rejection: StudentRejection | null;
  /**
   * Set only while PENDING after a rejection or stopped access (the student re-applied): that
   * earlier reason, read-only ("Last time: …", decision G16). Cleared by an approval.
   */
  previous_rejection: StudentRejection | null;
  /** The end date approving now would store: today + `verification_validity_months` (ADR-012). */
  proposed_verified_until: IsoDate;
  proposed_verified_until_source: ProposedUntilSource;
}

/**
 * `GET /admin/users` — a page of students plus the waiting-queue header. `waiting_count` and
 * `oldest_waiting_since` always describe the `PENDING` queue, whatever the filter.
 */
export interface AdminStudentList extends Page<AdminStudent> {
  waiting_count: number;
  /** IST; null when nobody waits. */
  oldest_waiting_since: IsoDateTime | null;
}

export type IdCardSide = 'front' | 'back';

/** `POST /me/onboarding` multipart fields: the storage consent and both ID card photos. */
export interface OnboardingInput {
  consent: true;
  front_image: Blob;
  back_image: Blob;
}

/**
 * `PATCH /admin/users/{id}/status` — approve. `expected_status` makes a stale click a
 * `409 INVALID_STATUS_TRANSITION` (the queue always sends 'PENDING').
 */
export interface ApproveUserInput {
  status: 'APPROVED';
  /** Leave out to store `proposed_verified_until` (approval date + 6 months, ADR-012). */
  verified_until?: IsoDate | null;
  /** The status the approver saw; a stale click is `409 INVALID_STATUS_TRANSITION`. */
  expected_status?: VerificationStatus | null;
  /** `id_card_uploaded_at` of the photos the approver looked at; new photos since are
   *  `409 ID_PHOTOS_CHANGED`. The ID checks page always sends it. */
  expected_id_card_uploaded_at?: IsoDateTime | null;
}

/**
 * … or reject a waiting student's ID (#40) / stop an approved or expired student's access (#42).
 * `reason` is the exact text the student reads (5-300 visible characters), compulsory for every
 * `reason_code` (decision R1): the page sends the text it previewed.
 */
export interface RejectUserInput {
  status: 'REVOKED';
  reason_code?: RejectionCode | null;
  reason?: string | null;
  expected_status?: VerificationStatus | null;
  /**
   * May the student send new photos themselves (H16)? Left out or null: yes for a rejection, no
   * for stopping access (they are told to visit the sports office).
   */
  allow_reupload?: boolean | null;
  /** As on approve: new photos since are `409 ID_PHOTOS_CHANGED`. The ID checks review panel
   *  sends it; revoking access does not. */
  expected_id_card_uploaded_at?: IsoDateTime | null;
}

export type UpdateUserStatusInput = ApproveUserInput | RejectUserInput;

/**
 * `POST /admin/users/bulk-approve` (#41): 1-100 students, each once. `verified_until: null` gives
 * each approved student approval date + 6 months (ADR-012); a date is used for all of them.
 */
export interface BulkApproveInput {
  /** Each student with the `id_card_uploaded_at` of the photos the approver looked at (required). */
  students: { user_id: string; expected_id_card_uploaded_at: IsoDateTime }[];
  verified_until: IsoDate | null;
}

/**
 * Why a student in a bulk approval was left out (#41). Only that student is skipped. `NOT_PENDING`
 * also covers `REVOKED` / `EXPIRED` students, who are approved one at a time.
 */
export type BulkSkipReason = 'NOT_FOUND' | 'NOT_PENDING' | 'INCOMPLETE' | 'PHOTOS_CHANGED';

/** Where an approved student's `verified_until` came from: the 6-month rule or the picked date. */
export type VerifiedUntilSource = 'validity_months' | 'manual';

/** One student the bulk approval approved, with the date they can book until. */
export interface BulkApprovedStudent {
  id: string;
  full_name: string | null;
  verified_until: IsoDate;
  source: VerifiedUntilSource;
}

/**
 * `POST /admin/users/bulk-approve` response (`200` even when some are skipped). Every requested
 * id is in exactly one of `approved` and `skipped`, in request order (ADR-012: nobody waits for
 * a date, so there is no `needs_verified_until`).
 */
export interface BulkApproveResult {
  approved: BulkApprovedStudent[];
  skipped: { id: string; reason: BulkSkipReason }[];
  /** The length of `approved`. */
  approved_count: number;
}

/**
 * `PATCH /admin/users/{id}/verification` (#42): set or extend the date a student can book until.
 * A date is today to 60 months ahead, only for APPROVED / EXPIRED students; an earlier one cancels
 * the bookings after it.
 */
export interface UpdateVerificationInput {
  /** Required, never `null` (else `422`); the API checks the range (`400 VERIFICATION_EXPIRY_REQUIRED`). */
  verified_until: IsoDate;
}

/** `status` of `GET /admin/users`; `ALL` also lists students still on `/onboarding`. */
export type StudentListStatus = VerificationStatus | 'ALL';

/** `GET /admin/users?status=&expiring_within_days=&q=&page=&page_size=` */
export interface UserListParams {
  /** Defaults to `PENDING` (the waiting queue). */
  status?: StudentListStatus;
  /** 1-365; only valid with `APPROVED` (else `422`). */
  expiring_within_days?: number;
  /** 2-100 characters after trimming (else `422`). */
  q?: string;
  page?: number;
  /** At most 100; defaults to 25. */
  page_size?: number;
}

/* ───────────────────────────── Settings ───────────────────────────── */

export type QuotaScope = 'per_sport' | 'per_court';

/** `system_settings` (database.md). */
export interface Settings {
  opening_time: HhMm;
  closing_time: HhMm;
  slot_duration_mins: number;
  block_granularity_mins: number;
  max_block_series_days: number;
  quota_scope: QuotaScope;
  default_daily_quota: number;
  max_courts_per_day: number | null;
  walk_in_cutoff_mins: number;
  enable_self_cancellation: boolean;
  self_cancel_cutoff_mins: number;
  advance_booking_days: number;
  /** How long an approval lasts before everyone renews (ADR-012; 6 by default). */
  verification_validity_months: number;
  expiry_reminder_days: number;
  /** Who saved last: `null` until a Super admin has saved (api-design.md "Booking rules"). */
  updated_by_name: string | null;
  updated_at: IsoDateTime;
}

export type SettingsPatch = Partial<Omit<Settings, 'updated_at' | 'updated_by_name'>>;

/**
 * `PATCH /admin/settings` body: the changed rules and `based_on_updated_at`, the `updated_at` the
 * page was opened on (raters, 22 Dec 2026). When someone saved since, the API answers
 * `409 SETTINGS_CHANGED` (`details`: `SettingsChangedDetails`) and saves nothing.
 */
export type SettingsPatchBody = SettingsPatch & { based_on_updated_at?: string };

/** `details` of `409 SETTINGS_CHANGED`: who saved first, and when. */
export interface SettingsChangedDetails {
  updated_by_name: string | null;
  updated_at: string;
}

/**
 * `PATCH /admin/settings` response (api-design.md, #69): the saved rules and plain warnings that
 * never block the save (`[]` when there is nothing to say, always for a change that changes
 * nothing).
 */
export interface SettingsPatchResult {
  settings: Settings;
  warnings: string[];
}

/* ───────────────────────────── Sports, courts & slots ───────────────────────────── */

/** A court or table ("court" in the UI; `venues` in the API). */
export interface Venue {
  id: number;
  sport_id: number;
  name: string;
  /** Always 1: one booking is the whole court (decision #61; the column is kept, #153). */
  capacity: number;
  is_active: boolean;
}

/** A court in `GET /sports` (active courts only): exactly `{ id, name, capacity }`. */
export interface BookableVenue {
  id: number;
  name: string;
  capacity: number;
}

/** A sport in `GET /sports` (#50): active sports only, each with its active courts. */
export interface BookableSport {
  id: number;
  name: string;
  daily_quota_override: number | null;
  slot_duration_override: number | null;
  venues: BookableVenue[];
}

/** A sport with its courts, as the booking pages and Block courts use it (active courts only). */
export interface Sport {
  id: number;
  name: string;
  is_active: boolean;
  daily_quota_override: number | null;
  slot_duration_override: number | null;
  venues: Venue[];
}

/**
 * A sport as the Super admin sees it on Sports & courts (`GET /admin/sports`, ADR-014): open or
 * closed, with how many whole courts it has. There is no per-court object in the admin API.
 */
export interface AdminSport {
  id: number;
  name: string;
  is_active: boolean;
  /** Open courts, named "Court 1" to "Court N". A closed sport keeps its number. */
  court_count: number;
  /** `CONFIRMED` bookings that have not ended yet, on any court of the sport. */
  upcoming_bookings_count: number;
}

/** `POST /admin/sports` body: a name and how many whole courts it has (1 to 20). */
export interface AdminSportInput {
  name: string;
  court_count: number;
}

/** `PATCH /admin/sports/{id}` body: any of the three; a key left out stays as it is. */
export interface AdminSportPatch {
  name?: string;
  court_count?: number;
  is_active?: boolean;
}

/** A booking a change to a sport would cancel (names only; times in IST). */
export interface SportChangeBooking {
  booking_id: string;
  student_name: string;
  /** A staff member's own booking (ADR-017): shown with a "Staff" mark. */
  booked_by_staff: boolean;
  venue_name: string;
  start_time: IsoDateTime;
  end_time: IsoDateTime;
}

/** `PATCH /admin/sports/{id}?preview=true`: what the same body would cancel; nothing is saved. */
export interface SportChangePreview {
  affected_bookings_count: number;
  affected_students_count: number;
  /** The courts it would retire (all of them when closing), with the bookings on each. */
  courts: Array<{ name: string; bookings_count: number }>;
  /** The first 20 by start time; the counts cover all of them. */
  bookings: SportChangeBooking[];
}

/** `PATCH /admin/sports/{id}` result. A repeated request changes nothing (both counts 0). */
export interface SportChangeResult {
  sport: AdminSport;
  cancelled_bookings_count: number;
  cancelled_students_count: number;
}

/**
 * Per-user slot state computed by the server (booking-engine.md §1):
 * open · last (capacity > 1 and exactly 1 left) · full · mine · blocked · limit · past.
 */
export type SlotState = 'open' | 'last' | 'full' | 'mine' | 'blocked' | 'limit' | 'past';

/** One slot in `GET /slots` (field-for-field from api-design.md). Counts only, never names. */
export interface Slot {
  start: IsoDateTime;
  end: IsoDateTime;
  capacity: number;
  /** CONFIRMED bookings only. */
  booked_count: number;
  spots_left: number;
  state: SlotState;
  is_mine: boolean;
  my_booking_id: string | null;
  /** The block's reason when `state = blocked`, else null. */
  block_reason: string | null;
}

/** Each active court with its slots: `venue_id`, `name`, `capacity`, `slots[]`. */
export interface CourtSlots {
  venue_id: number;
  name: string;
  capacity: number;
  slots: Slot[];
}

/**
 * `GET /slots?sport_id=&date=` (#50). `server_time` is the server's IST clock: the UI uses it for
 * every countdown and never the device clock.
 */
export interface SlotGrid {
  date: IsoDate;
  server_time: IsoDateTime;
  sport_id: number;
  venues: CourtSlots[];
}

/** One active sport in `GET /slots/summary`. */
export interface SportFreeCount {
  sport_id: number;
  /** The cells `GET /slots` would mark `open`, `last` or `limit` for you (`courtHoursFree`). */
  free_slots: number;
}

/**
 * `GET /slots/summary?date=`: the "N Avl" under every sport tile in one request, instead of one
 * `GET /slots` per sport. Active sports by name; a sport without an open court has 0.
 */
export interface SlotSummary {
  date: IsoDate;
  server_time: IsoDateTime;
  sports: SportFreeCount[];
}

/* ───────────────────────────── Bookings & quota ───────────────────────────── */

export type BookingStatus = 'CONFIRMED' | 'CANCELLED_BY_USER' | 'CANCELLED_BY_ADMIN';

/**
 * A booking (one player's spot) as returned by `POST /bookings` and `GET /me/bookings`
 * (`BookingOut`, #169: the booking plus the slot's `booked_count` and `capacity`). Times are IST.
 */
export interface Booking {
  id: string;
  user_id: string;
  venue_id: number;
  sport_id: number;
  booking_date: IsoDate;
  start_time: IsoDateTime;
  end_time: IsoDateTime;
  status: BookingStatus;
  /** The caller's own spot in the slot (1..capacity), chosen by the server; never sent by the client. */
  spot_no: number;
  /** Total party size (1 + companions) entered at booking; null for pre-0029 rows (#348). */
  player_count: number | null;
  /**
   * Set for every `CANCELLED_BY_ADMIN` booking (database.md): the staff reason, the block's
   * reason, a human-readable cause (access revoked, ID photos deleted, sport/court closed) or the
   * code `VERIFICATION_EXPIRED`. For `CANCELLED_BY_USER` the optional student reason, else null.
   * Show it through `officeReasonForStudent()` (lib/cancellationReason.ts).
   */
  cancellation_reason: string | null;
  /**
   * When the booking was cancelled (by the student or the office), in IST; null while
   * CONFIRMED and for bookings cancelled before migration 0026. My bookings signs an office
   * cancellation "Sports office, 18 Dec" from it. Never says who cancelled.
   */
  cancelled_at: IsoDateTime | null;
  created_at: IsoDateTime;
  booked_count: number;
  capacity: number;
  venue_name: string;
  sport_name: string;
  /**
   * Self-cancel until start − self_cancel_cutoff_mins (allowed only while now < start, so a
   * cutoff of 0 means "any time strictly before the start"); null if self-cancel is off (#52).
   * The UI still works the window out itself (cancelInfo()) with the same rule.
   */
  cancel_until: IsoDateTime | null;
  /** End of the 3-minute "Undo" grace window: min(created_at + 3 min, end_time); null if off. */
  undo_until: IsoDateTime | null;
  /** The server's answer to "may I cancel now?" when the booking was sent (same rule, #52). */
  can_cancel: boolean;
}

/**
 * The most people a booking records as coming with the booker: the server's cap too
 * (`MAX_COMPANIONS` in backend/app/schemas/booking.py), the same for every sport. It was the
 * integer column's bound (2,147,483,646) until the cross-browser QA of 25 Dec 2026 (F-09).
 */
export const MAX_COMPANIONS = 50;

/** `POST /bookings` body — the client never sends `spot_no`. */
export interface CreateBookingInput {
  venue_id: number;
  start_time: IsoDateTime;
  end_time: IsoDateTime;
  /** A student's position for the campus check; sent only when the server asks (ADR-021). */
  latitude?: number;
  longitude?: number;
  accuracy_m?: number;
  /** People coming with the booker; required, 0 or more, never judged against the sport. */
  companions: number;
}

/** `POST /bookings/{id}/cancel` body. */
export interface CancelBookingInput {
  reason?: string;
}

/**
 * `GET /me/bookings?past_limit=` (#53) — the caller's own bookings: `upcoming` (CONFIRMED, not
 * ended, soonest first) and `past` (everything else, newest first, at most `past_limit`, default
 * 50). Staff get empty lists.
 */
export interface MyBookings {
  upcoming: Booking[];
  past: Booking[];
  /** Server clock (IST), so "Cancellation until …" never trusts the device clock. */
  server_time: IsoDateTime;
}

/**
 * `GET /me/quota/today?date=` (#53) — "used vs. available quotas". `sports` has one row per open
 * sport in both scopes (its `limit` is the daily quota, per court in `per_court`); `venues` one
 * row per open court, only in `per_court`, where those rows decide what is left.
 */
export interface Quota {
  date: IsoDate;
  quota_scope: QuotaScope;
  sports: Array<{
    sport_id: number;
    sport_name: string;
    used: number;
    limit: number;
    remaining: number;
  }>;
  /** Filled when quota_scope is per_court. */
  venues: Array<{ venue_id: number; name: string; used: number; limit: number; remaining: number }>;
  max_courts_per_day: number | null;
  courts_used: number;
}

/* ───────────────────────────── Staff: Today / roster ───────────────────────────── */

/** A player in a slot (staff only). Cancelled bookings are not listed. */
export interface RosterPlayer {
  booking_id: string;
  user_id: string;
  full_name: string | null;
  initials: string;
  email: string;
  /** Always 1 for a whole-court booking (capacity 1). */
  spot_no: number;
  player_count: number | null;
  created_at: IsoDateTime;
  /** A staff member's own booking (ADR-017, open item 35): shown with a "Staff" mark. */
  booked_by_staff: boolean;
}

/** One slot of one court on the Today board (`TodaySlot`; roster slot fields minus the court). */
export interface RosterSlot {
  start: IsoDateTime;
  end: IsoDateTime;
  capacity: number;
  booked_count: number;
  spots_left: number;
  block_reason: string | null;
  is_now: boolean;
  is_past: boolean;
  /**
   * A booking kept after today's hours or slot length changed, overlapping no slot of the new
   * pattern (#190): this segment is the booking's own `[start, end)`. Shown in words.
   */
  outside_hours: boolean;
  players: RosterPlayer[];
}

/** `GET /admin/bookings/roster?venue_id=&start=` — one court and slot. */
export interface SlotRoster extends RosterSlot {
  venue_id: number;
  venue_name: string;
  sport_id: number;
  sport_name: string;
  server_time: IsoDateTime;
}

export interface RosterCourt {
  venue_id: number;
  venue_name: string;
  sport_id: number;
  sport_name: string;
  capacity: number;
  is_active: boolean;
  slots: RosterSlot[];
}

/** `GET /admin/bookings/today?date=&sport_id=` — Today board, polled every 15 s. */
export interface TodayBoard {
  date: IsoDate;
  server_time: IsoDateTime;
  /** Start of the "Now" column; null outside opening hours or on another date. */
  now_slot_start: IsoDateTime | null;
  venues: RosterCourt[];
}

export type BookingOverrideAction = 'CANCEL';

/**
 * `POST /admin/bookings/{id}/override` body. `reason` is required for CANCEL: the API cleans it
 * like a reject reason (`cleanReason`) and then needs 5 to 500 characters the student can see
 * (else 400 INVALID_OVERRIDE); it becomes the booking's `cancellation_reason` and is emailed. If
 * a student's self-cancel or another staff action changed the booking first, the override returns
 * 400 INVALID_OVERRIDE.
 */
export interface BookingOverrideInput {
  action: BookingOverrideAction;
  reason?: string;
}

/** `200` of `POST /admin/bookings/{id}/override`: the booking and its slot's new counts. */
export interface BookingOverrideResult {
  booking: {
    id: string;
    status: BookingStatus;
    spot_no: number;
    cancellation_reason: string | null;
  };
  slot: {
    venue_id: number;
    start: IsoDateTime;
    end: IsoDateTime;
    capacity: number;
    booked_count: number;
    /** `max(capacity - booked_count, 0)`. */
    spots_left: number;
  };
}

/** `POST /admin/bookings/manual` body (optional endpoint). */
export interface ManualBookingInput {
  user_id: string;
  venue_id: number;
  start_time: IsoDateTime;
  end_time: IsoDateTime;
  bypass_quota?: boolean;
  /** People coming with the student; required, 0 or more. */
  companions: number;
}

/* ───────────────────────────── Staff: Home ───────────────────────────── */

/** One court's open slot at `starting_soon.start`. */
export interface StartingSoonSlot {
  venue_id: number;
  venue_name: string;
  sport_id: number;
  sport_name: string;
  end: IsoDateTime;
  capacity: number;
  booked_count: number;
  spots_left: number;
}

/**
 * The next slot start after now, today: every court's slot then, with totals. `games` counts the
 * slots that are booked, `courts_free` the other ones (whole courts).
 */
export interface StartingSoon {
  start: IsoDateTime;
  games: number;
  courts_free: number;
  slots: StartingSoonSlot[];
}

/** One block (several rows with the same date, times and reason show as one). */
export interface UpcomingBlock {
  block_ids: string[];
  recurrence_group_id: string | null;
  block_date: IsoDate;
  start: IsoDateTime;
  end: IsoDateTime;
  reason: string;
  venue_names: string[];
  students_notified: number;
}

/**
 * `GET /admin/home` — "Needs you now" cards + `today` numbers. Every key is always present; a card
 * the caller's role can't act on is `null` (`ids_waiting` without REVIEW_IDS, `upcoming_blocks`
 * without BLOCK_COURTS), and so is `starting_soon` when no slot starts later today.
 */
export interface StaffHomeSummary {
  date: IsoDate;
  server_time: IsoDateTime;
  ids_waiting: { count: number; oldest_waiting_since: IsoDateTime | null } | null;
  starting_soon: StartingSoon | null;
  upcoming_blocks: { count_next_7_days: number; items: UpcomingBlock[] } | null;
  today: {
    bookings_today: number;
    bookings_same_weekday_last_week: number;
    courts_in_use_now: number;
    courts_active: number;
    cancellations_today: number;
    /** Open (not blocked) slots of active courts today that are not past and have no booking. */
    free_times_today: number;
    access_ending_soon: number;
    players_today: number;
  };
}

/* ───────────────────────────── Staff: blocks ───────────────────────────── */

export interface BlockRecurrence {
  weekdays: Weekday[];
  from_date: IsoDate;
  /** Inclusive; span <= max_block_series_days (else 400 INVALID_BLOCK_RANGE). */
  to_date: IsoDate;
}

/** An `admin_blocks` row (`GET /admin/blocks`). */
export interface Block {
  id: string;
  venue_id: number;
  recurrence_group_id: string | null;
  block_date: IsoDate;
  start_time: IsoDateTime;
  end_time: IsoDateTime;
  /** Shown to students on the slot and in the cancellation email. */
  reason: string;
  created_at: IsoDateTime;
  venue_name: string;
  sport_id: number;
  sport_name: string;
  created_by_name: string | null;
  /** Students whose bookings this block cancelled (and who were emailed). */
  students_notified: number;
  /** The series this row belongs to, derived from its group's rows; null for a one-off block. */
  series: BlockSeries | null;
}

/** `weekdays` use 0 = Monday .. 6 = Sunday; `remaining` counts rows still to come. */
export interface BlockSeries {
  weekdays: number[];
  first_date: IsoDate;
  last_date: IsoDate;
  remaining: number;
}

/** `GET /admin/blocks` */
export interface BlockList {
  items: Block[];
}

/** `POST /admin/blocks` (201). */
export interface BlockCreated {
  blocks_created: number;
  recurrence_group_id: string | null;
  block_ids: string[];
  affected_bookings_count: number;
  affected_students_count: number;
  affected_dates: IsoDate[];
}

/** `PATCH /admin/blocks/{id}` with `confirm: true`. */
export interface BlockUpdated {
  blocks_updated: number;
  recurrence_group_id: string | null;
  block_ids: string[];
  affected_bookings_count: number;
  affected_students_count: number;
  affected_dates: IsoDate[];
}

/** `DELETE /admin/blocks/{id}` */
export interface BlockDeleted {
  deleted_count: number;
}

/** `POST /admin/blocks` and `/admin/blocks/preview` body: **either** `dates` **or** `recurrence`. */
export type BlockInput = {
  venue_ids: number[];
  start_time: HhMm;
  end_time: HhMm;
  reason: string;
} & ({ dates: IsoDate[]; recurrence?: never } | { recurrence: BlockRecurrence; dates?: never });

/**
 * `PATCH /admin/blocks/{id}?scope=single|series` — time/reason plus `confirm`.
 * `confirm: false` (the server default) only previews (`BlockUpdatePreview`, nothing saved);
 * `confirm: true` saves and cancels the affected bookings. Use `previewBlockUpdate()` /
 * `updateBlock()` rather than setting it by hand.
 */
export interface BlockUpdateInput {
  start_time?: HhMm;
  end_time?: HhMm;
  reason?: string;
  confirm?: boolean;
}

export type BlockScope = 'single' | 'series';

export interface BlockListParams {
  venue_id?: number;
  from_date?: IsoDate;
  to_date?: IsoDate;
}

/** A booking a block would cancel. Names only, never an email or phone number. */
export interface AffectedBooking {
  booking_id: string;
  user_id: string;
  student_name: string;
  student_short_name: string;
  /** A staff member's own booking (ADR-017): shown with a "Staff" mark. */
  booked_by_staff: boolean;
  venue_id: number;
  venue_name: string;
  sport_name: string;
  start_time: IsoDateTime;
  end_time: IsoDateTime;
}

/**
 * An existing block the proposed block would overlap (blocks on one court can't overlap).
 */
export interface BlockConflict {
  block_id: string;
  venue_id: number;
  venue_name: string;
  block_date: IsoDate;
  start_time: IsoDateTime;
  end_time: IsoDateTime;
  reason: string;
}

/**
 * `POST /admin/blocks/preview` — read-only clash check (200, writes nothing): who would be
 * cancelled ("Block & cancel 5 bookings"), whether the block can be created, and any existing
 * blocks it overlaps.
 */
export interface BlockPreview extends BlockPreviewBase {
  /** False whenever `block_conflicts` is non-empty (saving would return 409 SLOT_UNAVAILABLE). */
  can_create: boolean;
}

interface BlockPreviewBase {
  /** Existing blocks the new block would overlap. */
  block_conflicts: BlockConflict[];
  dates: IsoDate[];
  blocks_count: number;
  affected_bookings_count: number;
  affected_students_count: number;
  affected_dates: IsoDate[];
  /** May be cut short (`bookings_truncated`); the counts are always exact. */
  bookings: AffectedBooking[];
  bookings_truncated: boolean;
}

/** `PATCH /admin/blocks/{id}` with `confirm: false` — read-only edit preview (200, writes nothing). */
export interface BlockUpdatePreview extends BlockPreviewBase {
  /** False whenever `block_conflicts` is non-empty (the edit overlaps another block on that court). */
  can_update: boolean;
}

/* ───────────────────────────── Staff: staff & roles ───────────────────────────── */

/** `GET /admin/staff` row. "Not signed in yet" = `last_sign_in_at === null`. */
export interface StaffMember {
  id: string;
  email: string;
  /** Null until their first Google sign-in. */
  full_name: string | null;
  role: StaffRole;
  last_sign_in_at: IsoDateTime | null;
  created_at: IsoDateTime;
  /** True until their first sign-in ("Not signed in yet"). */
  pending_first_sign_in: boolean;
  is_self: boolean;
  /** Demoting or removing this person is refused (409 LAST_SUPER_ADMIN). */
  is_last_super_admin: boolean;
  /** Their CONFIRMED bookings that have not ended: removing them from staff cancels these. */
  upcoming_bookings_count: number;
}

/** `GET /admin/staff` */
export interface StaffList {
  items: StaffMember[];
}

/** `POST /admin/staff` — role defaults to admin (least privilege). */
export interface AddStaffInput {
  email: string;
  role?: StaffRole;
}

/** `PATCH /admin/staff/{id}` */
export interface UpdateStaffInput {
  role: StaffRole;
}

/* ───────────────────────────── Staff: history & audit ───────────────────────────── */

/** What happened to a booking (History's chips and `outcome` filter, #70). */
export type HistoryOutcome = 'played' | 'upcoming' | 'cancelled';

/** History's `status` filter: a booking status, or `CANCELLED` for both cancelled ones. */
export type HistoryStatus = BookingStatus | 'CANCELLED';

/** A row of `GET /admin/bookings/history` (#70; `HistoryItem` in app/schemas/history.py). */
export interface HistoryRow {
  booking_id: string;
  booking_date: IsoDate;
  start_time: IsoDateTime;
  end_time: IsoDateTime;
  sport_id: number;
  sport_name: string;
  venue_id: number;
  venue_name: string;
  user_id: string;
  /** `null` when the student has no name on file (show the email). */
  student_name: string | null;
  student_email: string;
  /** A staff member's own booking (ADR-017, open item 35): "Staff" in the table and exports. */
  booked_by_staff: boolean;
  spot_no: number;
  player_count: number | null;
  status: BookingStatus;
  outcome: HistoryOutcome;
  cancellation_reason: string | null;
  created_at: IsoDateTime;
}

/**
 * `GET /admin/bookings/history` query (format is added by the endpoint helpers). No dates means
 * the last 30 days (IST); `from_date` after `to_date` is a 422.
 */
export interface HistoryParams {
  user_id?: string;
  sport_id?: number;
  venue_id?: number;
  /** A list is sent as repeated `status=` params (any of them). */
  status?: HistoryStatus | HistoryStatus[];
  outcome?: HistoryOutcome;
  from_date?: IsoDate;
  to_date?: IsoDate;
  q?: string;
  page?: number;
  page_size?: number;
}

/** One student's counts over the same filters: every booking, then how many were played etc. */
export interface HistoryUserSummary {
  bookings: number;
  played: number;
  cancellations: number;
}

export interface HistoryPage extends Page<HistoryRow> {
  /** Counts for the one student when filtered by `user_id`, else `null`. */
  user_summary?: HistoryUserSummary | null;
}

export type ExportFormat = 'csv' | 'xlsx';

/** An `audit_logs` row (`GET /admin/audit-logs`). */
export interface AuditEntry {
  id: string;
  actor_id: string | null;
  /** TODO(contract): action_type values are not enumerated in the docs. */
  action_type: string;
  target_type: string;
  target_id: string;
  /** Before/after values and extra context. */
  details: {
    before?: Record<string, unknown>;
    after?: Record<string, unknown>;
    reason?: string;
    [key: string]: unknown;
  };
  created_at: IsoDateTime;
  /** Null for a system action (CLI, worker sweeps): `audit_logs.actor_id` is nullable. */
  actor_name: string | null;
  /** Actor fields are null for a system action. */
  actor_email?: string | null;
  actor_role?: Role | null;
  target_label?: string;
  /** One plain-English line ("Ravi Kumar approved Aarav Patel's ID"). */
  summary: string;
}

/** `GET /admin/audit-logs` query. */
export interface AuditParams {
  actor_id?: string;
  /**
   * Several kinds are sent as repeated `action_type=` params, meaning any of them (G33). The API
   * on main still reads one value (FastAPI keeps the last); the change is a separate backend PR.
   */
  action_type?: string | readonly string[];
  /** Trimmed, 2–100 characters: names, emails, courts, sports. */
  q?: string;
  from_date?: IsoDate;
  to_date?: IsoDate;
  page?: number;
  page_size?: number;
}

/* ───────────────────────────── Staff: email problems (#81) ───────────────────────────── */

export type EmailTemplate =
  | 'VERIFICATION_APPROVED'
  | 'VERIFICATION_REVOKED'
  | 'VERIFICATION_EXPIRING'
  | 'BOOKING_CANCELLED_BY_ADMIN';
export type EmailStatus = 'PENDING' | 'SENT' | 'FAILED';

/** One queued email (`GET /admin/email-outbox`); never carries a body or the raw error. */
export interface EmailOutboxItem {
  id: string;
  to_email: string;
  template: EmailTemplate;
  status: EmailStatus;
  attempts: number;
  last_error_summary: string | null;
  created_at: IsoDateTime;
  sent_at: IsoDateTime | null;
  next_attempt_at: IsoDateTime;
}

/** The latest run of one daily job. */
export interface JobRunSummary {
  job_name: string;
  last_run_date: IsoDate;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | (string & {});
  finished_at: IsoDateTime | null;
  stats: Record<string, unknown> | null;
}

/** `GET /admin/email-outbox/summary` */
export interface EmailOutboxSummary {
  pending: number;
  due_now: number;
  oldest_due_at: IsoDateTime | null;
  sent_last_24h: number;
  daily_limit: number;
  failed_last_7_days: number;
  jobs: JobRunSummary[];
}

export interface EmailOutboxParams {
  status?: EmailStatus;
  template?: EmailTemplate;
  from_date?: IsoDate;
  to_date?: IsoDate;
  page?: number;
  page_size?: number;
}

/**
 * `GET /admin/analytics?from_date=&to_date=` (the three charts on History & export, G26).
 * Mirrors `AnalyticsOut` (backend/app/schemas/analytics.py, #73). Both dates are required and the
 * span is at most 366 days (else 422 VALIDATION_ERROR). `bookings` counts CONFIRMED bookings and
 * is grouped by the IST booking date; `weekday` 0 = Monday; `hour` is the IST start hour.
 * `monthly` has every month the range touches; `by_hour` every opening hour of the range plus any
 * booked hour (zeros included), in order; `by_weekday` all seven days. `peak_hours` /
 * `low_usage_hours` are at most 3 hours each, both empty when there are no bookings.
 * `utilization_pct` (0-100, 1 decimal) counts CONFIRMED minutes only.
 */
export interface Analytics {
  from_date: IsoDate;
  to_date: IsoDate;
  pending_approvals_count: number;
  /** `staff_bookings`: of `bookings`, the staff members' own (open item 36: counted, shown). */
  totals: {
    bookings: number;
    played: number;
    cancellations: number;
    staff_bookings: number;
    total_players: number;
    reported_bookings: number;
    avg_party_size: number | null;
  };
  monthly: Array<AnalyticsMonth>;
  by_sport: Array<AnalyticsSport>;
  by_court: Array<AnalyticsCourt>;
  by_hour: Array<{ hour: number; bookings: number; total_players: number }>;
  by_weekday: Array<{ weekday: Weekday; bookings: number; total_players: number }>;
  peak_hours: number[];
  low_usage_hours: number[];
  utilization_pct: number;
  active_users: number;
  new_users: number;
}

export interface AnalyticsMonth {
  /** `YYYY-MM` */
  month: string;
  bookings: number;
  cancellations: number;
  active_users: number;
  new_users: number;
  total_players: number;
}

export interface AnalyticsSport {
  sport_id: number;
  sport_name: string;
  bookings: number;
  total_players: number;
  avg_party_size: number | null;
  booked_minutes: number;
  available_minutes: number;
  utilization_pct: number;
}

export interface AnalyticsCourt {
  venue_id: number;
  venue_name: string;
  sport_name: string;
  capacity: number;
  bookings: number;
  total_players: number;
  avg_party_size: number | null;
  booked_minutes: number;
  available_minutes: number;
  utilization_pct: number;
}

/* ───────────────────────────── Errors ───────────────────────────── */

/**
 * Error codes from docs/04-engineering/error-handling.md (the backend `ErrorCode` enum), plus
 * the codes the client produces itself: TIMEOUT, PAYLOAD_TOO_LARGE (nginx 413), NETWORK_ERROR,
 * UNKNOWN_ERROR.
 */
export type KnownApiErrorCode =
  | 'UNAUTHENTICATED'
  | 'DOMAIN_RESTRICTED'
  | 'ACCOUNT_UNVERIFIED'
  | 'CSRF_FAILED'
  | 'LOCATION_REQUIRED'
  | 'LOCATION_TOO_INACCURATE'
  | 'OUTSIDE_CAMPUS'
  | 'FEATURE_DISABLED'
  | 'FORBIDDEN'
  | 'FORBIDDEN_ROLE'
  | 'NOT_FOUND'
  | 'INVALID_WINDOW'
  | 'CANCELLATION_WINDOW_CLOSED'
  | 'BOOKING_ALREADY_CANCELLED'
  | 'INVALID_OVERRIDE'
  | 'INVALID_SETTINGS'
  | 'INVALID_ONBOARDING'
  | 'VERIFICATION_EXPIRY_REQUIRED'
  | 'INVALID_BLOCK_RANGE'
  | 'INVALID_ID_CARD_FILE'
  | 'QUOTA_EXCEEDED'
  | 'ALREADY_BOOKED_THIS_SLOT'
  | 'SLOT_FULL'
  | 'SLOT_UNAVAILABLE'
  | 'SPORT_INACTIVE'
  | 'ALREADY_STAFF'
  | 'LAST_SUPER_ADMIN'
  | 'INVALID_STATUS_TRANSITION'
  | 'ID_PHOTOS_CHANGED'
  | 'TERMS_NOT_ACCEPTED'
  | 'TERMS_VERSION_CHANGED'
  | 'PRIVACY_VERSION_CHANGED'
  | 'SETTINGS_CHANGED'
  | 'DUPLICATE_RESOURCE'
  | 'RATE_LIMITED'
  /* framework-level codes (error-handling.md) */
  | 'METHOD_NOT_ALLOWED'
  | 'VALIDATION_ERROR'
  | 'SERVICE_UNAVAILABLE'
  | 'SERVER_ERROR'
  /* produced by the client (not sent by the API) */
  | 'TIMEOUT'
  | 'PAYLOAD_TOO_LARGE'
  | 'NETWORK_ERROR'
  | 'LOCATION_BLOCKED'
  | 'LOCATION_UNAVAILABLE'
  | 'UNKNOWN_ERROR';

/** Unknown server codes still type-check (forward compatible). */
export type ApiErrorCode = KnownApiErrorCode | (string & {});

/** Error envelope sent by the API: `{ "error_code": "...", "message": "..." }`. */
export interface ApiErrorBody {
  error_code: ApiErrorCode;
  message: string;
}
