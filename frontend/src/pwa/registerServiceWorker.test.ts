/* eslint-disable @typescript-eslint/require-await -- the fakes mimic promise-returning browser APIs */
/**
 * The page side of the service worker: it registers /sw.js, notices a new version that is waiting,
 * and swaps to it only when the student asks (then reloads once).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServiceWorkerUpdater } from './registerServiceWorker';

class FakeWorker extends EventTarget {
  state: ServiceWorkerState = 'installing';
  postMessage = vi.fn();
  finish(state: ServiceWorkerState) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

class FakeRegistration extends EventTarget {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  update = vi.fn(async () => undefined);
  startInstalling() {
    const worker = new FakeWorker();
    this.installing = worker;
    this.dispatchEvent(new Event('updatefound'));
    return worker;
  }
}

function setup({ controller = true }: { controller?: boolean } = {}) {
  const registration = new FakeRegistration();
  const container = Object.assign(new EventTarget(), {
    controller: controller ? ({} as ServiceWorker) : null,
    register: vi.fn(async () => registration),
  });
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
  });
  const reload = vi.fn();
  const timers: Array<() => void> = [];
  const active = { postMessage: vi.fn() };
  Object.assign(container, { ready: Promise.resolve({ active }) });
  const updater = createServiceWorkerUpdater({
    loadedAssets: () => ['https://sports.example/assets/BookPage-1.js'],
    container: container as unknown as ServiceWorkerContainer,
    document: doc as unknown as Document,
    reload,
    setInterval: (fn: () => void) => {
      timers.push(fn);
      return 1;
    },
  });
  return { registration, container, doc, reload, timers, updater, active };
}

beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

describe('registering', () => {
  it('registers /sw.js for the whole site and always re-reads the script', async () => {
    const { container, updater } = setup();
    await updater.start();
    expect(container.register).toHaveBeenCalledWith('/sw.js', {
      scope: '/',
      updateViaCache: 'none',
    });
  });

  it('tells the worker which built files this page already loaded, so they are kept', async () => {
    const { updater, active } = setup();
    await updater.start();
    await Promise.resolve();
    expect(active.postMessage).toHaveBeenCalledWith({
      type: 'KEEP',
      urls: ['https://sports.example/assets/BookPage-1.js'],
    });
  });

  it('names the loaded files again once the worker takes control (files loaded in between)', async () => {
    const { container, updater } = setup({ controller: false });
    await updater.start();
    const controller = { postMessage: vi.fn() };
    Object.assign(container, { controller });
    container.dispatchEvent(new Event('controllerchange'));
    expect(controller.postMessage).toHaveBeenCalledWith({
      type: 'KEEP',
      urls: ['https://sports.example/assets/BookPage-1.js'],
    });
  });

  it('does nothing in a browser without service workers', async () => {
    const updater = createServiceWorkerUpdater({
      loadedAssets: () => [],
      container: undefined,
      document: document,
      reload: vi.fn(),
      setInterval: vi.fn(),
    });
    await expect(updater.start()).resolves.toBeUndefined();
    expect(updater.getSnapshot()).toBe(false);
  });

  it('keeps the app working, with a warning, if registering fails', async () => {
    const { container, updater } = setup();
    container.register.mockRejectedValueOnce(new Error('blocked'));
    await expect(updater.start()).resolves.toBeUndefined();
    expect(updater.getSnapshot()).toBe(false);
    expect(console.warn).toHaveBeenCalled();
  });

  it('keeps the app working, with a warning, if registering resolves with no registration', async () => {
    // Seen when automation blocks service workers: register() resolves with nothing instead of
    // rejecting. The app must not throw on every page.
    const { container, updater } = setup();
    container.register.mockResolvedValueOnce(undefined as unknown as FakeRegistration);
    await expect(updater.start()).resolves.toBeUndefined();
    expect(updater.getSnapshot()).toBe(false);
    expect(console.warn).toHaveBeenCalled();
  });

  it('starts only once, however often it is called', async () => {
    const { container, updater } = setup();
    await updater.start();
    await updater.start();
    expect(container.register).toHaveBeenCalledTimes(1);
  });
});

describe('noticing a new version', () => {
  it('is not an update when the very first worker installs (nothing was running before)', async () => {
    const { registration, updater } = setup({ controller: false });
    await updater.start();
    registration.startInstalling().finish('installed');
    expect(updater.getSnapshot()).toBe(false);
  });

  it('is an update when a new worker finishes installing while an older one runs the page', async () => {
    const { registration, updater } = setup();
    const listener = vi.fn();
    updater.subscribe(listener);
    await updater.start();
    registration.startInstalling().finish('installed');
    expect(updater.getSnapshot()).toBe(true);
    expect(listener).toHaveBeenCalled();
  });

  it('knows about a version that was already waiting when the page opened', async () => {
    const { registration, updater } = setup();
    registration.waiting = new FakeWorker();
    await updater.start();
    expect(updater.getSnapshot()).toBe(true);
  });

  it('ignores a worker that fails to install', async () => {
    const { registration, updater } = setup();
    await updater.start();
    registration.startInstalling().finish('redundant');
    expect(updater.getSnapshot()).toBe(false);
  });

  /*
   * WebKit (Safari, and so every iOS browser) delivers the first worker's "installed" state change
   * late: after the worker has activated, claimed the page and `controller` is already set. Seen
   * on the live site in about half of fresh iPhone, iPad and Safari profiles (rater reports,
   * 22 Dec 2026). Chromium reports "installed" while `controller` is still null.
   */
  describe('a first visit in WebKit (installed is reported after the claim)', () => {
    it('is not an update when controller is set before "installed" arrives', async () => {
      const { registration, container, updater } = setup({ controller: false });
      const first = new FakeWorker();
      registration.installing = first; // already installing when register() resolves
      await updater.start();
      // The claim lands first: controller is this very worker…
      Object.assign(container, { controller: first });
      container.dispatchEvent(new Event('controllerchange'));
      // …and only then does the page hear "installed".
      first.finish('installed');
      expect(updater.getSnapshot()).toBe(false);
    });

    it('is not an update even when WebKit hands out a different object for the controller', async () => {
      const { registration, container, updater } = setup({ controller: false });
      await updater.start();
      const first = registration.startInstalling();
      Object.assign(container, { controller: { postMessage: vi.fn() } });
      container.dispatchEvent(new Event('controllerchange'));
      first.finish('installed');
      expect(updater.getSnapshot()).toBe(false);
    });

    it('is not an update when register() resolves late, with the first worker in "waiting"', async () => {
      const { registration, container, updater } = setup({ controller: false });
      const first = new FakeWorker();
      first.state = 'installed';
      registration.waiting = first;
      container.register.mockImplementationOnce(async () => {
        // By the time the promise settles the worker has claimed the page.
        Object.assign(container, { controller: first });
        return registration;
      });
      await updater.start();
      expect(updater.getSnapshot()).toBe(false);
    });

    it('is not an update when the first worker is only seen through updatefound', async () => {
      const { registration, container, updater } = setup({ controller: false });
      await updater.start(); // register() resolved before `installing` was set
      const first = registration.startInstalling();
      Object.assign(container, { controller: first });
      first.finish('installed');
      first.finish('installed'); // a repeated event changes nothing
      expect(updater.getSnapshot()).toBe(false);
    });

    it('still offers a real update that arrives later in the same visit', async () => {
      const { registration, container, updater } = setup({ controller: false });
      await updater.start();
      const first = registration.startInstalling();
      Object.assign(container, { controller: first });
      container.dispatchEvent(new Event('controllerchange'));
      first.finish('installed');
      first.finish('activated');
      expect(updater.getSnapshot()).toBe(false);
      // Half an hour later a new release is found.
      const next = registration.startInstalling();
      next.finish('installed');
      expect(updater.getSnapshot()).toBe(true);
    });
  });

  describe('a first visit in Chromium (installed is reported before the claim)', () => {
    it('is not an update, and a later release still is', async () => {
      const { registration, container, updater } = setup({ controller: false });
      await updater.start();
      const first = registration.startInstalling();
      first.finish('installed');
      first.finish('activating');
      Object.assign(container, { controller: first });
      container.dispatchEvent(new Event('controllerchange'));
      first.finish('activated');
      expect(updater.getSnapshot()).toBe(false);
      registration.startInstalling().finish('installed');
      expect(updater.getSnapshot()).toBe(true);
    });
  });

  describe('events in odd orders (break it)', () => {
    it('never offers the worker that already runs the page', async () => {
      const { registration, container, updater } = setup();
      await updater.start();
      const worker = registration.startInstalling();
      Object.assign(container, { controller: worker });
      worker.finish('installed');
      expect(updater.getSnapshot()).toBe(false);
    });

    it('updatefound twice for the same worker is still one first install', async () => {
      const { registration, container, updater } = setup({ controller: false });
      await updater.start();
      const first = registration.startInstalling();
      registration.dispatchEvent(new Event('updatefound'));
      Object.assign(container, { controller: first });
      first.finish('installed');
      expect(updater.getSnapshot()).toBe(false);
    });

    it('an update during a page that was controlled from the start is offered once', async () => {
      const { registration, updater } = setup();
      const listener = vi.fn();
      updater.subscribe(listener);
      await updater.start();
      const next = registration.startInstalling();
      next.finish('installed');
      next.finish('installed');
      registration.startInstalling().finish('installed');
      expect(updater.getSnapshot()).toBe(true);
      expect(listener).toHaveBeenCalledTimes(1);
    });
  });

  it('stops telling a listener after it unsubscribes', async () => {
    const { registration, updater } = setup();
    const listener = vi.fn();
    const off = updater.subscribe(listener);
    off();
    await updater.start();
    registration.startInstalling().finish('installed');
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('looking for new versions', () => {
  it('checks when the app comes back to the front, not when it goes to the back', async () => {
    const { registration, doc, updater } = setup();
    await updater.start();
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(registration.update).not.toHaveBeenCalled();
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('also checks on a timer, and a failed check (offline) is not an error', async () => {
    const { registration, timers, updater } = setup();
    registration.update.mockRejectedValueOnce(new TypeError('offline'));
    await updater.start();
    timers[0]();
    await Promise.resolve();
    expect(registration.update).toHaveBeenCalledTimes(1);
  });
});

describe('switching to the new version', () => {
  it('asks the waiting worker to take over, then reloads once it has', async () => {
    const { registration, container, reload, updater } = setup();
    const waiting = new FakeWorker();
    registration.waiting = waiting;
    await updater.start();
    updater.applyUpdate();
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled();
    container.dispatchEvent(new Event('controllerchange'));
    container.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload when a worker takes over without the student asking (first visit)', async () => {
    const { container, reload, updater } = setup({ controller: false });
    await updater.start();
    container.dispatchEvent(new Event('controllerchange'));
    expect(reload).not.toHaveBeenCalled();
  });

  it('just reloads when the waiting version has already taken over (another tab applied it)', async () => {
    const { registration, reload, updater } = setup();
    const waiting = new FakeWorker();
    registration.waiting = waiting;
    await updater.start();
    waiting.finish('activated');
    updater.applyUpdate();
    // No controllerchange will come for a worker that is already active: reload now.
    expect(reload).toHaveBeenCalledTimes(1);
    updater.applyUpdate();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does nothing when there is no waiting version', async () => {
    const { reload, updater } = setup();
    await updater.start();
    updater.applyUpdate();
    expect(reload).not.toHaveBeenCalled();
  });
});
