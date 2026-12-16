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
import type {
  AcceptTermsInput,
  AddStaffInput,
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
  DeactivationPreview,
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
  Program,
  Quota,
  Settings,
  SettingsPatch,
  SettingsPatchResult,
  SlotGrid,
  SlotRoster,
  Sport,
  SportInput,
  StaffHomeSummary,
  StaffList,
  StaffMember,
  Terms,
  AdminTerms,
  TodayBoard,
  UpdateStaffInput,
  UpdateUserStatusInput,
  UpdateVerificationInput,
  UserListParams,
  Venue,
  VenueInput,
  SportUpdateResult,
  VenueUpdateResult,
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

/** `GET /programs` — active programmes (onboarding dropdown, correcting a student's programme). */
export const getPrograms = (opts?: RequestOpts) => apiFetch<Program[]>('/programs', opts);

/** `GET /terms` — the current terms and conditions and their version (#150). */
export const getTerms = (opts?: RequestOpts) => apiFetch<Terms>('/terms', opts);

const PHOTO_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

/** `GET /admin/terms` — Super admins: the rules & regulations students agree to now (R3, #89). */
export const getAdminTerms = (opts?: RequestOpts) => apiFetch<AdminTerms>('/admin/terms', opts);

/**
 * `POST /admin/terms` — Super admins: publish the full list of editable rules as a new version
 * (`201`, `created: true`); the same rules as now publish nothing (`200`, `created: false`, the
 * current version comes back).
 * `basedOnVersion` is the version the editor was opened on: `409 TERMS_VERSION_CHANGED` when
 * someone else published since (decided 16 Dec 2026). Every student then agrees again at next
 * sign-in.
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

/** `POST /me/terms` — students only; the rules gate: accept the current terms without photos (R6). */
export const acceptTerms = (input: AcceptTermsInput) =>
  apiFetch<Me>('/me/terms', { method: 'POST', body: input });

/** `POST /me/onboarding` — students only; multipart details + consent + terms + front/back photos. */
export function submitOnboarding(input: OnboardingInput) {
  const form = new FormData();
  form.append('program_id', String(input.program_id));
  form.append('admission_year', String(input.admission_year));
  form.append('graduation_year', String(input.graduation_year));
  form.append('consent', 'true');
  // Only when the student ticked the terms on this step; otherwise the stored acceptance is kept.
  if (input.terms_version !== null) {
    form.append('terms_accepted', 'true');
    form.append('terms_version', input.terms_version);
  }
  for (const side of ['front', 'back'] as const) {
    const blob = input[`${side}_image`];
    form.append(`${side}_image`, blob, `${side}.${PHOTO_EXTENSIONS[blob.type] ?? 'jpg'}`);
  }
  return apiFetch<Me>('/me/onboarding', { method: 'POST', body: form });
}

/* ───────────────────────────── Student Booking ───────────────────────────── */

/** `GET /sports` — active sports and their active courts with `capacity`. */
export const getSports = (opts?: RequestOpts) => apiFetch<BookableSport[]>('/sports', opts);

/** `GET /slots?sport_id=&date=` — per-court slots with capacity, spots left and your state. */
export const getSlots = (sportId: number, date?: IsoDate, opts?: RequestOpts) =>
  apiFetch<SlotGrid>('/slots', { ...opts, query: { sport_id: sportId, date } });

/** `GET /me/quota/today?date=` */
export const getQuota = (date?: IsoDate, opts?: RequestOpts) =>
  apiFetch<Quota>('/me/quota/today', { ...opts, query: { date } });

/** `POST /bookings` — students only; books ONE spot. 409 SLOT_FULL if the last spot just went. */
export const createBooking = (input: CreateBookingInput) =>
  apiFetch<Booking>('/bookings', { method: 'POST', body: input });

/** `GET /me/bookings` */
export const getMyBookings = (opts?: RequestOpts) => apiFetch<MyBookings>('/me/bookings', opts);

/** `POST /bookings/{id}/cancel` — self-cancel (cutoff or 3-minute grace window). */
export const cancelBooking = (bookingId: string, input: CancelBookingInput = {}) =>
  apiFetch<Booking>(`/bookings/${bookingId}/cancel`, { method: 'POST', body: input });

/* ───────────────────────────── Admin: Home & Numbers ───────────────────────────── */

/** [All staff] `GET /admin/home` */
export const getStaffHome = (opts?: RequestOpts) => apiFetch<StaffHomeSummary>('/admin/home', opts);

/** [All staff] `GET /admin/analytics?from_date=&to_date=` */
export const getAnalytics = (
  params: { from_date: IsoDate; to_date: IsoDate },
  opts?: RequestOpts,
) => apiFetch<Analytics>('/admin/analytics', { ...opts, query: params });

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

/** [SA, RA] `POST /admin/bookings/{id}/override` — NO_SHOW | UNDO_NO_SHOW | CANCEL (reason required). */
export const overrideBooking = (bookingId: string, input: BookingOverrideInput) =>
  apiFetch<BookingOverrideResult>(`/admin/bookings/${bookingId}/override`, {
    method: 'POST',
    body: input,
  });

/**
 * Mark one player as no-show (from `no_show_allowed_from`, else 400 NO_SHOW_TOO_EARLY). The
 * `reason` is optional for NO_SHOW and is only sent when it has text.
 */
export const markNoShow = (bookingId: string, reason?: string) =>
  overrideBooking(bookingId, {
    action: 'NO_SHOW',
    ...(reason?.trim() ? { reason: reason.trim() } : {}),
  });

/**
 * Undo a no-show until midnight IST of the game's day (G17): 409 SLOT_FULL, during or after the
 * game, if the freed spot was re-booked and the slot is full.
 */
export const undoNoShow = (bookingId: string) =>
  overrideBooking(bookingId, { action: 'UNDO_NO_SHOW' });

/** Cancel one player's booking; the reason (5-500 characters) is stored, shown to the student and emailed. */
export const cancelPlayerBooking = (bookingId: string, reason: string) =>
  overrideBooking(bookingId, { action: 'CANCEL', reason });

/** [SA, RA] `POST /admin/bookings/manual` — optional. */
export const createManualBooking = (input: ManualBookingInput) =>
  apiFetch<Booking>('/admin/bookings/manual', { method: 'POST', body: input });

/* ───────────────────────────── Admin: ID Checks ───────────────────────────── */

/**
 * [ID approvers] `GET /admin/users?status=&expiring_within_days=&q=&page=&page_size=` — a page of
 * students plus the waiting-queue header (`waiting_count`, `oldest_waiting_since`).
 */
export const listUsers = (params: UserListParams = {}, opts?: RequestOpts) =>
  apiFetch<AdminStudentList>('/admin/users', { ...opts, query: { ...params } });

/** [ID approvers] `GET /admin/users/{id}` — one student (deep links, refresh after an action). */
export const getAdminStudent = (userId: string, opts?: RequestOpts) =>
  apiFetch<AdminStudent>(`/admin/users/${userId}`, opts);

/** [ID approvers] `POST /admin/users/bulk-approve` */
export const bulkApproveUsers = (input: BulkApproveInput) =>
  apiFetch<BulkApproveResult>('/admin/users/bulk-approve', { method: 'POST', body: input });

/** [ID approvers] `PATCH /admin/users/{id}/status` — APPROVED (optional verified_until) or REVOKED (reject: reason_code + reason; stop access: reason, always) with allow_reupload. */
export const updateUserStatus = (userId: string, input: UpdateUserStatusInput) =>
  apiFetch<AdminStudent>(`/admin/users/${userId}/status`, { method: 'PATCH', body: input });

/** [ID approvers] `PATCH /admin/users/{id}/verification` */
export const updateUserVerification = (userId: string, input: UpdateVerificationInput) =>
  apiFetch<AdminStudent>(`/admin/users/${userId}/verification`, { method: 'PATCH', body: input });

/** [ID approvers] URL for `<img src>`: `GET /admin/users/{id}/id-card/{side}` (cookie-authenticated). */
export const idCardImageUrl = (userId: string, side: IdCardSide) =>
  apiUrl(`/admin/users/${userId}/id-card/${side}`);

/** [SA] `DELETE /admin/users/{id}/id-card` */
export const deleteIdCardPhotos = (userId: string) =>
  apiFetch<void>(`/admin/users/${userId}/id-card`, { method: 'DELETE' });

/* ───────────────────────────── Admin: Block Courts ───────────────────────────── */

/** [SA, RA] `GET /admin/blocks?venue_id=&from_date=&to_date=` */
export const listBlocks = (params: BlockListParams = {}, opts?: RequestOpts) =>
  apiFetch<BlockList>('/admin/blocks', { ...opts, query: { ...params } }).then((r) => r.items);

/** [SA, RA] `POST /admin/blocks/preview` — read-only: affected bookings + counts, `can_create`, overlaps. */
export const previewBlock = (input: BlockInput) =>
  apiFetch<BlockPreview>('/admin/blocks/preview', { method: 'POST', body: input });

/** [SA, RA] `POST /admin/blocks` — 201; cancels every overlapping spot and emails each student. */
export const createBlock = (input: BlockInput) =>
  apiFetch<BlockCreated>('/admin/blocks', { method: 'POST', body: input });

/**
 * [SA, RA] `PATCH /admin/blocks/{id}?scope=single|series` with `confirm: false` — read-only preview of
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
 * [SA, RA] `PATCH /admin/blocks/{id}?scope=single|series` with `confirm: true` — saves the edit and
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

/** [SA, RA] `DELETE /admin/blocks/{id}?scope=single|series` */
export const deleteBlock = (blockId: string, scope: BlockScope = 'single') =>
  apiFetch<BlockDeleted>(`/admin/blocks/${blockId}`, { method: 'DELETE', query: { scope } });

/* ───────────────────────────── Admin: Booking Rules, Courts & Spots, Programmes ───────────────────────────── */

/** [SA] `GET /admin/settings` */
export const getAdminSettings = (opts?: RequestOpts) => apiFetch<Settings>('/admin/settings', opts);

/** [SA] `PATCH /admin/settings` */
export const updateAdminSettings = (patch: SettingsPatch) =>
  apiFetch<SettingsPatchResult>('/admin/settings', { method: 'PATCH', body: patch });

/** [SA] `GET /admin/sports` — all sports with all courts (incl. inactive). */
export const listAdminSports = (opts?: RequestOpts) => apiFetch<Sport[]>('/admin/sports', opts);

/** [SA] `POST /admin/sports` */
export const createSport = (input: SportInput) =>
  apiFetch<Sport>('/admin/sports', { method: 'POST', body: input });

/** [SA] `PATCH /admin/sports/{id}` */
export const updateSport = (sportId: number, input: Partial<SportInput>) =>
  apiFetch<SportUpdateResult>(`/admin/sports/${sportId}`, { method: 'PATCH', body: input });

/** [SA] `POST /admin/venues` — 409 SPORT_INACTIVE when the parent sport is inactive. */
export const createVenue = (input: VenueInput) =>
  apiFetch<Venue>('/admin/venues', { method: 'POST', body: input });

/** [SA] `PATCH /admin/venues/{id}` — rename, capacity (new bookings only), open/close. */
export const updateVenue = (venueId: number, input: Partial<VenueInput>) =>
  apiFetch<VenueUpdateResult>(`/admin/venues/${venueId}`, { method: 'PATCH', body: input });

/** [SA] `PATCH /admin/venues/{id}?preview=true` `{ is_active: false }` — what closing it would cancel (not saved). */
export const previewVenueDeactivation = (venueId: number) =>
  apiFetch<DeactivationPreview>(`/admin/venues/${venueId}`, {
    method: 'PATCH',
    body: { is_active: false },
    query: { preview: true },
  });

/** [SA] `PATCH /admin/sports/{id}?preview=true` `{ is_active: false }` — what closing the sport would cancel. */
export const previewSportDeactivation = (sportId: number) =>
  apiFetch<DeactivationPreview>(`/admin/sports/${sportId}`, {
    method: 'PATCH',
    body: { is_active: false },
    query: { preview: true },
  });

/** [SA] `GET /admin/programs` */
export const listAdminPrograms = (opts?: RequestOpts) =>
  apiFetch<Program[]>('/admin/programs', opts);

/** [SA] `POST /admin/programs` — a name only (no programme length, ADR-012). */
export const createProgram = (input: { name: string; is_active?: boolean }) =>
  apiFetch<Program>('/admin/programs', { method: 'POST', body: input });

/** [SA] `PATCH /admin/programs/{id}` */
export const updateProgram = (programId: number, input: Partial<Omit<Program, 'id'>>) =>
  apiFetch<Program>(`/admin/programs/${programId}`, { method: 'PATCH', body: input });

/* ───────────────────────────── Admin: Staff & Roles ───────────────────────────── */

/** [SA] `GET /admin/staff` */
export const listStaff = (opts?: RequestOpts) =>
  apiFetch<StaffList>('/admin/staff', opts).then((r) => r.items);

/** [SA] `POST /admin/staff` — 201; 409 ALREADY_STAFF; 403 DOMAIN_RESTRICTED for non-AU emails. */
export const addStaff = (input: AddStaffInput) =>
  apiFetch<StaffMember>('/admin/staff', { method: 'POST', body: input });

/** [SA] `PATCH /admin/staff/{id}` — 409 LAST_SUPER_ADMIN. */
export const updateStaffRole = (staffId: string, input: UpdateStaffInput) =>
  apiFetch<StaffMember>(`/admin/staff/${staffId}`, { method: 'PATCH', body: input });

/** [SA] `DELETE /admin/staff/{id}` — 409 LAST_SUPER_ADMIN. */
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
  return { ...file, filename: file.filename ?? `au-sports-history.${format}` };
}

/** [SA] `GET /admin/audit-logs` (Activity log) */
export const getAuditLogs = (params: AuditParams = {}, opts?: RequestOpts) =>
  apiFetch<Page<AuditEntry>>('/admin/audit-logs', { ...opts, query: { ...params } });

/* ───────────────────────────── Admin: email problems (#81) ───────────────────────────── */

/** [SA] `GET /admin/email-outbox/summary` */
export const getEmailOutboxSummary = (opts?: RequestOpts) =>
  apiFetch<EmailOutboxSummary>('/admin/email-outbox/summary', opts);

/** [SA] `GET /admin/email-outbox` (newest first; no bodies) */
export const listEmailOutbox = (params: EmailOutboxParams = {}, opts?: RequestOpts) =>
  apiFetch<Page<EmailOutboxItem>>('/admin/email-outbox', { ...opts, query: { ...params } });

/** [SA, MANAGE_SETUP] `POST /admin/email-outbox/{id}/retry`: a FAILED email goes back to PENDING. */
export const retryEmail = (id: string) =>
  apiFetch<EmailOutboxItem>(`/admin/email-outbox/${id}/retry`, { method: 'POST' });
