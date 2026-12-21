import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import { InviteFriendsButton } from './InviteFriendsButton';
import type { InviteBooking } from './inviteCard';

const booking: InviteBooking = {
  venue_id: 3,
  sport_name: 'Badminton',
  venue_name: 'Court 2',
  start_time: '2026-12-11T17:00:00+05:30',
  end_time: '2026-12-11T18:00:00+05:30',
};

const LINK = `${window.location.origin}/invite?venue=3&start=2026-12-11T17%3A00%3A00%2B05%3A30`;
const SENTENCE =
  "Let's play Badminton! I've booked Court 2 for Friday 11 December, 5:00 – 6:00 PM. See you there.";
const MESSAGE = `${SENTENCE}\n${LINK}`;
/** The message as the page shows it (Testing Library folds the line break into a space). */
const SHOWN = `${SENTENCE} ${LINK}`;
const ALT =
  'Invite card: Badminton, Court 2, Friday 11 December, 5:00 – 6:00 PM. Ananya booked the whole court.';

/** Sets (or removes, with `undefined`) a navigator property for one test. */
function setNav(key: 'share' | 'canShare' | 'clipboard', value: unknown) {
  Object.defineProperty(navigator, key, { value, configurable: true, writable: true });
}

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // The canvas is not implemented in jsdom (renderInviteCard returns null): keep its warning quiet.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  setNav('share', undefined);
  setNav('canShare', undefined);
  vi.restoreAllMocks();
});

async function openSheet(fullName: string | null = 'Ananya Iyer', b: InviteBooking = booking) {
  const user = userEvent.setup();
  // userEvent.setup() installs its own clipboard: replace it with one the test controls.
  writeText = vi.fn().mockResolvedValue(undefined);
  setNav('clipboard', { writeText });
  renderWithProviders(<InviteFriendsButton booking={b} />, {
    session: makeSession(makeMe({ full_name: fullName ?? '' })),
  });
  await user.click(screen.getByRole('button', { name: 'Invite friends' }));
  const dialog = await screen.findByRole('dialog', { name: 'Invite friends' });
  // Wait until the picture attempt has finished (Share is busy until then).
  await waitFor(() => expect(within(dialog).queryByRole('button', { busy: true })).toBeNull());
  return { user, dialog };
}

describe('InviteFriendsButton', () => {
  it('opens the "Invite friends" sheet with the card preview and the message', async () => {
    const { dialog } = await openSheet();
    expect(within(dialog).getByRole('figure', { name: ALT })).toBeInTheDocument();
    expect(within(dialog).getByText(SHOWN)).toBeVisible();
    expect(within(dialog).getByText('Copy message')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Copy message' })).toBeInTheDocument();
  });

  it('previews the ticket: invitation, sport, Day / Time / Court, who booked it and where', async () => {
    const { dialog } = await openSheet();
    const card = within(dialog).getByRole('figure', { name: ALT });
    expect(within(card).getByText("You're invited to play")).toBeInTheDocument();
    expect(within(card).getByText('Badminton')).toBeInTheDocument();
    // The details, each label over its value, the day short so it fits a third of the card.
    const details = [...card.querySelectorAll('dl > div')].map((row) => [
      row.querySelector('dt')?.textContent,
      row.querySelector('dd')?.textContent,
    ]);
    expect(details).toEqual([
      ['Day', 'Fri 11 Dec'],
      ['Time', '5:00 – 6:00 PM'],
      ['Court', 'Court 2'],
    ]);
    expect(
      within(card).getByText('Ananya booked the whole court · University Centre, Level 1'),
    ).toBeInTheDocument();
    expect(within(card).getByText(window.location.host)).toBeInTheDocument();
    // The University's photo of the sport and its official logo, both decorative: the card's
    // name says everything. Never "AU" in words (owner, 22 Dec).
    const images = [...card.querySelectorAll('img')];
    expect(images).toHaveLength(2);
    expect(images.every((img) => img.getAttribute('alt') === '')).toBe(true);
    expect(images[0].getAttribute('src')).toMatch(/badminton\.webp$/);
    expect(images[1].getAttribute('src')).toMatch(/\.webp$/);
    expect(card.textContent).not.toMatch(/\bAU\b/);
    expect(dialog.textContent).not.toMatch(/\bAU\b/);
  });

  it('labels the third detail by what the sport books (a table, a net, a ground)', async () => {
    const { dialog } = await openSheet('Ananya Iyer', {
      ...booking,
      sport_name: 'Table tennis',
      venue_name: 'Table 1',
    });
    const card = within(dialog).getByRole('figure', { name: /^Invite card: Table tennis/ });
    expect([...card.querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual([
      'Day',
      'Time',
      'Table',
    ]);
    expect(
      within(card).getByText('Ananya booked the whole court · University Centre'),
    ).toBeVisible();
  });

  it("shows the sport's initials instead of a photo for a sport the office added later", async () => {
    const { dialog } = await openSheet('Ananya Iyer', { ...booking, sport_name: 'Kabaddi' });
    const card = within(dialog).getByRole('figure', { name: /^Invite card: Kabaddi/ });
    expect(within(card).getByText('Ka')).toBeInTheDocument();
    // Only the logo is a picture; no place is known, so the line is who booked it alone.
    expect(card.querySelectorAll('img')).toHaveLength(1);
    expect(within(card).getByText('Ananya booked the whole court')).toBeInTheDocument();
  });

  it('says "The whole court is booked" when the host name is unknown', async () => {
    const { dialog } = await openSheet(null);
    expect(
      within(dialog).getByRole('figure', {
        name: 'Invite card: Badminton, Court 2, Friday 11 December, 5:00 – 6:00 PM. Booked the whole court.',
      }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/The whole court is booked/)).toBeInTheDocument();
  });

  it('has no Share button without navigator.share, and no Save image when the picture could not be drawn', async () => {
    const { dialog } = await openSheet();
    expect(within(dialog).queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Save image' })).not.toBeInTheDocument();
  });

  it('ends the message with the invite link, as text: nothing to /book, nothing to click', async () => {
    const { dialog } = await openSheet();
    const message = within(dialog).getByText(SHOWN);
    expect(message.textContent?.match(/https?:\/\/\S+/g)).toEqual([LINK]);
    expect(dialog.textContent?.match(/https?:\/\//g)).toHaveLength(1);
    expect(dialog.textContent).not.toMatch(/www\.|\/book|\?sport=|sports\.ahduni\.edu\.in/);
    expect(within(dialog).queryAllByRole('link')).toHaveLength(0);
    expect(dialog.querySelector('a[href]')).toBeNull();
  });

  it('Copy message copies the message and says "Message copied"', async () => {
    const { user, dialog } = await openSheet();
    await user.click(within(dialog).getByRole('button', { name: 'Copy message' }));
    expect(writeText).toHaveBeenCalledWith(MESSAGE);
    expect(await screen.findByText('Message copied')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('says so when the clipboard refuses', async () => {
    const { user, dialog } = await openSheet();
    writeText.mockRejectedValue(new Error('denied'));
    await user.click(within(dialog).getByRole('button', { name: 'Copy message' }));
    expect(
      await screen.findByText("We couldn't copy it. Select the message and copy it yourself."),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Copy message' })).toBeInTheDocument();
  });

  it('shows Share when navigator.share exists; sharing sends the message with its link (no url field) and closes', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    setNav('share', share);
    const { user, dialog } = await openSheet();
    await user.click(within(dialog).getByRole('button', { name: 'Share' }));
    expect(share).toHaveBeenCalledTimes(1);
    expect(share).toHaveBeenCalledWith({ title: 'Badminton · Court 2', text: MESSAGE });
    expect(share.mock.calls[0][0]).not.toHaveProperty('url');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps the sheet open and copies nothing when the share sheet is dismissed', async () => {
    setNav('share', vi.fn().mockRejectedValue(new DOMException('closed', 'AbortError')));
    const { user, dialog } = await openSheet();
    await user.click(within(dialog).getByRole('button', { name: 'Share' }));
    expect(screen.getByRole('dialog', { name: 'Invite friends' })).toBeInTheDocument();
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.queryByText('Message copied')).not.toBeInTheDocument();
  });

  it('copies the message instead when sharing fails', async () => {
    setNav('share', vi.fn().mockRejectedValue(new DOMException('no gesture', 'NotAllowedError')));
    const { user, dialog } = await openSheet();
    await user.click(within(dialog).getByRole('button', { name: 'Share' }));
    expect(writeText).toHaveBeenCalledWith(MESSAGE);
    expect(await screen.findByText('Message copied')).toBeInTheDocument();
  });

  it('closes with the Close button', async () => {
    const { user, dialog } = await openSheet();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('InviteFriendsButton — hostile names (attack)', () => {
  const evil: InviteBooking = {
    ...booking,
    sport_name: '<img src=x onerror="alert(1)">',
    venue_name: '<script>alert("court")</script>',
  };

  it('shows HTML-looking sport and court names as plain text', async () => {
    const { dialog } = await openSheet('<b>Mallory</b> Smith', evil);
    expect(within(dialog).getByText('<img src=x onerror="alert(1)">')).toBeInTheDocument();
    expect(within(dialog).getByText('<script>alert("court")</script>')).toBeInTheDocument();
    expect(dialog.querySelector('script')).toBeNull();
    expect(dialog.querySelector('img[src="x"]')).toBeNull();
    expect(dialog.querySelector('b')).toBeNull();
    expect(
      within(dialog).getByText(
        `Let's play <img src=x onerror="alert(1)">! I've booked <script>alert("court")</script> for Friday 11 December, 5:00 – 6:00 PM. See you there. ${LINK}`,
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/<b>Mallory<\/b> booked the whole court/)).toBeInTheDocument();
  });
});
