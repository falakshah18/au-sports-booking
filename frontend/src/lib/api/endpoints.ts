/**
 * One typed function per endpoint in docs/03-architecture/api-design.md (same paths, same names).
 * Paths are relative to `VITE_API_BASE_URL` (default `/api/v1`). GET helpers accept an optional
 * `{ signal }` so TanStack Query can cancel requests. Role tags are from api-design.md.
 */
import {
  apiDownload,
  apiFetch,
  apiFetchWithStatus,
  apiUrl,
  isApiError,
  type DownloadedFile,
} from './client';
import { readPosition } from '../location';
import type {
  AcceptTermsInput,
  AddStaffInput,
  AdminSport,
  AdminSportInput,
  AdminSportPatch,
  AdminStudent,
  AdminStudentList,
  Analytics,
  AuditEntry,
  AuditParams,
  EmailOutboxItem,
  EmailOutboxParams,
  EmailOutboxSummary,
  BookableSport,
  BlockCreated,
  BlockDeleted,
  BlockInput,
  BlockList,
  BlockListParams,
  BlockPreview,
  BlockScope,
  BlockUpdated,
  BlockUpdateInput,
  BlockUpdatePreview,
  Booking,
  BookingOverrideInput,
  BookingOverrideResult,
  BulkApproveInput,
  BulkApproveResult,
  CancelBookingInput,
  CreateBookingInput,
  ExportFormat,
  HistoryPage,
  HistoryParams,
  IdCardSide,
  IsoDate,
  IsoDateTime,
  ManualBookingInput,
  Me,
  MyBookings,
  OnboardingInput,
  Page,
  Quota,
  Settings,
  SettingsPatch,
  SettingsPatchBody,
  SettingsPatchResult,
  SlotGrid,
  SlotRoster,
  SlotSummary,
  SportChangePreview,
  SportChangeResult,
  StaffHomeSummary,
  StaffList,
  StaffMember,
  Terms,
  AdminTerms,
  AdminPrivacy,
  PrivacyNotice,
  TodayBoard,
  UpdateStaffInput,
  UpdateUserStatusInput,
  UpdateVerificationInput,
  UserListParams,
} from './types';

export interface RequestOpts {
  signal?: AbortSignal;
}

/* ───────────────────────────── Health & Auth ───────────────────────────── */

/** `GET /health` */
export const getHealth = (opts?: RequestOpts) => apiFetch<unknown>('/health', opts);

/**
 * `POST /auth/google` — exchange a Google ID token (GIS `credential`) for the session + CSRF
 * cookies. Body `{ id_token }`; returns the `GET /me` body. 401 UNAUTHENTICATED (token not valid),
 * 403 DOMAIN_RESTRICTED (not an @ahduni.edu.in account), 503 if Google can't be reached.
 */
export const signInWithGoogle = (idToken: string) =>
  apiFetch<Me>('/auth/google', { method: 'POST', body: { id_token: idToken }, silent401: true });

/** `POST /auth/logout` */
export const logout = () => apiFetch<void>('/auth/logout', { method: 'POST' });

/** `GET /me` — returns null when signed out (a 401 here does not fire the session-expired event). */
export async function getMe(opts?: RequestOpts): Promise<Me | null> {
  try {
    return await apiFetch<Me>('/me', { ...opts, silent401: true });
  } catch (error) {
    if (isApiError(error) && error.status === 401) return null;
    throw error;
  }
}

/** `GET /terms` — the current terms and conditions and their version (#150). */
export const getTerms = (opts?: RequestOpts) => apiFetch<Terms>('/terms', opts);

const PHOTO_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

/** `GET /privacy` — anyone: the current privacy notice (`body: null` before the first publication). */
export const getPrivacy = (opts?: RequestOpts) => apiFetch<PrivacyNotice>('/privacy', opts);

/** `GET /admin/privacy` — Super admins: the privacy notice shown now and who published it. */
export const getAdminPrivacy = (opts?: RequestOpts) =>
  apiFetch<AdminPrivacy>('/admin/privacy', opts);

/**
 * `POST /admin/privacy` — Super admins: publish the whole notice (`201`, `created: true`); text
 * identical to the current notice publishes nothing (`200`). `409 PRIVACY_VERSION_CHANGED` when
 * someone else published since `basedOnVersion` (`built-in` before the first publication).
 */
export async function publishAdminPrivacy(
  body: string,
  basedOnVersion: string,
): Promise<{ notice: AdminPrivacy; created: boolean }> {
  const { status, data } = await apiFetchWithStatus<AdminPrivacy>('/admin/privacy', {
    method: 'POST',
    body: { body, based_on_version: basedOnVersion },
  });
  return { notice: data, created: status === 201 };
}

/** `GET /admin/terms` — Super admins: the rules & regulations students agree to now (R3, #89). */
export const getAdminTerms = (opts?: RequestOpts) => apiFetch<AdminTerms>('/admin/terms', opts);

/**
 * `POST /admin/terms` — Super admins: publish the full list of editable rules as a new version
 * (`201`, `created: true`); the same rules as now publish nothing (`200`, `created: false`, the
 * current version comes back).
 * `basedOnVersion` is the version the editor was opened on: `409 TERMS_VERSION_CHANGED` when
 * someone else published since (decided 16 Dec 2026). Every approved student then agrees again before
 * they book.
 */
export async function publishAdminTerms(
  rules: string[],
  basedOnVersion: string,
): Promise<{ terms: AdminTerms; created: boolean }> {
  const { status, data } = await apiFetchWithStatus<AdminTerms>('/admin/terms', {
    method: 'POST',
    body: { rules, based_on_version: basedOnVersion },
  });
  return { terms: data, created: status === 201 };
}

/**
 * `POST /me/terms` — a student accepts the current terms and conditions before sending ID photos
 * (first time, after a rejection, at a renewal) or when the rules change (ADR-014, 18 Dec 2026);
 * returns the `GET /me` body (now `terms.must_accept: false`). It never changes the status.
 */
export const acceptTerms = (input: AcceptTermsInput) =>
  apiFetch<Me>('/me/terms', { method: 'POST', body: input });

/** `POST /me/onboarding` — students only; multipart storage consent + front/back ID card photos. */
export function submitOnboarding(input: OnboardingInput) {
  const form = new FormData();
  form.append('consent', 'true');
  for (const side of ['front', 'back'] as const) {
    const blob = input[`${side}_image`];
    form.append(`${side}_image`, blob, `${side}.${PHOTO_EXTENSIONS[blob.type] ?? 'jpg'}`);
  }
  return apiFetch<Me>('/me/onboarding', { method: 'POST', body: form });
}

/* ───────────────────────────── Super admin: Sports & courts ───────────────────────────── */

/** [SA] `GET /admin/sports` — every sport, open or closed, with its number of courts. */
export const listAdminSports = (opts?: RequestOpts) =>
  apiFetch<AdminSport[]>('/admin/sports', opts);

/** [SA] `POST /admin/sports` — 201; the sport and "Court 1" to "Court N" in one go. 409 if the name is taken. */
export const createAdminSport = (input: AdminSportInput) =>
  apiFetch<AdminSport>('/admin/sports', { method: 'POST', body: input });

/**
 * [SA] `PATCH /admin/sports/{id}` — rename, set the number of courts, close or reopen. A lower
 * number or a closure cancels the future bookings on those courts and emails each student.
 */
export const updateAdminSport = (id: number, patch: AdminSportPatch) =>
  apiFetch<SportChangeResult>(`/admin/sports/${id}`, { method: 'PATCH', body: patch });

/** [SA] `PATCH /admin/sports/{id}?preview=true` — what the same body would cancel; saves nothing. */
export const previewAdminSport = (id: number, patch: AdminSportPatch) =>
  apiFetch<SportChangePreview>(`/admin/sports/${id}`, {
    method: 'PATCH',
    body: patch,
    query: { preview: true },
  });

/* ───────────────────────────── Student Booking ───────────────────────────── */

/** `GET /sports` — active sports and their active courts with `capacity`. */
export const getSports = (opts?: RequestOpts) => apiFetch<BookableSport[]>('/sports', opts);

/** `GET /slots?sport_id=&date=` — per-court slots and your state (one booking takes the whole court). */
export const getSlots = (sportId: number, date?: IsoDate, opts?: RequestOpts) =>
  apiFetch<SlotGrid>('/slots', { ...opts, query: { sport_id: sportId, date } });

/** `GET /slots/summary?date=` — available slots of every active sport for one day (the sport tiles). */
export const getSlotSummary = (date?: IsoDate, opts?: RequestOpts) =>
  apiFetch<SlotSummary>('/slots/summary', { ...opts, query: { date } });

/** `GET /me/quota/today?date=` */
export const getQuota = (date?: IsoDate, opts?: RequestOpts) =>
  apiFetch<Quota>('/me/quota/today', { ...opts, query: { date } });

const postBooking = (input: CreateBookingInput) =>
  apiFetch<Booking>('/bookings', { method: 'POST', body: input });

/** Set once a position has been read for this visit, so later bookings send one first. */
let positionRequired = false;

/** Forget that this visit needed a position (sign-out or an expired session). */
export function resetLocationRequirement(): void {
  positionRequired = false;
}

/**
 * `POST /bookings` — books the whole court. 409 SLOT_FULL if someone just booked it.
 *
 * Campus check (ADR-021): the first try carries no position. If the server answers
 * `400 LOCATION_REQUIRED` (a student, check switched on) the browser is asked for its position and
 * the booking is sent again with it; later bookings in the visit send it straight away. Staff and a
 * switched-off check are never asked.
 */
export async function createBooking(input: CreateBookingInput): Promise<Booking> {
  if (!positionRequired) {
    try {
      return await postBooking(input);
    } catch (error) {
      if (!isApiError(error, 'LOCATION_REQUIRED')) throw error;
    }
  }
  const position = await readPosition();
  positionRequired = true;
  return postBooking({ ...input, ...position });
}

/** `GET /me/bookings` */
export const getMyBookings = (opts?: RequestOpts) => apiFetch<MyBookings>('/me/bookings', opts);

/** `POST /bookings/{id}/cancel` — self-cancel (cutoff or 3-minute grace window). */
export const cancelBooking = (bookingId: string, input: CancelBookingInput = {}) =>
  apiFetch<Booking>(`/bookings/${bookingId}/cancel`, { method: 'POST', body: input });

/* ───────────────────────────── Admin: Home & Numbers ───────────────────────────── */

/** [All staff] `GET /admin/home` */
export const getStaffHome = (opts?: RequestOpts) => apiFetch<StaffHomeSummary>('/admin/home', opts);

/** [All staff] `GET /admin/analytics?from_date=&to_date=&format=` */
export const getAnalytics = (
  params: { from_date: IsoDate; to_date: IsoDate },
  opts?: RequestOpts,
) => apiFetch<Analytics>('/admin/analytics', { ...opts, query: params });

/** Download the CSV / Excel usage-stats report with the session cookie + server filename. */
export async function downloadAnalyticsExport(
  params: { from_date: IsoDate; to_date: IsoDate },
  format: ExportFormat = 'csv',
): Promise<DownloadedFile & { filename: string }> {
  const file = await apiDownload('/admin/analytics', {
    query: { ...params, format },
  });
  // Never "AU" alone (ADR-020), as the server's own name for the file.
  return {
    ...file,
    filename: file.filename ?? `ahmedabad-university-sports-usage-stats.${format}`,
  };
}

/* ───────────────────────────── Admin: Today & Bookings ───────────────────────────── */

/** [All staff] `GET /admin/bookings/today?date=&sport_id=` — Today board with players. */
export const getTodayBoard = (
  params: { date?: IsoDate; sport_id?: number } = {},
  opts?: RequestOpts,
) => apiFetch<TodayBoard>('/admin/bookings/today', { ...opts, query: params });

/** [All staff] `GET /admin/bookings/roster?venue_id=&start=` — one court and slot. */
export const getSlotRoster = (
  params: { venue_id: number; start: IsoDateTime },
  opts?: RequestOpts,
) => apiFetch<SlotRoster>('/admin/bookings/roster', { ...opts, query: params });

/** [All staff] `POST /admin/bookings/{id}/override` — CANCEL (reason required). */
export const overrideBooking = (bookingId: string, input: BookingOverrideInput) =>
  apiFetch<BookingOverrideResult>(`/admin/bookings/${bookingId}/override`, {
    method: 'POST',
    body: input,
  });

/** Cancel one player's booking; the reason (5-500 characters) is stored, shown to the student and emailed. */
export const cancelPlayerBooking = (bookingId: string, reason: string) =>
  overrideBooking(bookingId, { action: 'CANCEL', reason });

/** [All staff] `POST /admin/bookings/manual` — optional. */
export const createManualBooking = (input: ManualBookingInput) =>
  apiFetch<Booking>('/admin/bookings/manual', { method: 'POST', body: input });

/* ───────────────────────────── Admin: ID Checks ───────────────────────────── */

/**
 * [All staff] `GET /admin/users?status=&expiring_within_days=&q=&page=&page_size=` — a page of
 * students plus the waiting-queue header (`waiting_count`, `oldest_waiting_since`).
 */
export const listUsers = (params: UserListParams = {}, opts?: RequestOpts) =>
  apiFetch<AdminStudentList>('/admin/users', { ...opts, query: { ...params } });

/** [All staff] `GET /admin/users/{id}` — one student (deep links, refresh after an action). */
export const getAdminStudent = (userId: string, opts?: RequestOpts) =>
  apiFetch<AdminStudent>(`/admin/users/${userId}`, opts);

/** [All staff] `POST /admin/users/bulk-approve` */
export const bulkApproveUsers = (input: BulkApproveInput) =>
  apiFetch<BulkApproveResult>('/admin/users/bulk-approve', { method: 'POST', body: input });

/** [All staff] `PATCH /admin/users/{id}/status` — APPROVED (optional verified_until) or REVOKED (reject: reason_code + reason; stop access: reason, always) with allow_reupload. */
export const updateUserStatus = (
  userId: string,
  input: UpdateUserStatusInput,
  opts: { keepalive?: boolean } = {},
) =>
  apiFetch<AdminStudent>(`/admin/users/${userId}/status`, {
    method: 'PATCH',
    body: input,
    // The page is going away (an A approval sent from `pagehide`): the browser finishes the
    // request after it has gone. Same cookie and CSRF header as any other request.
    ...(opts.keepalive ? { keepalive: true } : {}),
  });

/** [All staff] `PATCH /admin/users/{id}/verification` */
export const updateUserVerification = (userId: string, input: UpdateVerificationInput) =>
  apiFetch<AdminStudent>(`/admin/users/${userId}/verification`, { method: 'PATCH', body: input });

/** [All staff] URL for `<img src>`: `GET /admin/users/{id}/id-card/{side}` (cookie-authenticated). */
export const idCardImageUrl = (userId: string, side: IdCardSide) =>
  apiUrl(`/admin/users/${encodeURIComponent(userId)}/id-card/${side}`);

/** [All staff] `DELETE /admin/users/{id}/id-card` */
export const deleteIdCardPhotos = (userId: string) =>
  apiFetch<void>(`/admin/users/${userId}/id-card`, { method: 'DELETE' });

/* ───────────────────────────── Admin: Block Courts ───────────────────────────── */

/** [All staff] `GET /admin/blocks?venue_id=&from_date=&to_date=` */
export const listBlocks = (params: BlockListParams = {}, opts?: RequestOpts) =>
  apiFetch<BlockList>('/admin/blocks', { ...opts, query: { ...params } }).then((r) => r.items);

/** [All staff] `POST /admin/blocks/preview` — read-only: affected bookings + counts, `can_create`, overlaps. */
export const previewBlock = (input: BlockInput) =>
  apiFetch<BlockPreview>('/admin/blocks/preview', { method: 'POST', body: input });

/** [All staff] `POST /admin/blocks` — 201; cancels every overlapping spot and emails each student. */
export const createBlock = (input: BlockInput) =>
  apiFetch<BlockCreated>('/admin/blocks', { method: 'POST', body: input });

/**
 * [All staff] `PATCH /admin/blocks/{id}?scope=single|series` with `confirm: false` — read-only preview of
 * an edit (affected bookings, `can_update`, `block_conflicts`); nothing is saved.
 */
export const previewBlockUpdate = (
  blockId: string,
  input: Omit<BlockUpdateInput, 'confirm'>,
  scope: BlockScope = 'single',
) =>
  apiFetch<BlockUpdatePreview>(`/admin/blocks/${blockId}`, {
    method: 'PATCH',
    body: { ...input, confirm: false },
    query: { scope },
  });

/**
 * [All staff] `PATCH /admin/blocks/{id}?scope=single|series` with `confirm: true` — saves the edit and
 * cancels (and emails) the affected bookings. 409 SLOT_UNAVAILABLE if it overlaps another block.
 */
export const updateBlock = (
  blockId: string,
  input: Omit<BlockUpdateInput, 'confirm'>,
  scope: BlockScope = 'single',
) =>
  apiFetch<BlockUpdated>(`/admin/blocks/${blockId}`, {
    method: 'PATCH',
    body: { ...input, confirm: true },
    query: { scope },
  });

/** [All staff] `DELETE /admin/blocks/{id}?scope=single|series` */
export const deleteBlock = (blockId: string, scope: BlockScope = 'single') =>
  apiFetch<BlockDeleted>(`/admin/blocks/${blockId}`, { method: 'DELETE', query: { scope } });

/* ───────────────────────────── Admin: Booking Rules ───────────────────────────── */

/** [SA] `GET /admin/settings` */
export const getAdminSettings = (opts?: RequestOpts) => apiFetch<Settings>('/admin/settings', opts);

/**
 * [SA] `PATCH /admin/settings`. `basedOn` is the `updated_at` the page was opened on: when someone
 * saved since, `409 SETTINGS_CHANGED` and nothing is saved (raters, 22 Dec 2026).
 */
export const updateAdminSettings = (patch: SettingsPatch, basedOn?: string) =>
  apiFetch<SettingsPatchResult>('/admin/settings', {
    method: 'PATCH',
    body: (basedOn
      ? { ...patch, based_on_updated_at: basedOn }
      : patch) satisfies SettingsPatchBody,
  });

/* ───────────────────────────── Admin: Staff & Roles ───────────────────────────── */

/** [All staff] `GET /admin/staff` */
export const listStaff = (opts?: RequestOpts) =>
  apiFetch<StaffList>('/admin/staff', opts).then((r) => r.items);

/** [All staff] `POST /admin/staff` (an Admin may only add Admins) — 201; 409 ALREADY_STAFF; 403 DOMAIN_RESTRICTED for non-AU emails. */
export const addStaff = (input: AddStaffInput) =>
  apiFetch<StaffMember>('/admin/staff', { method: 'POST', body: input });

/** [All staff] `PATCH /admin/staff/{id}` (an Admin: Admins only) — 409 LAST_SUPER_ADMIN. */
export const updateStaffRole = (staffId: string, input: UpdateStaffInput) =>
  apiFetch<StaffMember>(`/admin/staff/${staffId}`, { method: 'PATCH', body: input });

/** [All staff] `DELETE /admin/staff/{id}` (an Admin: Admins only) — 409 LAST_SUPER_ADMIN. */
export const removeStaff = (staffId: string) =>
  apiFetch<void>(`/admin/staff/${staffId}`, { method: 'DELETE' });

/* ───────────────────────────── Admin: History & Activity Log ───────────────────────────── */

/** [All staff] `GET /admin/bookings/history?…&format=json` */
export const getHistory = (params: HistoryParams = {}, opts?: RequestOpts) =>
  apiFetch<HistoryPage>('/admin/bookings/history', {
    ...opts,
    query: { ...params, format: 'json' },
  });

/** The export's query: the list filters without paging, plus the format. */
function historyExportQuery(params: HistoryParams, format: ExportFormat) {
  const { page: _page, page_size: _pageSize, ...filters } = params;
  return { ...filters, format };
}

/** URL of `GET /admin/bookings/history?…&format=csv|xlsx` (the current filters, no paging). */
export function historyExportUrl(params: HistoryParams = {}, format: ExportFormat = 'csv'): string {
  return apiUrl('/admin/bookings/history', historyExportQuery(params, format));
}

/**
 * [All staff] "Download spreadsheet" / "Download Excel": the file for the current filters, through
 * the shared client so a 401 signs the user out and a lost role sends them home like any request
 * (#233 sets the filename; a fallback name is used if it is missing).
 */
export async function downloadHistoryExport(
  params: HistoryParams,
  format: ExportFormat,
): Promise<DownloadedFile & { filename: string }> {
  const file = await apiDownload('/admin/bookings/history', {
    query: historyExportQuery(params, format),
  });
  return { ...file, filename: file.filename ?? `ahmedabad-university-sports-history.${format}` };
}

/** [All staff] `GET /admin/audit-logs` (Activity log) */
export const getAuditLogs = (params: AuditParams = {}, opts?: RequestOpts) =>
  apiFetch<Page<AuditEntry>>('/admin/audit-logs', { ...opts, query: { ...params } });

/**
 * [All staff] Activity log "Download spreadsheet" / "Download Excel":
 * `GET /admin/audit-logs?…&format=csv|xlsx`, every row for the current filters (no paging), through
 * the shared client so a 401 signs the user out like any request.
 */
export async function downloadAuditExport(
  params: AuditParams,
  format: ExportFormat,
): Promise<DownloadedFile & { filename: string }> {
  const { page: _page, page_size: _pageSize, ...filters } = params;
  const file = await apiDownload('/admin/audit-logs', { query: { ...filters, format } });
  return { ...file, filename: file.filename ?? `ahmedabad-university-sports-activity.${format}` };
}

/* ───────────────────────────── Admin: email problems (#81) ───────────────────────────── */

/** [All staff] `GET /admin/email-outbox/summary` */
export const getEmailOutboxSummary = (opts?: RequestOpts) =>
  apiFetch<EmailOutboxSummary>('/admin/email-outbox/summary', opts);

/** [All staff] `GET /admin/email-outbox` (newest first; no bodies) */
export const listEmailOutbox = (params: EmailOutboxParams = {}, opts?: RequestOpts) =>
  apiFetch<Page<EmailOutboxItem>>('/admin/email-outbox', { ...opts, query: { ...params } });

/** [SA] `POST /admin/email-outbox/{id}/retry` (`MANAGE_SETUP`): a FAILED email goes back to PENDING. */
export const retryEmail = (id: string) =>
  apiFetch<EmailOutboxItem>(`/admin/email-outbox/${id}/retry`, { method: 'POST' });
