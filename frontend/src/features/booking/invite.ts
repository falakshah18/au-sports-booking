/**
 * Invite friends (item 9 of the Dec 14 feedback): share a picture card, like music apps do, with a
 * message that ends in the invite link. One booking takes the whole court, so friends don't book
 * anything themselves: the card, the message and the link's preview tell them where and when.
 */

export type ShareResult = 'shared' | 'cancelled' | 'unsupported' | 'failed';

/** The phone has a share sheet (Web Share API). Desktop browsers mostly don't. */
export function canShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

/**
 * Opens the share sheet with the card picture and the message. Falls back to the message alone
 * when the browser can't share files. A dismissed sheet counts as "cancelled" (no toast).
 * The link travels inside `text`, never as `url`: Android apps append `url` to the text (the link
 * would appear twice) and some drop `text` when `url` is set.
 */
export async function shareInvite({
  title,
  text,
  file,
}: {
  title: string;
  text: string;
  file: File | null;
}): Promise<ShareResult> {
  if (!canShare()) return 'unsupported';
  const withFile = file ? { title, text, files: [file] } : null;
  const data =
    withFile && typeof navigator.canShare === 'function' && navigator.canShare(withFile)
      ? withFile
      : { title, text };
  try {
    await navigator.share(data);
    return 'shared';
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
    return 'failed';
  }
}

/** Copies the message. False when the clipboard is unavailable (e.g. plain HTTP on a LAN). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Saves a picture through a temporary download link. */
export function downloadFile(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  // Give the browser a moment to start the download before the URL goes away.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
