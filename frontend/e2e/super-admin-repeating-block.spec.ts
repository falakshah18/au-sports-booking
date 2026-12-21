import type { Page } from '@playwright/test';
import { signInAs } from './helpers/auth';
import { people, resetData, seedBooking, venues } from './helpers/fixtures';
import { mailpit } from './helpers/mailpit';
import { expectNoShortNameInEmail } from './helpers/naming';
import { emailQueueDrained, expectOnlyEmailTo, outboxTotal } from './helpers/outbox';
import { expect, serverDay, test } from './helpers/test';

const REASON = 'Inter-university badminton trials';
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The weekday of the server's day `daysAhead` from now, as the weekday buttons name it. */
function weekday(daysAhead: number): string {
  // serverDay is the IST calendar day; noon UTC on it is the same weekday everywhere.
  return WEEKDAYS[new Date(`${serverDay(daysAhead)}T12:00:00Z`).getUTCDay()];
}

/**
 * #89: a repeating block over two weeks (tomorrow's weekday and the one two days later) on
 * Badminton Court 1, 10:00 to 12:00. The student booked twice tomorrow gets one email for both;
 * moving the whole series' end to 13:00 cancels (and emails) only the newly covered booking;
 * removing the whole series sends nothing and leaves the cancelled bookings cancelled
 * (api-design.md, PATCH and DELETE /admin/blocks/{id}?scope=series).
 */
test.describe.serial('super admin blocks a court every week', () => {
  test.beforeAll(() => {
    resetData();
    seedBooking(people.ananya.email, venues.badminton, 'tomorrow-10:00');
    seedBooking(people.ananya.email, venues.badminton, 'tomorrow-11:00');
  });
  test.beforeEach(() => mailpit.clear());

  /** Desktop: one panel. Mobile: a three-step wizard. Both end on the same save button. */
  async function fillSeries(page: Page, isMobile: boolean) {
    const picker = page.getByRole('button', { name: 'Badminton Badminton Court 1' });
    const newBlock = page.getByRole('button', { name: 'New block', exact: true }).first();
    await expect(picker.or(newBlock).first()).toBeVisible();
    if (!(await picker.isVisible())) await newBlock.click();
    const next = async (name: string) => {
      if (isMobile) await page.getByRole('button', { name }).click();
    };
    await picker.click();
    await next('Next: when');
    await page.getByLabel('First day').fill(serverDay(1));
    await page.getByLabel('Starts').fill('10:00');
    await page.getByLabel('Ends').fill('12:00');
    // Turning repeat on picks the first day's weekday; add the one two days later.
    await page.getByRole('switch', { name: /^Repeat every week/ }).click();
    const first = page.getByRole('button', { name: weekday(1), exact: true });
    const second = page.getByRole('button', { name: weekday(3), exact: true });
    await expect(first).toHaveAttribute('aria-pressed', 'true');
    await second.click();
    await expect(second).toHaveAttribute('aria-pressed', 'true');
    await page.getByLabel('Until').fill(serverDay(13));
    await next('Next: reason & check');
    await page.getByLabel('Reason students will see').fill(REASON);
  }

  test('creating, editing and removing the series email each affected student once', async ({
    page,
    isMobile,
  }) => {
    await signInAs(page, people.superAdmin, '/admin/blocks');
    await fillSeries(page, isMobile);

    // Create: both of Ananya's bookings tomorrow fall under the first day.
    await expect(page.getByText('1 student has booked these times')).toBeVisible();
    await page.getByRole('button', { name: 'Block & cancel 2 bookings' }).click();
    const edit = page.getByRole('button', { name: new RegExp(`^Edit block: .*${REASON}`) });
    await expect(edit).toBeVisible();

    const created = await mailpit.waitFor({
      to: people.ananya.email,
      subjectContains: 'cancelled',
    });
    expect(created.subject).toBe(
      '2 of your sports bookings at Ahmedabad University were cancelled',
    );
    expect(created.text).toContain('Hi Ananya,');
    expectNoShortNameInEmail(created);
    expect(created.text).toContain(
      'The sports office blocked a court you had booked, so these bookings were cancelled:',
    );
    expect(created.text.match(/Badminton · Badminton Court 1 · /g)).toHaveLength(2);
    expect(created.text).toContain(`Reason: “${REASON}”`);
    await expectOnlyEmailTo(page.request, people.ananya.email);

    // Edit the whole series to end at 13:00: only Rohan's new 12:00 booking is cancelled.
    seedBooking(people.rohan.email, venues.badminton, 'tomorrow-12:00');
    await mailpit.clear();
    await edit.click();
    // The edit form (the desktop page may still show the New block panel beside it).
    const form = page
      .locator('form')
      .filter({ has: page.getByRole('group', { name: 'Change which days?' }) });
    await form.getByRole('radio', { name: /^Every day in this series \(\d+ days\)$/ }).check();
    await form.getByLabel('Ends').fill('13:00');
    await form.getByRole('button', { name: 'Save & cancel 1 booking' }).click();
    await expect(
      page.getByText('Block changed. 1 booking was cancelled and the students emailed.'),
    ).toBeVisible();

    const edited = await mailpit.waitFor({ to: people.rohan.email, subjectContains: 'cancelled' });
    expect(edited.subject).toMatch(/^Your Badminton booking on .* at 12:00 PM was cancelled$/);
    expect(edited.text).toContain('Hi Rohan,');
    expectNoShortNameInEmail(edited);
    expect(edited.text).toContain(`Reason: “${REASON}”`);
    await expectOnlyEmailTo(page.request, people.rohan.email); // nothing new for Ananya

    // Remove the whole series: nothing is queued, the bookings it cancelled stay cancelled.
    await mailpit.clear();
    const queued = await outboxTotal(page.request);
    await page.getByRole('button', { name: new RegExp(`^Remove block: .*${REASON}`) }).click();
    const sheet = page.getByRole('alertdialog', { name: 'Remove this block?' });
    await sheet.getByRole('radio', { name: /^Every day in this series \(\d+ days\)$/ }).check();
    await sheet.getByRole('button', { name: /^Remove \d+ days$/ }).click();
    await expect(
      page.getByText('Block removed. Students can book these times again.'),
    ).toBeVisible();
    await expect(edit).toBeHidden();
    expect(await outboxTotal(page.request)).toBe(queued);
    await emailQueueDrained(page.request);
    expect(await mailpit.total()).toBe(0);

    const query = new URLSearchParams({
      q: 'Ananya',
      from_date: serverDay(),
      to_date: serverDay(1),
    });
    const bookings = await page.request.get(`/api/v1/admin/bookings/history?${query.toString()}`);
    expect(bookings.status()).toBe(200);
    const history = (await bookings.json()) as { items: { status: string }[] };
    expect(history.items.map((b) => b.status)).toEqual([
      'CANCELLED_BY_ADMIN',
      'CANCELLED_BY_ADMIN',
    ]);
  });
});
