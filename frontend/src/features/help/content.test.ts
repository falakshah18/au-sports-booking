import { describe, expect, it } from 'vitest';
import { GUIDES, type HelpGuide, fillGuideText, guideText, guideWords } from './content';

/**
 * The staff guides (#94) must stay true to the product as decided (DECISIONS-ALL.txt, 12-14 Dec
 * 2026). Each fact a front-desk reader relies on is pinned here, so a later wording change cannot
 * quietly bring back an old rule.
 */

const guide = (id: string): HelpGuide => {
  const found = GUIDES.find((g) => g.id === id);
  if (!found) throw new Error(`no guide ${id}`);
  return found;
};

const SETTINGS = { no_show_after_mins: 15, verification_validity_months: 6 };

/** Everything a reader sees in one guide, with the live values filled in. */
const text = (id: string, settings: Parameters<typeof fillGuideText>[1] = SETTINGS) =>
  fillGuideText(guideText(guide(id)), settings);

const ALL_TEXT = GUIDES.map((g) => guideText(g)).join('\n');

describe('live values from me.settings', () => {
  it('fills the renewal period as a length of time, everywhere it appears', () => {
    expect(fillGuideText('today plus {renewal}, every {renewal}', SETTINGS)).toBe(
      'today plus 6 months, every 6 months',
    );
    expect(fillGuideText('{renewal}', { verification_validity_months: 1 })).toBe('1 month');
    expect(fillGuideText('{renewal}', { verification_validity_months: 24 })).toBe('24 months');
  });

  it('falls back to 6 months when the renewal period is missing or not a whole 1-60', () => {
    for (const bad of [undefined, 0, 61, 2.5, Number.NaN]) {
      expect(fillGuideText('{renewal}', { verification_validity_months: bad })).toBe('6 months');
    }
  });

  it('fills the no-show wait, and says "the start" when it is 0', () => {
    expect(fillGuideText('from {no_show_from}.', SETTINGS)).toBe(
      'from 15 minutes after the start.',
    );
    expect(fillGuideText('{no_show_from}', { no_show_after_mins: 1 })).toBe(
      '1 minute after the start',
    );
    expect(fillGuideText('{no_show_from}', { no_show_after_mins: 0 })).toBe('the start');
  });

  it('falls back to the documented 10 minutes for a missing or impossible no-show wait', () => {
    for (const bad of [undefined, -1, 241, 7.5, Number.NaN]) {
      expect(fillGuideText('{no_show_from}', { no_show_after_mins: bad })).toBe(
        '10 minutes after the start',
      );
    }
  });

  it('leaves no placeholder behind in any guide', () => {
    for (const g of GUIDES) {
      expect(fillGuideText(guideText(g), {}), g.id).not.toMatch(/[{}]/);
      expect(fillGuideText(guideText(g), SETTINGS), g.id).not.toMatch(/[{}]/);
    }
  });

  it('never types in a value staff can change', () => {
    // The renewal period and the no-show wait come from Booking rules (#94 writing rules).
    expect(ALL_TEXT).not.toMatch(/\b(?:every )?6 months\b(?! after)/);
    expect(ALL_TEXT).not.toMatch(/\b10 minutes\b/);
  });
});

describe('writing rules (#94)', () => {
  it.each(GUIDES.map((g) => [g.id, g] as const))(
    '%s: 1-7 steps, 200 words at most with the longest live values',
    (_id, g) => {
      expect(g.steps.length).toBeGreaterThan(0);
      expect(g.steps.length).toBeLessThanOrEqual(7);
      expect(guideWords(g)).toBeLessThanOrEqual(200);
      const longest = fillGuideText(guideText({ ...g, title: '' }), {
        no_show_after_mins: 240,
        verification_validity_months: 60,
      });
      expect(longest.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(200);
    },
  );

  it('has unique ids that work as URL anchors', () => {
    expect(new Set(GUIDES.map((g) => g.id)).size).toBe(GUIDES.length);
    for (const g of GUIDES) expect(g.id).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
  });

  it('has no unfinished or placeholder text', () => {
    expect(ALL_TEXT).not.toMatch(/\b(?:TODO|TBD|FIXME|XXX|lorem)\b/i);
    expect(ALL_TEXT).not.toMatch(/ {2}|\s[.,]|\.\./);
  });

  it('keeps sentences short (at most 30 words each)', () => {
    for (const g of GUIDES) {
      for (const sentence of guideText(g).split(/(?<=[.?!])\s+/)) {
        expect(sentence.split(/\s+/).length, `${g.id}: ${sentence}`).toBeLessThanOrEqual(30);
      }
    }
  });
});

describe('the guides follow the decisions', () => {
  it('Reception admins and Super admins both check IDs and renewals and both block courts (A3, A5)', () => {
    const role = text('your-role');
    expect(role).toMatch(/Reception admin: checks IDs[^.]*renewals/);
    expect(role).toMatch(/Reception admin:[^.]*blocks courts/);
    expect(guide('check-id').permission).toBe('review_ids');
    expect(guide('block-courts').permission).toBe('block_courts');
  });

  it('everyone renews every N months with a current AU ID card; no tenure tracking (R7, ADR-012)', () => {
    const check = text('check-id');
    expect(check).toContain('Faculty and staff who play use the same check');
    expect(check).toContain('today plus 6 months');
    expect(check).toMatch(/renews every 6 months with a current AU ID card/);
    expect(ALL_TEXT).not.toMatch(/graduat|tenure|programme length/i);
  });

  it('a custom end date is only for exceptions, up to 5 years ahead (F13)', () => {
    expect(text('check-id')).toContain(
      'only for an exception, such as a one-semester exchange student',
    );
    expect(text('check-id')).toContain('up to 5 years ahead');
    expect(text('fix-or-stop-access')).toContain('up to 5 years ahead');
  });

  it('bulk approve has no typed date: a different date means approving one by one', () => {
    const bulk = text('approve-several');
    expect(bulk).not.toMatch(/type one date|applies to everyone you ticked/i);
    expect(bulk).toContain('approve them on their own');
  });

  it('the approver sees the earlier reason when a student re-applies (G16)', () => {
    expect(text('check-id')).toContain('Last time: shows why they were turned down before.');
  });

  it('reject and stop-access reasons are compulsory, 5 to 300 characters (R1, H22)', () => {
    expect(text('reject-id')).toContain('5 to 300 characters');
    expect(text('fix-or-stop-access')).toMatch(/Revoke access…[^.]*5 to 300 characters/);
  });

  it('staff choose whether a rejected or stopped student may send new photos (H16)', () => {
    const reject = text('reject-id');
    expect(reject).toMatch(/Leave the box Let Asha send new photos ticked/);
    expect(reject).toContain('visit the sports office');
    const stop = text('fix-or-stop-access');
    expect(stop).toMatch(/Let Asha send new photos to ask again starts unticked/);
    expect(text('student-cannot-book')).toContain('visit the sports office');
    expect(text('student-emails')).toContain('visit the sports office');
  });

  it('alumni, past students and faculty, outsiders and family may not play (R3)', () => {
    expect(text('reject-id')).toContain(
      'Alumni, past students, past faculty, outside members and family may not play.',
    );
  });

  it('a staff cancel reason is compulsory, 5 to 500 characters, on Cancel a booking… (R1, H22)', () => {
    const cancel = text('cancel-booking');
    expect(cancel).toContain('Cancel a booking…');
    expect(cancel).toContain('5 to 500 characters');
    expect(cancel).not.toMatch(/press Cancel booking…/);
  });

  it('block reasons are at most 120 characters; repairs are an all-day block (H22, F23)', () => {
    expect(text('block-courts')).toContain('at most 120 characters');
    expect(text('block-courts')).toMatch(/repair[^.]*opening to closing time/);
    expect(text('courts-and-spots')).toMatch(/repair[^.]*Do not retire it[^.]*\. Use Block courts/);
  });

  it('Courts & spots: Add new sport, Add new court, Permanently retire court with a warning (R2, H23)', () => {
    const courts = text('courts-and-spots');
    expect(courts).toContain('Add new sport');
    expect(courts).toContain('Add new court');
    expect(courts).toContain('Permanently retire court');
    expect(courts).toMatch(/warning/i);
    expect(courts).not.toMatch(/switch it to Closed|Close and cancel|Opening it again/);
  });

  it('no capacity editing in V1: one student books a whole court (G30)', () => {
    expect(text('courts-and-spots')).toContain('Each court is booked by one student at a time.');
    expect(ALL_TEXT).not.toMatch(/capacity|spots free|how many spots/i);
  });

  it('a no-show can be undone until midnight the same day (G17)', () => {
    const noShow = text('mark-no-show');
    expect(noShow).toContain('until midnight the same day');
    expect(noShow).not.toMatch(/while the slot is still running/);
    expect(noShow).toContain('The No-show button shows from 15 minutes after the start.');
    // The freed court taken by someone else refuses Undo during and after the game (G17 edge).
    expect(noShow).toContain(
      'Undo is refused if another student has already booked the freed court',
    );
    expect(noShow).not.toMatch(/While the game is still on, Undo is refused/);
  });

  it('students accept the rules at first sign-in, at renewal, after a desk renewal and when they change (R3, G27, R6)', () => {
    expect(text('student-cannot-book')).toMatch(
      /first sign-in, at each renewal and when the rules change[^.]*agree to the rules/,
    );
    expect(text('fix-or-stop-access')).toMatch(/Extend access[^.]*agree to the rules again/);
  });

  it('personal data is deleted 6 months after access ends (A2, G28)', () => {
    expect(text('fix-or-stop-access')).toMatch(
      /6 months after a student’s access ends[^.]*deletes their photos and personal details/,
    );
  });

  it('emails say please do not reply and to visit the sports office (F6)', () => {
    expect(text('student-emails')).toMatch(/do not reply[^.]*visit the sports office/);
  });

  it('only four kinds of email, and failed ones show on the Activity log for Super admins', () => {
    const emails = guide('student-emails');
    expect(emails.steps).toHaveLength(4);
    expect(text('student-emails')).toMatch(/Super admin[^.]*Activity log[^.]*could not be sent/);
  });

  it('ended access cancels later bookings without an email (#79 daily job, Rule 7)', () => {
    expect(text('student-emails')).toContain(
      'When access ends, their later bookings are cancelled without an email.',
    );
  });

  it('History & export: the file has every matching row, and three charts are shown (G26)', () => {
    const history = text('download-history');
    expect(history).toContain('every row that matches your filters');
    expect(history).toContain(
      'three charts show bookings per month, use by court and busiest hours',
    );
    expect(history).not.toMatch(/rows you can see on screen/);
  });

  it('only Super admins delete ID photos, and only when the student asks', () => {
    expect(text('fix-or-stop-access')).toContain(
      'Delete ID photos… is for Super admins, only when the student asks.',
    );
  });
});
