import { describe, expect, it } from 'vitest';
import { createInstallMemory, INSTALLED_KEY, SHOWN_THIS_SESSION_KEY } from './installMemory';

/** A Storage stand-in that keeps values in a Map. */
function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, String(value)),
  };
}

/** Storage that refuses everything (Safari with storage blocked, a full quota). */
function brokenStorage(): Storage {
  const fail = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };
  return { length: 0, clear: fail, getItem: fail, key: fail, removeItem: fail, setItem: fail };
}

function memory({ local = memoryStorage(), session = memoryStorage() } = {}) {
  return createInstallMemory({ local: () => local, session: () => session });
}

describe('the app is installed (kept in localStorage)', () => {
  it('is not known to be installed at first', () => {
    expect(memory().isInstalled()).toBe(false);
  });

  it('is remembered for the next visit in this browser', () => {
    const local = memoryStorage();
    memory({ local }).rememberInstalled();
    expect(local.getItem(INSTALLED_KEY)).toBe('1');
    // A new page load: a fresh module, the same storage.
    expect(memory({ local }).isInstalled()).toBe(true);
  });

  it('only "1" counts: junk in storage is ignored', () => {
    for (const junk of ['true', 'yes', '0', '', '1 ', '<script>', '9'.repeat(400)]) {
      const local = memoryStorage();
      local.setItem(INSTALLED_KEY, junk);
      expect(memory({ local }).isInstalled()).toBe(false);
    }
  });

  it('is forgotten when the browser offers installation again (it was uninstalled)', () => {
    const local = memoryStorage();
    const store = memory({ local });
    store.rememberInstalled();
    store.forgetInstalled();
    expect(store.isInstalled()).toBe(false);
    expect(local.getItem(INSTALLED_KEY)).toBeNull();
  });

  it('forgetting wins even when the stored value cannot be removed', () => {
    const local = memoryStorage();
    local.setItem(INSTALLED_KEY, '1');
    local.removeItem = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    const store = memory({ local });
    expect(store.isInstalled()).toBe(true);
    store.forgetInstalled();
    expect(store.isInstalled()).toBe(false);
  });

  it('storage that throws: remembered in memory for this visit, and nothing throws', () => {
    const store = memory({ local: brokenStorage() });
    expect(store.isInstalled()).toBe(false);
    expect(() => store.rememberInstalled()).not.toThrow();
    expect(store.isInstalled()).toBe(true);
    expect(() => store.forgetInstalled()).not.toThrow();
    expect(store.isInstalled()).toBe(false);
  });

  it('no storage at all (getter returns null or throws): memory only', () => {
    const store = createInstallMemory({
      local: () => null,
      session: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    store.rememberInstalled();
    store.rememberShown();
    expect(store.isInstalled()).toBe(true);
    expect(store.shownThisSession()).toBe(true);
  });
});

describe('shown once this browser session (kept in sessionStorage)', () => {
  it('has not been shown at first, and is remembered once shown', () => {
    const session = memoryStorage();
    const store = memory({ session });
    expect(store.shownThisSession()).toBe(false);
    store.rememberShown();
    expect(session.getItem(SHOWN_THIS_SESSION_KEY)).toBe('1');
    // Another page load in the same tab: still shown.
    expect(memory({ session }).shownThisSession()).toBe(true);
  });

  it('a new browser session (a new tab, the browser reopened) shows it again', () => {
    const store = memory({ session: memoryStorage() });
    store.rememberShown();
    expect(memory({ session: memoryStorage() }).shownThisSession()).toBe(false);
  });

  it('only "1" counts', () => {
    const session = memoryStorage();
    session.setItem(SHOWN_THIS_SESSION_KEY, 'shown');
    expect(memory({ session }).shownThisSession()).toBe(false);
  });

  it('sessionStorage that throws: remembered in memory for this visit', () => {
    const store = memory({ session: brokenStorage() });
    expect(store.shownThisSession()).toBe(false);
    expect(() => store.rememberShown()).not.toThrow();
    expect(store.shownThisSession()).toBe(true);
  });

  it('keeps the two apart: shown this session is not "installed"', () => {
    const store = memory();
    store.rememberShown();
    expect(store.isInstalled()).toBe(false);
  });

  it('resetMemory forgets the in-memory fallback (tests only)', () => {
    const store = memory({ local: brokenStorage(), session: brokenStorage() });
    store.rememberInstalled();
    store.rememberShown();
    store.resetMemory();
    expect(store.isInstalled()).toBe(false);
    expect(store.shownThisSession()).toBe(false);
  });
});
