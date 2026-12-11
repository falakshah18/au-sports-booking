export type ShareResult = 'shared' | 'copied' | 'cancelled' | 'failed';

/**
 * Invite friends: the phone's share sheet (Web Share API) where available, otherwise copy the
 * link to the clipboard. A dismissed share sheet counts as "cancelled" (no toast).
 */
export async function shareOrCopy(data: {
  title: string;
  text: string;
  url: string;
}): Promise<ShareResult> {
  if (typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare(data))) {
    try {
      await navigator.share(data);
      return 'shared';
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
      // Some browsers refuse share() (e.g. no user activation): fall back to copying.
    }
  }
  try {
    await navigator.clipboard.writeText(data.url);
    return 'copied';
  } catch {
    return 'failed';
  }
}
