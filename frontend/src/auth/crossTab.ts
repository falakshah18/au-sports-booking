/**
 * "Signed out" between the open tabs of this browser (F-07, cross-browser QA 25 Dec 2026). Sign
 * out in one tab used to leave the others showing the student's pages from cache until one of
 * their polls failed, so on a shared computer the next person saw them.
 *
 * The tab that signs out says so twice: on a BroadcastChannel, and by writing a new value to a
 * localStorage key, whose `storage` event reaches the other tabs of browsers without
 * BroadcastChannel (or where it cannot be opened). A tab that hears both acts once (the handler
 * does nothing when it is already signed out). Only an explicit Sign out is sent, never a 401: a
 * 401 that was on its way before a new sign-in elsewhere must not sign that new session out.
 *
 * Tabs can run different builds for a while after a deploy, so the format stays this small:
 * channel `au-sports:session`, message `{ type: 'signed-out', tab: <sender's id> }`; key
 * `au-sports:signed-out`, value `<time>:<sender's id>:<count>` (any new value is a sign-out).
 */
export const SESSION_CHANNEL = 'au-sports:session';
export const SIGNED_OUT_KEY = 'au-sports:signed-out';

/** This tab's id: its own message on the channel is ignored. */
const TAB = Math.random().toString(36).slice(2, 12);
/** Two sign-outs in the same millisecond still write two different values. */
let sent = 0;

interface SignedOutMessage {
  type: 'signed-out';
  tab: string;
}

function isSignedOutFromAnotherTab(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  const message = data as Partial<SignedOutMessage>;
  return message.type === 'signed-out' && typeof message.tab === 'string' && message.tab !== TAB;
}

function openChannel(): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === 'function' ? new BroadcastChannel(SESSION_CHANNEL) : null;
  } catch {
    return null; // blocked (a sandboxed frame, some privacy modes): storage still carries it
  }
}

/** Tell this browser's other tabs that the user signed out here. Never throws. */
export function announceSignedOut(): void {
  const channel = openChannel();
  if (channel) {
    try {
      channel.postMessage({ type: 'signed-out', tab: TAB } satisfies SignedOutMessage);
    } catch {
      // A channel closed under us: storage below still carries it.
    } finally {
      channel.close();
    }
  }
  try {
    // A new value every time: writing the same value again fires no `storage` event.
    sent += 1;
    localStorage.setItem(SIGNED_OUT_KEY, `${Date.now()}:${TAB}:${sent}`);
  } catch {
    // Storage blocked: the channel above carries it, or the next request's 401 does.
  }
}

/** Calls `onSignedOut` when another tab of this browser signs out. Returns the unsubscribe. */
export function onSignedOutElsewhere(onSignedOut: () => void): () => void {
  const channel = openChannel();
  if (channel) {
    channel.onmessage = (event: MessageEvent) => {
      if (isSignedOutFromAnotherTab(event.data)) onSignedOut();
    };
  }
  function onStorage(event: StorageEvent) {
    // `storage` never fires in the tab that wrote, so any new value is another tab's sign-out.
    // A removed key (null) or localStorage.clear() (key null) is not one.
    if (event.key === SIGNED_OUT_KEY && event.newValue) onSignedOut();
  }
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener('storage', onStorage);
    channel?.close();
  };
}
