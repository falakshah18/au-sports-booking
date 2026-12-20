import { afterEach, describe, expect, it, vi } from 'vitest';
import { canShare, copyText, downloadFile, shareInvite } from './invite';

const file = new File(['png'], 'badminton-court-2-friday-11-december.png', { type: 'image/png' });
const data = {
  title: 'Badminton · Court 2',
  text:
    "Let's play Badminton! I've booked Court 2 for Friday 11 December, 5:00 – 6:00 PM. See you there.\n" +
    'https://sportsbooking-ahduni.web.app/invite?venue=3&start=2026-12-11T17%3A00%3A00%2B05%3A30',
};

function setNavigator(nav: Record<string, unknown>) {
  vi.stubGlobal('navigator', nav);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('canShare', () => {
  it('is true only when navigator.share is a function', () => {
    setNavigator({ share: vi.fn() });
    expect(canShare()).toBe(true);
    setNavigator({ share: 'yes' });
    expect(canShare()).toBe(false);
    setNavigator({});
    expect(canShare()).toBe(false);
  });
});

describe('shareInvite (Invite friends)', () => {
  it('shares the picture with the message when the browser accepts files', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const canShareFn = vi.fn().mockReturnValue(true);
    setNavigator({ share, canShare: canShareFn });
    await expect(shareInvite({ ...data, file })).resolves.toBe('shared');
    expect(canShareFn).toHaveBeenCalledWith({ ...data, files: [file] });
    expect(share).toHaveBeenCalledWith({ ...data, files: [file] });
  });

  it('shares the message alone when the browser refuses files', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    setNavigator({ share, canShare: vi.fn().mockReturnValue(false) });
    await expect(shareInvite({ ...data, file })).resolves.toBe('shared');
    expect(share).toHaveBeenCalledWith(data);
  });

  it('shares the message alone when navigator.canShare does not exist', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    setNavigator({ share });
    await expect(shareInvite({ ...data, file })).resolves.toBe('shared');
    expect(share).toHaveBeenCalledWith(data);
  });

  it('shares the message alone when there is no picture (canvas unavailable)', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const canShareFn = vi.fn().mockReturnValue(true);
    setNavigator({ share, canShare: canShareFn });
    await expect(shareInvite({ ...data, file: null })).resolves.toBe('shared');
    expect(canShareFn).not.toHaveBeenCalled();
    expect(share).toHaveBeenCalledWith(data);
  });

  it("is 'unsupported' without navigator.share and opens nothing", async () => {
    const canShareFn = vi.fn();
    setNavigator({ canShare: canShareFn });
    await expect(shareInvite({ ...data, file })).resolves.toBe('unsupported');
    expect(canShareFn).not.toHaveBeenCalled();
  });

  it("is 'cancelled' when the student dismisses the share sheet", async () => {
    setNavigator({ share: vi.fn().mockRejectedValue(new DOMException('closed', 'AbortError')) });
    await expect(shareInvite({ ...data, file: null })).resolves.toBe('cancelled');
  });

  it.each([
    ['NotAllowedError', new DOMException('no gesture', 'NotAllowedError')],
    ['DataError', new DOMException('bad data', 'DataError')],
    ['TypeError', new TypeError('boom')],
    ['a plain AbortError-named object (not a DOMException)', { name: 'AbortError' }],
  ])("is 'failed' on %s", async (_name, error) => {
    setNavigator({ share: vi.fn().mockRejectedValue(error) });
    await expect(shareInvite({ ...data, file: null })).resolves.toBe('failed');
  });

  it('sends the link inside the text, never as a separate url (Android would print it twice)', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    setNavigator({ share, canShare: () => true });
    await shareInvite({ ...data, file });
    expect(share.mock.calls[0][0]).not.toHaveProperty('url');
    const sent = share.mock.calls[0][0] as ShareData;
    expect(sent.text).toContain('/invite?venue=3&start=');
  });
});

describe('copyText', () => {
  it('is true when the clipboard takes the text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setNavigator({ clipboard: { writeText } });
    await expect(copyText(data.text)).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith(data.text);
  });

  it('is false when the clipboard refuses', async () => {
    setNavigator({ clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    await expect(copyText(data.text)).resolves.toBe(false);
  });

  it('is false when there is no clipboard at all (plain-HTTP LAN)', async () => {
    setNavigator({});
    await expect(copyText(data.text)).resolves.toBe(false);
  });
});

describe('downloadFile', () => {
  it('clicks a temporary link named after the file, then frees the URL', () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn().mockReturnValue('blob:card');
    const revokeObjectURL = vi.fn();
    const original = {
      create: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
      revoke: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
    };
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const clicks: HTMLAnchorElement[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicks.push(this);
    });

    downloadFile(file);

    expect(createObjectURL).toHaveBeenCalledWith(file);
    expect(clicks).toHaveLength(1);
    expect(clicks[0].download).toBe(file.name);
    expect(clicks[0].getAttribute('href')).toBe('blob:card');
    expect(document.querySelector('a[download]')).toBeNull();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:card');
    click.mockRestore();
    for (const [key, descriptor] of [
      ['createObjectURL', original.create],
      ['revokeObjectURL', original.revoke],
    ] as const) {
      if (descriptor) Object.defineProperty(URL, key, descriptor);
      else Reflect.deleteProperty(URL, key);
    }
  });
});
