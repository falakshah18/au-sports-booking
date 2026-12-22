/** Students can undo a fresh booking for this long, even inside the cancel cutoff (business rule 6). */
export const SELF_CANCEL_GRACE_MINS = 3;

/**
 * Polling intervals (ADR-007: polling, no websockets). Every poll is a billed Cloud Run request,
 * so only what is on screen polls, never in a hidden tab (`refetchIntervalInBackground: false` in
 * `queryClient.ts`), and no faster than the page needs.
 */
/** The Book page: the selected sport's grid only (the sport tiles use one unpolled summary). */
export const POLL_SLOTS_MS = 15_000;
/** The staff Today board (was 10 s; a game lasts an hour, 15 s still reads as live). */
export const POLL_STAFF_LIVE_MS = 15_000;
/**
 * Staff Home and the "ID checks" badge in the staff navigation, which is on every staff page
 * (was 15 s; now in step with the waiting queue it counts).
 */
export const POLL_STAFF_SUMMARY_MS = 30_000;
/** The ID checks waiting queue. */
export const POLL_STAFF_QUEUE_MS = 30_000;

/** Only AU Google accounts can sign in. */
export const AU_EMAIL_DOMAIN = 'ahduni.edu.in';
