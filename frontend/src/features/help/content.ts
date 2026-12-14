import type { Permission } from '@/auth/permissions';
import { renewalMonths } from '@/lib/renewal';

/**
 * Staff how-to guides (issue #94). Plain English for front-desk staff: short sentences, at most 7
 * steps and 200 words per guide (content.test.ts enforces both and pins the facts each guide
 * relies on to the product decisions). Button and page names are written as they appear in the
 * UI. Values that staff can change in Booking rules are never typed in: `{renewal}` ("6 months")
 * and `{no_show_from}` ("10 minutes after the start") are filled in from `me.settings` by
 * `fillGuideText()`.
 */
export interface HelpGuide {
  /** Also the anchor: /admin/help#mark-no-show */
  id: string;
  title: string;
  /** Shown only to staff who have this permission (hide, don't disable). Missing = everyone. */
  permission?: Permission;
  /** Hidden from staff who have this permission (used for the read-only version of a guide). */
  hideWith?: Permission;
  summary: string;
  steps: string[];
  whatStudentsSee?: string;
  ifSomethingGoesWrong?: string[];
}

export const GUIDES: HelpGuide[] = [
  {
    id: 'your-role',
    title: 'Your role: what you can and cannot do',
    summary: 'There are three staff roles. You only see the pages and buttons your role can use.',
    steps: [
      'Super admin: can do everything, including Booking rules, Courts & spots, Programmes, Staff & roles and the Activity log. Only a Super admin can delete ID photos.',
      'Reception admin: checks IDs of new students and renewals, marks no-shows, cancels one player’s booking and blocks courts. Cannot change the setup.',
      'View only: can see Home, Today and History & export, and download the spreadsheet. Cannot change anything.',
      'Do not see a page or button you need? It is not for your role. Ask a Super admin.',
    ],
    ifSomethingGoesWrong: [
      'Your role is shown at the top of every page. If it is wrong, ask a Super admin to change it on Staff & roles.',
    ],
  },
  {
    id: 'check-id',
    title: 'Check a student’s ID',
    permission: 'review_ids',
    summary:
      'New students and everyone renewing wait here. Faculty and staff who play use the same check. Most checks take under a minute.',
    steps: [
      'Open ID checks. The student who has waited longest is first.',
      'Compare both photos with what the student typed. Last time: shows why they were turned down before. Check it is fixed.',
      'Tick the 3 checks: a real, current AU ID card, the name matches, the programme and year match.',
      'Wrong programme or year? Press Correct programme or year, fix it and press Save details.',
      'The end date is today plus {renewal}. Press Change only for an exception, such as a one-semester exchange student (up to 5 years ahead).',
      'Press Approve ID (Approve on a phone), or A on the keyboard. The next student opens by itself.',
      'Use the left and right arrow keys to move between students.',
    ],
    whatStudentsSee:
      'They get an email that they are approved, and can book straight away. Everyone renews every {renewal} with a current AU ID card.',
    ifSomethingGoesWrong: [
      'Someone else already checked this student? The app tells you and opens the next one.',
      'New photos arrived while you were looking? The app keeps the student open. Look again.',
    ],
  },
  {
    id: 'reject-id',
    title: 'Reject an ID',
    permission: 'review_ids',
    summary:
      'Reject when the photos cannot be used, or the person may not play. Alumni, past students, past faculty, outside members and family may not play.',
    steps: [
      'On ID checks, open the student and press Reject… (or R on the keyboard).',
      'Pick one reason: photo is blurry or too dark, not an AU ID card, name does not match, programme or year does not match, or other.',
      'For Other, write what is wrong and what to do (5 to 300 characters).',
      'Leave the box Let Asha send new photos ticked if new photos can fix it. Untick it if the student must come to the sports office instead.',
      'Read the message the student will see.',
      'Press the red button, like Reject and tell Asha.',
    ],
    whatStudentsSee:
      'They see your reason in the app and get it by email. If you let them, they can send new photos and wait in the list again. If not, they are asked to visit the sports office.',
    ifSomethingGoesWrong: [
      'Rejected by mistake? If they may send new photos, ask them to send new ones. Then approve them.',
    ],
  },
  {
    id: 'approve-several',
    title: 'Approve several students at once',
    permission: 'review_ids',
    summary: 'Useful at the start of term, when many students are waiting.',
    steps: [
      'On ID checks, press Approve several at once (Approve several on a phone). It shows when 2 or more students are waiting.',
      'Tap a name to see that student’s photos.',
      'Tick only the students whose photos you have looked at. Select all ticks everyone.',
      'Everyone you approve gets today plus {renewal}. To give someone a different end date, approve them on their own instead.',
      'Press the button. It shows the exact number, like Approve 4 students.',
    ],
    whatStudentsSee: 'Each student gets the approval email.',
    ifSomethingGoesWrong: [
      'A student who sent new photos while you were looking is not approved. Their name is shown. Tap it and check the new photos.',
    ],
  },
  {
    id: 'fix-or-stop-access',
    title: 'Fix a student’s details or stop their access',
    permission: 'review_ids',
    summary:
      'Find the student on ID checks with the filters (Approved, Rejected, Expired, Expiring soon) or by name or email.',
    steps: [
      'To fix the programme or years, press Correct programme or year, then Save details. The end date stays the same.',
      'To change the end date, press Change end date (Extend access if expired). Pick a day up to 5 years ahead and press Save date.',
      'To stop access, press Revoke access… and write the reason the student will see (5 to 300 characters).',
      'The box Let Asha send new photos to ask again starts unticked. Tick it only if new photos can fix it.',
      'Read what will happen, then press the red button, like Revoke access and tell Asha.',
    ],
    whatStudentsSee:
      'If you stop access, their bookings that have not ended are cancelled and go back to their daily limit. They get emails with your reason. After Extend access, they must agree to the rules again at their next sign-in.',
    ifSomethingGoesWrong: [
      'Delete ID photos… is for Super admins, only when the student asks. An approved student then loses access and their bookings.',
      '6 months after a student’s access ends, if they have not renewed, the app deletes their photos and personal details.',
    ],
  },
  {
    id: 'mark-no-show',
    title: 'Today: mark a no-show',
    permission: 'manage_bookings',
    summary: 'Marking no-shows is optional. You mark one player at a time.',
    steps: [
      'Open Today. The current hour says Now. Each court shows how many players have booked.',
      'Tap a court and time to see who booked it.',
      'The No-show button shows from {no_show_from}. Before that you see the time it starts.',
      'Press No-show next to the player who did not come.',
      'Wrong person? Press Undo in the message, or Undo next to the player. You can undo until midnight the same day.',
    ],
    whatStudentsSee:
      'No email is sent. The court opens for other students if enough time is left. A no-show does not give back their daily limit.',
    ifSomethingGoesWrong: [
      'Undo is refused if another student has already booked the freed court and no spot is left, during the game or after it.',
    ],
  },
  {
    id: 'whos-playing',
    title: 'Today: who is playing',
    permission: 'view_bookings',
    hideWith: 'manage_bookings',
    summary: 'You can see every booking but not change it.',
    steps: [
      'Open Today. The current hour says Now.',
      'Each court shows how many players have booked.',
      'Tap a court and time to see the names, programme and year.',
      'Need a booking cancelled or a no-show marked? Ask a Reception admin or Super admin.',
    ],
  },
  {
    id: 'cancel-booking',
    title: 'Cancel one player’s booking',
    permission: 'manage_bookings',
    summary:
      'Use this when one student must lose a booking that has not ended. Other players keep theirs.',
    steps: [
      'Open Today and tap the court and time.',
      'Press Cancel a booking… and pick whose booking it is.',
      'Write the reason the student will see. It is required: 5 to 500 characters.',
      'Press the red button, like Cancel Asha’s booking.',
    ],
    whatStudentsSee:
      'They get an email with the court, the time and your reason. The booking goes back to their daily limit.',
    ifSomethingGoesWrong: ['Need to close the court for everyone? Use Block courts instead.'],
  },
  {
    id: 'block-courts',
    title: 'Block courts',
    permission: 'block_courts',
    summary: 'Close courts for practice, events or repairs. A block takes the whole court.',
    steps: [
      'Open Block courts and press New block.',
      'Pick the courts.',
      'Pick the first day, the start time and the end time. For a repair, block from opening to closing time.',
      'For weekly practice, turn on Repeat every week. Pick the days and the Until date.',
      'Write the reason students will see, for example Team training (at most 120 characters).',
      'Read the clash check. It shows how many bookings will be cancelled, and whose.',
      'Press the button. It says exactly what happens, like Block & cancel 5 bookings.',
    ],
    whatStudentsSee:
      'Each student who loses a booking gets one email with your reason. The booking goes back to their daily limit.',
    ifSomethingGoesWrong: [
      'A block cannot overlap another block on the same court. Change the time or edit the other block.',
      'To remove a block, press Remove block. For a repeating block, choose one day or every day. Cancelled bookings stay cancelled.',
    ],
  },
  {
    id: 'booking-rules',
    title: 'Change the booking rules',
    permission: 'manage_setup',
    summary: 'Booking rules reads like sentences. Change a value by picking from its list.',
    steps: [
      'Open Booking rules.',
      'Click a highlighted value and pick a new one. Changed values are marked.',
      'How often everyone renews their ID check is under ID approval (now every {renewal}).',
      'How long staff wait before marking a no-show is under Cancelling and no-shows.',
      'Press Save changes at the bottom.',
    ],
    whatStudentsSee:
      'New rules apply from now. Bookings that already exist keep their times. If some are affected, you see a note after saving.',
    ifSomethingGoesWrong: [
      'A student’s end date is set when they are approved. Changing the months later does not change students who are already approved.',
    ],
  },
  {
    id: 'courts-and-spots',
    title: 'Courts & spots',
    permission: 'manage_setup',
    summary: 'Add sports and courts. Each court is booked by one student at a time.',
    steps: [
      'Open Courts & spots.',
      'Press Add new sport or Add new court. Press Edit to rename one.',
      'A court gone for good? Press Permanently retire court.',
      'A warning shows how many bookings it cancels. Confirm only if the court will not be used again.',
    ],
    whatStudentsSee:
      'Retiring cancels every booking on that court that has not ended. Each student is emailed, and the booking goes back to their daily limit. Closing a sport does the same for all its courts.',
    ifSomethingGoesWrong: [
      'Court out for a few hours or days, for example a net repair? Do not retire it. Use Block courts: block it from opening to closing time, with a reason.',
    ],
  },
  {
    id: 'add-staff',
    title: 'Add a staff member',
    permission: 'manage_staff',
    summary: 'Give a colleague access to the sports office pages.',
    steps: [
      'Open Staff & roles and press Add staff member.',
      'Type their @ahduni.edu.in email.',
      'Pick their role. View only is chosen at first. Pick more only if they need it.',
      'Press the button, like Add as View only.',
      'To change a role later, press Change role. To remove someone, press Change role, then Remove from staff.',
    ],
    whatStudentsSee: 'They sign in with Google as usual. Staff do not need an ID check.',
    ifSomethingGoesWrong: [
      'The last Super admin cannot be removed or given another role. Add another Super admin first.',
      'A removed person becomes a student. Their bookings that have not ended are cancelled, and they need an ID check before booking.',
    ],
  },
  {
    id: 'download-history',
    title: 'Download the booking spreadsheet',
    permission: 'view_history',
    summary: 'Use this at month-end. The file opens in Excel or Google Sheets.',
    steps: [
      'Open History & export.',
      'Pick the dates, for example This month.',
      'Pick a sport or court, or Played, No-show or Cancelled, if you only need some rows.',
      'Press Download spreadsheet.',
      'Below the list, three charts show bookings per month, use by court and busiest hours.',
    ],
    whatStudentsSee:
      'Nothing. The file has every row that matches your filters, not only the rows on screen.',
  },
  {
    id: 'student-emails',
    title: 'The emails students get',
    summary: 'Students get only four kinds of email. Nothing else is sent.',
    steps: [
      'Approved: when their ID is approved.',
      'Access stopped: when an ID is rejected or access is revoked, with the reason. It says if they can send new photos or should visit the sports office.',
      'Access ending soon: a reminder some days before their access ends. Booking rules sets how many.',
      'Booking cancelled: when staff cancel a booking, or a block, a retired court or stopped access cancels it. It gives the court, time and reason.',
    ],
    whatStudentsSee:
      'No email for a new booking, a booking they cancel themselves, or a no-show. When access ends, their later bookings are cancelled without an email. Every email says do not reply, and to visit the sports office for help.',
    ifSomethingGoesWrong: [
      'A student says they got no email? Ask them to check Spam. Check that their ID is approved and that they did not cancel the booking themselves.',
      'Still nothing? A Super admin can open the Activity log, which shows emails that could not be sent.',
    ],
  },
  {
    id: 'student-cannot-book',
    title: 'A student cannot book: quick checks',
    summary: 'Go through these in order. Staff who check IDs can find the student on ID checks.',
    steps: [
      'Waiting for an ID check: they are under Waiting.',
      'ID rejected: look under Rejected. They send new photos, or visit the sports office if staff did not allow new photos.',
      'Access ended: look under Expired. Everyone renews every {renewal} by sending photos of a current AU ID card. Staff can also press Extend access.',
      'Rules not accepted: at first sign-in, at each renewal and when the rules change, students must read and agree to the rules before they can book.',
      'Daily limit reached: they already have as many bookings that day as the rules allow. Cancelling one gives it back; a no-show does not.',
      'Court retired or blocked: check Courts & spots or Block courts for that time.',
    ],
    ifSomethingGoesWrong: [
      'The time may also be full, already over, too close to its end, or too far ahead. The app tells the student which.',
    ],
  },
];

/** The settings a guide reads live (`GET /me` `settings`). Anything else falls back to the default. */
export interface GuideSettings {
  no_show_after_mins?: unknown;
  verification_validity_months?: unknown;
}

/** Booking rules default for `no_show_after_mins` (business-rules.md Rule 9). */
export const DEFAULT_NO_SHOW_AFTER_MINS = 10;

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** The no-show wait, or the default when it is missing or not a whole 0-240 (settings_rules.py). */
function noShowAfterMins(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 240
    ? value
    : DEFAULT_NO_SHOW_AFTER_MINS;
}

/**
 * Fills in the live values, everywhere they appear: `{renewal}` → "6 months" (the
 * `verification_validity_months` rule) and `{no_show_from}` → "10 minutes after the start", or
 * "the start" when no-shows can be marked straight away.
 */
export function fillGuideText(text: string, settings: GuideSettings): string {
  const noShow = noShowAfterMins(settings.no_show_after_mins);
  return text
    .replaceAll('{renewal}', plural(renewalMonths(settings.verification_validity_months), 'month'))
    .replaceAll(
      '{no_show_from}',
      noShow === 0 ? 'the start' : `${plural(noShow, 'minute')} after the start`,
    );
}

/** All text a reader has to get through in one guide, before the live values are filled in. */
export function guideText(guide: HelpGuide): string {
  return [
    guide.title,
    guide.summary,
    ...guide.steps,
    guide.whatStudentsSee ?? '',
    ...(guide.ifSomethingGoesWrong ?? []),
  ]
    .filter(Boolean)
    .join(' ');
}

/** The 200-word limit counts everything but the title. */
export function guideWords(guide: HelpGuide): number {
  return guideText({ ...guide, title: '' })
    .split(/\s+/)
    .filter(Boolean).length;
}
