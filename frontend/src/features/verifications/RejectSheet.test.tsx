import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AXE_OPTIONS, axeViolations, clearViewport, PHONE, setViewport } from '@/test/a11y';
import { RejectSheet } from './RejectSheet';
import { QUICK_REASONS, REASON_MAX_LENGTH } from './verificationModel';

/**
 * Open item 22 (product owner, 19 Dec 2026): single rejection only, with 3 to 4 one-tap quick
 * reasons that fill the message box. The message stays editable and compulsory.
 */

const BLURRY = QUICK_REASONS.find((r) => r.code === 'PHOTO_UNCLEAR')!;
const NAME = QUICK_REASONS.find((r) => r.code === 'NAME_MISMATCH')!;
const EXPIRED = QUICK_REASONS.find((r) => r.id === 'expired')!;

function renderSheet() {
  const onReject = vi.fn();
  const onClose = vi.fn();
  const user = userEvent.setup();
  render(
    <RejectSheet
      studentName="Riya Shah"
      submitting={false}
      onReject={onReject}
      onClose={onClose}
    />,
  );
  const sheet = screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
  const box = within(sheet).getByRole('textbox', { name: /Message for Riya/ });
  const submit = within(sheet).getByRole('button', { name: 'Reject and tell Riya' });
  const quick = (label: string) => within(sheet).getByRole('button', { name: label });
  return { sheet, box, submit, quick, onReject, onClose, user };
}

afterEach(() => clearViewport());

describe('RejectSheet — quick reasons', () => {
  it('shows the four quick reasons as toggle buttons, none chosen, and an empty message box', () => {
    const { sheet, box } = renderSheet();
    const group = within(sheet).getByRole('group', { name: 'Quick reasons' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(QUICK_REASONS.map((r) => r.label));
    for (const button of buttons) expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(box).toHaveValue('');
    expect(box).toBeRequired();
    expect(box).toHaveAttribute('maxlength', String(REASON_MAX_LENGTH));
  });

  it('one tap fills the box with the reason and marks only that button pressed', async () => {
    const { box, quick, user } = renderSheet();

    await user.click(quick(BLURRY.label));
    expect(box).toHaveValue(BLURRY.message);
    expect(quick(BLURRY.label)).toHaveAttribute('aria-pressed', 'true');

    await user.click(quick(NAME.label));
    expect(box).toHaveValue(NAME.message);
    expect(quick(NAME.label)).toHaveAttribute('aria-pressed', 'true');
    expect(quick(BLURRY.label)).toHaveAttribute('aria-pressed', 'false');
  });

  it('sends the tapped reason with its code', async () => {
    const { quick, submit, onReject, user } = renderSheet();

    await user.click(quick(NAME.label));
    await user.click(submit);

    expect(onReject).toHaveBeenCalledWith('NAME_MISMATCH', NAME.message, true);
  });

  it('the filled text stays editable and the edited text is sent with the tapped code', async () => {
    const { box, quick, submit, onReject, user } = renderSheet();

    await user.click(quick(BLURRY.label));
    await user.type(box, ' Hold the card flat.');
    await user.click(submit);

    expect(onReject).toHaveBeenCalledWith(
      'PHOTO_UNCLEAR',
      `${BLURRY.message} Hold the card flat.`,
      true,
    );
    expect(quick(BLURRY.label)).toHaveAttribute('aria-pressed', 'true');
  });

  it('"ID card has expired" is sent as OTHER with its sentence', async () => {
    const { quick, submit, onReject, user } = renderSheet();

    await user.click(quick(EXPIRED.label));
    await user.click(submit);

    expect(onReject).toHaveBeenCalledWith('OTHER', EXPIRED.message, true);
  });

  it('a message typed without a quick reason is sent as OTHER', async () => {
    const { box, submit, onReject, user } = renderSheet();

    await user.type(box, 'Please send both sides of the card.');
    await user.click(submit);

    expect(onReject).toHaveBeenCalledWith('OTHER', 'Please send both sides of the card.', true);
  });

  it('clearing the box un-presses the reason, so a new text is not sent under its code', async () => {
    const { box, quick, submit, onReject, user } = renderSheet();

    await user.click(quick(NAME.label));
    await user.clear(box);
    expect(quick(NAME.label)).toHaveAttribute('aria-pressed', 'false');
    await user.type(box, 'Please come to the sports office.');
    await user.click(submit);

    expect(onReject).toHaveBeenCalledWith('OTHER', 'Please come to the sports office.', true);
  });

  it('still asks for a reason: nothing is sent with an empty or invisible message', async () => {
    const { box, submit, onReject, user } = renderSheet();

    await user.click(submit);
    expect(box).toHaveAccessibleDescription(
      /Write a short message for Riya \(5 to 300 characters\)/,
    );
    expect(box).toBeInvalid();
    fireEvent.change(box, { target: { value: '\u200b\u200c\u200d\u2060\u202e\u200b' } });
    await user.click(submit);
    fireEvent.change(box, { target: { value: '   ok  ' } });
    await user.click(submit);

    expect(onReject).not.toHaveBeenCalled();
  });

  it('a tap after an error clears the error', async () => {
    const { box, quick, submit, user } = renderSheet();

    await user.click(submit);
    expect(box).toBeInvalid();
    await user.click(quick(BLURRY.label));

    expect(box).not.toBeInvalid();
  });

  it('sends the cleaned text (direction overrides and outer spaces removed)', async () => {
    const { box, submit, onReject, user } = renderSheet();

    fireEvent.change(box, { target: { value: '  Please \u202eretake the photo.  ' } });
    await user.click(submit);

    expect(onReject).toHaveBeenCalledWith('OTHER', 'Please retake the photo.', true);
  });

  it('unticking "send new photos" sends allow_reupload false with the reason', async () => {
    const { sheet, quick, submit, onReject, user } = renderSheet();

    await user.click(quick(BLURRY.label));
    await user.click(within(sheet).getByRole('checkbox', { name: /Let Riya send new photos/ }));
    await user.click(submit);

    // The untouched quick reason follows the box: no "retake it" when they can't send photos.
    expect(onReject).toHaveBeenCalledWith('PHOTO_UNCLEAR', BLURRY.officeMessage, false);
  });

  it('works from the keyboard: Tab to a reason, Space or Enter to choose it', async () => {
    const { box, quick, user } = renderSheet();

    quick(EXPIRED.label).focus();
    await user.keyboard(' ');
    expect(box).toHaveValue(EXPIRED.message);
    quick(NAME.label).focus();
    await user.keyboard('{Enter}');
    expect(box).toHaveValue(NAME.message);
  });

  it('has no axe violations on a phone, before and after a tap and with an error', async () => {
    setViewport(PHONE);
    const { sheet, quick, submit, user } = renderSheet();
    // The sheet alone, WCAG rules only (the page-level landmark rules need the whole app; the
    // full page with the sheet open is scanned in a11y.interactions.test.tsx).
    const scan = () =>
      axeViolations(sheet, {
        runOnly: AXE_OPTIONS.runOnly,
        rules: { 'color-contrast': { enabled: false } },
      });

    expect(await scan()).toEqual([]);
    await user.click(submit);
    expect(await scan()).toEqual([]);
    await user.click(quick(BLURRY.label));
    expect(await scan()).toEqual([]);
  });
});

/* Raters 22 Dec 2026: iphone-small IPS-02/03, a11y A14, tablet T11. */
describe('RejectSheet — rater fixes', () => {
  it('an empty "Reject and tell" moves focus to the message box and scrolls it into view', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const { box, submit, user } = renderSheet();

    await user.click(submit);

    expect(box).toHaveFocus();
    expect(box).toBeInvalid();
    expect(scrolled).toHaveBeenCalled();
  });

  it('with "send new photos" unticked first, a quick reason asks them to visit the sports office', async () => {
    const { sheet, box, quick, submit, onReject, user } = renderSheet();

    await user.click(within(sheet).getByRole('checkbox', { name: /Let Riya send new photos/ }));
    await user.click(quick(NAME.label));

    expect(box).toHaveValue(NAME.officeMessage);
    expect((box as HTMLTextAreaElement).value).not.toMatch(/send photos/);
    await user.click(submit);
    expect(onReject).toHaveBeenCalledWith('NAME_MISMATCH', NAME.officeMessage, false);
  });

  it('ticking it again puts the photo wording back, but never rewrites a message staff edited', async () => {
    const { sheet, box, quick, user } = renderSheet();
    const reupload = within(sheet).getByRole('checkbox', { name: /Let Riya send new photos/ });

    await user.click(quick(BLURRY.label));
    await user.click(reupload);
    expect(box).toHaveValue(BLURRY.officeMessage);
    await user.click(reupload);
    expect(box).toHaveValue(BLURRY.message);

    fireEvent.change(box, { target: { value: 'Please come and see us at the office.' } });
    await user.click(reupload);
    expect(box).toHaveValue('Please come and see us at the office.');
  });

  it('shows how much of the 300 characters is used, and the limit when a paste is cut', async () => {
    const { sheet, box, quick, user } = renderSheet();
    expect(within(sheet).getByText(`0 / ${REASON_MAX_LENGTH}`)).toBeInTheDocument();

    await user.click(quick(BLURRY.label));
    expect(
      within(sheet).getByText(`${BLURRY.message.length} / ${REASON_MAX_LENGTH}`),
    ).toBeInTheDocument();

    fireEvent.change(box, { target: { value: 'x'.repeat(REASON_MAX_LENGTH) } });
    expect(
      within(sheet).getByText(`${REASON_MAX_LENGTH} / ${REASON_MAX_LENGTH}`),
    ).toBeInTheDocument();
    expect(within(sheet).getByText(/That.s the limit/)).toBeInTheDocument();
  });
});

describe('RejectSheet — cannot be closed while the rejection is on its way', () => {
  it('ignores Escape while submitting is true', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <RejectSheet
        studentName="Riya Shah"
        submitting={true}
        onReject={vi.fn()}
        onClose={onClose}
      />,
    );
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('still closes on Escape when it is not submitting', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <RejectSheet
        studentName="Riya Shah"
        submitting={false}
        onReject={vi.fn()}
        onClose={onClose}
      />,
    );
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});
