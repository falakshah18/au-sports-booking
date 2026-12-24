/*
 * What a screen reader reads out of the toast live regions, as far as jsdom can tell (review of
 * #354, shared-1 and shared-r2-1). jsdom has no screen reader, so this follows the DOM rules they
 * work by:
 *
 * - Text is read out when it is added to a live region that was already in the page at the last
 *   frame. A region that arrives with the text already inside, or gets it in the same frame it
 *   arrived, is not reliably read out (NVDA and JAWS in Chrome).
 * - Text in a region that left the page, or that an open modal dialog (aria-modal="true") on top
 *   of it hides, is not read out.
 *
 * A "frame" is when `frame()` is called (tests with act), or the end of every task when
 * `eachTask` is set (tests of the real app with real timers).
 */

function topModal(): Element | undefined {
  const modals = document.querySelectorAll('[aria-modal="true"]');
  return modals[modals.length - 1];
}

/** Hidden by an open modal dialog that it is not inside. */
function covered(region: Element): boolean {
  const top = topModal();
  return top !== undefined && !top.contains(region);
}

export interface ReadOuts {
  /** A frame passes: what was added so far is read out, and the regions now in the page count. */
  frame: () => void;
  /** How many times `text` was read out since the watch began (ends the frame first). */
  count: (text: string | RegExp) => number;
  /** Everything read out so far, in order. */
  all: () => string[];
  stop: () => void;
}

export function watchReadOuts({ eachTask = false }: { eachTask?: boolean } = {}): ReadOuts {
  let known = new Set(document.querySelectorAll('[aria-live]'));
  const heard: string[] = [];
  const pending: MutationRecord[] = [];

  function frame() {
    pending.push(...observer.takeRecords());
    const records = pending.splice(0);
    for (const record of records) {
      const region = record.target instanceof Element ? record.target.closest('[aria-live]') : null;
      if (!region || !region.isConnected || !known.has(region) || covered(region)) continue;
      for (const node of record.addedNodes) {
        if (node.isConnected && node.textContent) heard.push(node.textContent);
      }
    }
    known = new Set(document.querySelectorAll('[aria-live]'));
  }

  // Records delivered at a microtask checkpoint (an async act, or every task) are kept.
  const observer = new MutationObserver((records) => {
    pending.push(...records);
    if (eachTask) frame();
  });
  observer.observe(document.body, { childList: true, subtree: true });

  const matches = (text: string | RegExp) => (said: string) =>
    typeof text === 'string' ? said.includes(text) : text.test(said);

  return {
    frame,
    count: (text) => {
      frame();
      return heard.filter(matches(text)).length;
    },
    all: () => {
      frame();
      return [...heard];
    },
    stop: () => observer.disconnect(),
  };
}
