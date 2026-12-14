import type { Permission } from '@/auth/permissions';

/**
 * Staff how-to guides (issue #94). Plain English, 7 steps and 200 words at most each (content.test.ts
 * enforces it). Button and page names are written exactly as they appear in the UI. Values that
 * staff can change are never typed in: `{no_show_after_mins}` and `{renewal}` are filled in from
 * `me.settings` by `fillGuideText()`.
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
    summary: 'There are three staff roles. You only see the pages your role can use.',
    steps: [
      'Super admin: can do everything. This includes Booking rules, Courts & spots, Programmes, Staff & roles and the Activity log.',
      'Reception admin: checks IDs, marks no-shows, cancels one player’s booking and blocks courts. Cannot change the setup.',
      'View only: can see Today, History & export and download the spreadsheet. Cannot change anything.',
      'Do not see a page or button you need? It is not for your role. Ask a Super admin.',
    ],
    ifSomethingGoesWrong: [
      'Your name and role are shown at the top of the page. If the role is wrong, ask a Super admin to change it on Staff & roles.',
    ],
  },
  {
    id: 'check-id',
    title: 'Check a student’s ID',
    permission: 'review_ids',
    summary: 'Every new student waits for you. Most checks take under a minute.',
    steps: [
      'Open ID checks. The student who has waited longest is first.',
      'Look at both photos (front and back) next to what the student typed.',
      'Tick the 3 checks: it is a real AU ID card, the name matches, the programme and year match.',
      'Wrong programme or year? Press Correct programme or year and save it.',
      'Look at the end date. It is today plus {renewal}. Type a different date only for an exception, for example an exchange student here for one semester.',
      'Press Approve ID (or A on the keyboard). The next student opens by itself.',
      'Use the left and right arrow keys to move between students.',
    ],
    whatStudentsSee: 'They get an email that they are approved, and can book at once.',
  },
  {
    id: 'reject-id',
    title: 'Reject an ID',
    permission: 'review_ids',
    summary: 'Reject when the photos cannot be used. The student can send new ones.',
    steps: [
      'On ID checks, open the student and press Reject…',
      'Pick one reason: photo is blurry or too dark, not an AU ID card, name does not match, programme or year does not match, or other.',
      'For Other, write one or two short sentences: what is wrong and what to do.',
      'Read the message the student will get.',
      'Press the red button, like Reject and tell Asha, to send it.',
    ],
    whatStudentsSee:
      'They see your reason in the app and get it by email, with a link to send new photos. They go back in the waiting list when they do.',
    ifSomethingGoesWrong: [
      'Rejected by mistake? The student has to send new photos. Tell them, then approve the new photos when they arrive.',
    ],
  },
  {
    id: 'approve-several',
    title: 'Approve several students at once',
    permission: 'review_ids',
    summary: 'Useful at the start of term, when many students are waiting.',
    steps: [
      'On ID checks, press Approve several at once.',
      'Look at every photo first. Untick anyone who looks wrong.',
      'Press Select all, or tick the students one by one.',
      'Check the end date. Everyone gets today plus {renewal}. Type one date only for an exception, such as a group of exchange students. It then applies to everyone you ticked.',
      'Press the button. It shows the exact number, like Approve 4 students.',
    ],
    whatStudentsSee: 'Each student gets the approval email.',
    ifSomethingGoesWrong: [
      'A student is skipped if they sent new photos while you were looking. Open them on their own and check again.',
    ],
  },
  {
    id: 'fix-or-stop-access',
    title: 'Fix a student’s details or stop their access',
    permission: 'review_ids',
    summary:
      'Open any student on ID checks. Use the filters (Approved, Rejected, Expired) to find them.',
    steps: [
      'To fix the programme or year, press Correct programme or year, change it and press Save details. This never changes the end date.',
      'To change the end date, press Change end date (or Extend access for an expired student), pick the last day and press Save date.',
      'To stop a student’s access, press Revoke access… and give a reason.',
      'Read what will happen, then confirm.',
    ],
    whatStudentsSee:
      'If you stop access, their future bookings are cancelled and they get emails with your reason. Their daily limit is given back.',
    ifSomethingGoesWrong: [
      'Do not use Delete ID photos… unless the student asks. It also ends their access.',
    ],
  },
  {
    id: 'mark-no-show',
    title: 'Today: mark a no-show',
    permission: 'manage_bookings',
    summary: 'Marking no-shows is optional. You mark one player at a time.',
    steps: [
      'Open Today. The current hour says Now. Each court shows how many spots are booked.',
      'Tap a court and time to see who booked it.',
      'Wait until {no_show_after_mins} minutes after the start. Before that the No-show button is not offered.',
      'Press No-show next to the player who did not come.',
      'Wrong person? Press Undo in the message, or Undo no-show in the list. You can do this while the slot is still running.',
    ],
    whatStudentsSee:
      'No email is sent. The court is free again for other students, if enough time is left. The student does not get their daily limit back.',
    ifSomethingGoesWrong: [
      'Undo can be refused if someone else booked the freed spot. The court is then full.',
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
      'Each court shows how many spots are booked.',
      'Tap a court and time to see the names, programme and year.',
      'Need a booking cancelled or a no-show marked? Ask a Reception admin or Super admin.',
    ],
  },
  {
    id: 'cancel-booking',
    title: 'Cancel one player’s booking',
    permission: 'manage_bookings',
    summary: 'Use this when one student must lose their booking. Other players keep theirs.',
    steps: [
      'Open Today and tap the court and time.',
      'Find the player and press Cancel booking…',
      'Write the reason. It is needed.',
      'Confirm.',
    ],
    whatStudentsSee:
      'They get an email with the court, the time and your reason. Their daily limit is given back.',
  },
  {
    id: 'block-courts',
    title: 'Block courts',
    permission: 'block_courts',
    summary: 'Close courts for practice, events or repairs. A block takes the whole court.',
    steps: [
      'Open Block courts and press New block.',
      'Pick the courts.',
      'Pick the start time, end time and first day. For weekly practice turn on Repeat every week, pick the days and the Until date (about 6 months at most).',
      'Write the reason students will see, for example Team training.',
      'Read the clash check. It says how many students already booked. The button says exactly what happens, like Block & cancel 5 bookings.',
      'Press the button.',
    ],
    whatStudentsSee:
      'Everyone who booked a blocked time is emailed your reason, and gets their daily limit back.',
    ifSomethingGoesWrong: [
      'A block cannot overlap another block on the same court. Change the time or edit the other block.',
      'To remove a block, press Remove block. For a repeating block, choose which days. Cancelled bookings stay cancelled.',
    ],
  },
  {
    id: 'booking-rules',
    title: 'Change the booking rules',
    permission: 'manage_setup',
    summary: 'Booking rules reads like sentences. Change a value by picking from its list.',
    steps: [
      'Open Booking rules.',
      'Pick a new value in the list inside the sentence. Changed values are marked.',
      'For how often students renew their ID check, change Approved access lasts (now {renewal}).',
      'To change how long staff wait before a no-show, change Staff can mark a player as no-show.',
      'Press Save changes at the bottom.',
    ],
    whatStudentsSee:
      'New rules apply from now. Bookings that already exist keep their times. If some are affected, you see a warning with the number.',
    ifSomethingGoesWrong: [
      'A student’s end date is set when you approve them. Changing the months later does not change students who are already approved.',
    ],
  },
  {
    id: 'courts-and-spots',
    title: 'Courts & spots',
    permission: 'manage_setup',
    summary: 'Add sports and courts. Each court is booked by one student at a time.',
    steps: [
      'Open Courts & spots.',
      'Add a sport or a court, or press Edit to rename one.',
      'To close a sport or court, switch it to Closed. The app first shows how many bookings it cancels.',
      'Read the message. Press Close and cancel the bookings only if the court is gone for good.',
    ],
    whatStudentsSee:
      'Closing cancels every future booking on it. Each student is emailed and gets their daily limit back. Opening it again does not bring the bookings back.',
    ifSomethingGoesWrong: [
      'A court out for a few hours or days, for example a net repair? Do not close it. Use Block courts with an all-day block and a reason.',
    ],
  },
  {
    id: 'add-staff',
    title: 'Add a staff member',
    permission: 'manage_staff',
    summary: 'Give a colleague access to this panel.',
    steps: [
      'Open Staff & roles and press Add staff member.',
      'Type their @ahduni.edu.in email.',
      'Pick their role. View only is already chosen. Pick more only if they need it.',
      'Press the button, like Add as View only.',
      'Use Change role later to change it, or to remove them.',
    ],
    whatStudentsSee:
      'The person gets their role the first time they sign in with Google. No ID photos needed.',
    ifSomethingGoesWrong: [
      'The last Super admin cannot be removed or changed to another role. Someone must always be able to manage the setup. Add another Super admin first.',
      'A removed person becomes a student again and needs an ID check before booking.',
    ],
  },
  {
    id: 'download-history',
    title: 'Download the booking spreadsheet',
    permission: 'view_history',
    summary: 'Use this at month-end. The file opens in Excel or Google Sheets.',
    steps: [
      'Open History & export.',
      'Pick the dates, for example this month.',
      'Pick a sport, or Played, No-show or Cancelled, if you only need some rows.',
      'Press Download spreadsheet.',
    ],
    whatStudentsSee: 'Nothing. The file has exactly the rows you can see on screen.',
  },
  {
    id: 'student-emails',
    title: 'The emails students get',
    summary: 'Students get only four kinds of email. Nothing else is sent.',
    steps: [
      'Approved: when you approve their ID.',
      'Access stopped: when you reject an ID or revoke access, with your reason and a link to send new photos.',
      'Access ending soon: a reminder before their access ends.',
      'Booking cancelled: when staff or a rule cancels a booking, with the court, time and reason.',
    ],
    whatStudentsSee: 'No email for a new booking, a booking they cancel themselves, or a no-show.',
    ifSomethingGoesWrong: [
      'A student says they got no email? Ask them to check Spam. Check that their ID is approved and their booking was not cancelled by them.',
      'Still nothing? Ask a Super admin to look at the Activity log.',
    ],
  },
  {
    id: 'student-cannot-book',
    title: 'A student cannot book: quick checks',
    summary: 'Go through these in order.',
    steps: [
      'Waiting for an ID check: find them on ID checks under Waiting.',
      'ID rejected: they must send new photos. Look under Rejected.',
      'Access ended: look under Expired. Extend access, or ask them to send new photos.',
      'Daily limit reached: they already hold their booking for that day. Check Today. Only cancelling a booking gives it back, and a no-show does not.',
      'Court closed: the court is closed on Courts & spots.',
      'Court blocked: look at Block courts for that time.',
    ],
    ifSomethingGoesWrong: [
      'The slot may also be full, in the past, or too far ahead. The app tells the student which.',
    ],
  },
];

/** Replaces `{no_show_after_mins}` and `{renewal}` with the live value from `me.settings`. */
export function fillGuideText(
  text: string,
  settings: { no_show_after_mins?: number; verification_validity_months?: number },
  renewalEvery: string,
): string {
  return text
    .replace('{no_show_after_mins}', String(settings.no_show_after_mins ?? 10))
    .replace('{renewal}', renewalEvery);
}

/** All text a reader has to get through in one guide (the 200-word limit). */
export function guideWords(guide: HelpGuide): number {
  const text = [
    guide.summary,
    ...guide.steps,
    guide.whatStudentsSee ?? '',
    ...(guide.ifSomethingGoesWrong ?? []),
  ].join(' ');
  return text.split(/\s+/).filter(Boolean).length;
}
