import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test as base, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { RECORD_CARD_MOUNT } from './installCard';

/** The deployed site under test. */
export const LIVE_URL = (process.env.LIVE_URL ?? 'https://sportsbooking-ahduni.web.app').replace(
  /\/$/,
  '',
);

/** Screenshots, axe and layout JSON: <REPORT_DIR>/<project>/<page>.<ext>. */
export const REPORT_DIR = resolve(
  process.env.LIVE_REPORT_DIR ?? join(import.meta.dirname, '..', 'results'),
);

/** Write an artefact for this project and return its absolute path. */
export function artefact(testInfo: TestInfo, file: string, data?: string | Buffer): string {
  const path = join(REPORT_DIR, testInfo.project.name, file);
  mkdirSync(dirname(path), { recursive: true });
  if (data !== undefined) writeFileSync(path, data);
  return path;
}

export interface PublicPage {
  /** File-name-safe page id. */
  name: string;
  path: string;
  /** Visible once the page has rendered its own content. */
  ready: (page: Page) => Locator;
}

/** Every page a signed-out visitor can reach. */
export const PUBLIC_PAGES: PublicPage[] = [
  {
    name: 'login',
    path: '/login',
    ready: (page) => page.getByRole('heading', { level: 1, name: /Book a court/ }),
  },
  {
    name: 'privacy',
    path: '/privacy',
    ready: (page) => page.getByRole('heading', { level: 1, name: 'Privacy notice' }),
  },
  {
    name: 'not-found',
    path: '/no-such-page-live-check',
    ready: (page) => page.getByRole('heading', { level: 1, name: "We can't find that page" }),
  },
];

/** Signed-in-only routes: a signed-out visitor must land on /login?next=<path>. */
export const PROTECTED_ROUTES = [
  '/book',
  '/book?sport=badminton',
  '/my-bookings',
  '/profile',
  '/terms',
  '/onboarding/photos',
  '/pending',
  '/admin',
  '/admin/verifications',
  '/admin/settings',
  '/admin/audit',
];

/** Console noise that is expected for a signed-out visitor (kept in the JSON, not failed on). */
const EXPECTED_CONSOLE = [
  // Builds before 23 Dec 2026 asked GET /api/v1/me on every visit and got 401 when signed out
  // (Chromium and WebKit log every 4xx fetch). Newer builds skip it without a session hint.
  /status of 401/i,
];

export interface PageLog {
  errors: string[];
  expected: string[];
  warnings: string[];
  failedRequests: string[];
  badResponses: string[];
  cspViolations: string[];
}

/** Collects console errors, page errors, failed requests and CSP violations for one page. */
export async function watchPage(page: Page): Promise<PageLog> {
  const log: PageLog = {
    errors: [],
    expected: [],
    warnings: [],
    failedRequests: [],
    badResponses: [],
    cspViolations: [],
  };
  await page.addInitScript(() => {
    const store: string[] = [];
    (window as unknown as { __cspViolations: string[] }).__cspViolations = store;
    document.addEventListener('securitypolicyviolation', (event) => {
      store.push(`${event.effectiveDirective} blocked ${event.blockedURI || '(inline)'}`);
    });
  });
  page.on('console', (message) => {
    const text = `${message.type()}: ${message.text()}`.slice(0, 400);
    if (message.type() === 'error') {
      (EXPECTED_CONSOLE.some((re) => re.test(message.text())) ? log.expected : log.errors).push(
        text,
      );
    } else if (message.type() === 'warning') log.warnings.push(text);
  });
  page.on('pageerror', (error) => log.errors.push(`pageerror: ${error.message}`.slice(0, 400)));
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText ?? '';
    // Navigations cancel in-flight requests; that is not a failure of the site.
    if (/aborted|cancelled|NS_BINDING_ABORTED/i.test(failure)) return;
    log.failedRequests.push(`${request.method()} ${request.url()} ${failure}`);
  });
  page.on('response', (response) => {
    const url = response.url();
    if (!url.startsWith(LIVE_URL)) return;
    if (response.status() >= 400 && !(response.status() === 401 && url.includes('/api/v1/me'))) {
      log.badResponses.push(`${response.status()} ${url}`);
    }
  });
  return log;
}

/** Empties a page log, so the next page visited in the same test starts a fresh one. */
export function clearLog(log: PageLog): void {
  for (const entries of Object.values(log) as string[][]) entries.length = 0;
}

/** CSP violations the page recorded (init script above). */
export async function cspViolations(page: Page): Promise<string[]> {
  return page.evaluate(
    () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
  );
}

/** Waits until finite animations are done and fonts are in, so geometry and contrast are stable. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
      undefined,
      { timeout: 5_000 },
    )
    .catch(() => undefined);
}

/** Opens a public page and waits for its own content (not just the HTML shell). */
export async function openPage(page: Page, target: PublicPage): Promise<void> {
  await page.goto(target.path, { waitUntil: 'load' });
  await expect(target.ready(page)).toBeVisible({ timeout: 30_000 });
  if (target.name === 'login') await waitForGoogleButton(page);
  await settle(page);
}

export type GoogleButtonState = 'iframe' | 'fallback-text' | 'error-banner' | 'missing';

/** The sign-in page's Google button: Google's iframe, or the app's loading/error text. */
export async function waitForGoogleButton(page: Page): Promise<GoogleButtonState> {
  const iframe = page.locator('iframe[src*="accounts.google.com/gsi/button"]');
  try {
    await iframe.first().waitFor({ state: 'visible', timeout: 15_000 });
    // Google sizes the iframe after its script runs; give it a moment to settle.
    await page.waitForTimeout(500);
    return 'iframe';
  } catch {
    if (await page.getByText(/Loading Google sign-in/).count()) return 'fallback-text';
    if (await page.getByText(/couldn't load|isn't available|try again/i).count())
      return 'error-banner';
    return 'missing';
  }
}

export interface LayoutIssue {
  kind:
    | 'horizontal-overflow'
    | 'offscreen'
    | 'clipped-text'
    | 'truncated-text'
    | 'overlap'
    | 'covered-by-overlay'
    | 'target-too-small'
    | 'target-below-44';
  detail: string;
}

export type LayoutIssueKind = LayoutIssue['kind'];

export interface LayoutReport {
  viewport: { width: number; height: number };
  scrollWidth: number;
  innerWidth: number;
  fonts: { family: string; status: string; weight: string }[];
  bodyFont: string;
  h1Font: string;
  issues: LayoutIssue[];
}

/**
 * Geometry audit in the page: horizontal overflow, elements off-screen, text cut off by a clipping
 * ancestor, overlapping controls or text blocks, and tap-target size (WCAG 2.2 2.5.8: 24 x 24 CSS px
 * or enough spacing; 44 x 44 is the recommended size and reported separately). A pseudo-element
 * that enlarges a link's hit area (`after:-inset-1`) counts toward its target size.
 */
export async function auditLayout(page: Page): Promise<LayoutReport> {
  return page.evaluate(() => {
    const issues: { kind: string; detail: string }[] = [];
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const scroller = document.scrollingElement ?? document.documentElement;

    const describe = (el: Element): string => {
      let s = el.tagName.toLowerCase();
      if (el.id) s += `#${el.id}`;
      const label = (el.getAttribute('aria-label') ?? el.textContent ?? '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 48);
      return label ? `${s} "${label}"` : s;
    };
    const isVisible = (el: Element): boolean => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0)
        return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    // Screen-reader-only text (1 x 1 px, clipped) and decorative, aria-hidden parts are not audited.
    const isSrOnly = (el: Element): boolean => {
      for (let p: Element | null = el; p; p = p.parentElement) {
        const r = p.getBoundingClientRect();
        const cs = getComputedStyle(p);
        if (
          (r.width <= 2 && r.height <= 2) ||
          cs.clipPath === 'inset(50%)' ||
          cs.clip === 'rect(0px, 0px, 0px, 0px)'
        )
          return true;
      }
      return false;
    };
    const decorative = (el: Element) => el.closest('[aria-hidden="true"]') !== null;

    // 1. The page itself scrolls sideways.
    if (scroller.scrollWidth > window.innerWidth + 1) {
      issues.push({
        kind: 'horizontal-overflow',
        detail: `document scrollWidth ${scroller.scrollWidth} > innerWidth ${window.innerWidth}`,
      });
    }

    // Ancestors that cut off what sticks out of them (hidden/clip), and those that scroll.
    const clippingAncestors = (el: Element) => {
      const out: { el: Element; x: boolean; y: boolean; scrolls: boolean }[] = [];
      for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const cs = getComputedStyle(p);
        const x = cs.overflowX !== 'visible';
        const y = cs.overflowY !== 'visible';
        if (x || y) {
          out.push({
            el: p,
            x,
            y,
            scrolls: /auto|scroll/.test(cs.overflowX) || /auto|scroll/.test(cs.overflowY),
          });
        }
      }
      return out;
    };

    // 2. Text: every visible text node, by its rendered line boxes.
    const textOwners = new Map<Element, DOMRect[]>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      const owner = node.parentElement;
      if (!owner || !isVisible(owner) || decorative(owner) || isSrOnly(owner)) continue;
      if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(owner.tagName)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      if (!rects.length) continue;
      textOwners.set(owner, [...(textOwners.get(owner) ?? []), ...rects]);

      const cs = getComputedStyle(owner);
      const ellipsis = cs.textOverflow === 'ellipsis' || cs.webkitLineClamp !== 'none';
      for (const r of rects) {
        if (r.right > vw + 1 || r.left < -1) {
          // Off-screen only matters if no scroll container lets the reader reach it.
          const reachable = clippingAncestors(owner).some((a) => a.scrolls && a.x);
          if (!reachable) {
            issues.push({
              kind: 'offscreen',
              detail: `text of ${describe(owner)} spans x ${Math.round(r.left)}..${Math.round(r.right)} (viewport ${vw})`,
            });
            break;
          }
        }
        let cut = false;
        for (const a of clippingAncestors(owner)) {
          if (a.scrolls) continue;
          const box = a.el.getBoundingClientRect();
          const overX = a.x ? Math.max(box.left - r.left, r.right - box.right) : 0;
          const overY = a.y ? Math.max(box.top - r.top, r.bottom - box.bottom) : 0;
          const over = Math.max(overX, overY);
          if (over > 2) {
            issues.push({
              kind: ellipsis ? 'truncated-text' : 'clipped-text',
              detail: `${describe(owner)} cut by ${describe(a.el)} by ${Math.round(over)}px`,
            });
            cut = true;
            break;
          }
        }
        if (cut) break;
      }
    }

    // 3. Controls.
    const controls = [
      ...document.querySelectorAll(
        'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"]), iframe',
      ),
    ].filter((el) => isVisible(el) && !decorative(el) && !isSrOnly(el));

    const expanded = (el: Element): DOMRect => {
      const r = el.getBoundingClientRect();
      let { left, top, right, bottom } = r;
      for (const pseudo of ['::before', '::after']) {
        const ps = getComputedStyle(el, pseudo);
        if (ps.content === 'none' || ps.content === 'normal' || ps.position !== 'absolute')
          continue;
        const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : 0);
        left = Math.min(left, r.left + px(ps.left));
        right = Math.max(right, r.right - px(ps.right));
        top = Math.min(top, r.top + px(ps.top));
        bottom = Math.max(bottom, r.bottom - px(ps.bottom));
      }
      return new DOMRect(left, top, right - left, bottom - top);
    };
    const boxes = controls.map((el) => ({ el, box: expanded(el) }));
    const intersects = (a: DOMRect, b: DOMRect) =>
      Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

    for (const { el, box } of boxes) {
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 || r.left < -1) {
        const reachable = clippingAncestors(el).some((a) => a.scrolls && a.x);
        if (!reachable) {
          issues.push({
            kind: 'offscreen',
            detail: `${describe(el)} at x ${Math.round(r.left)}..${Math.round(r.right)} (viewport ${vw})`,
          });
        }
      }
      if (box.width < 24 || box.height < 24) {
        // WCAG 2.5.8 spacing exception: a 24 px square centred on the target hits no other target.
        const cx = box.left + box.width / 2;
        const cy = box.top + box.height / 2;
        const square = new DOMRect(cx - 12, cy - 12, 24, 24);
        const crowded = boxes.some(
          (o) =>
            o.el !== el &&
            !o.el.contains(el) &&
            !el.contains(o.el) &&
            intersects(square, o.box) > 0,
        );
        // Inline links inside a sentence are exempt (2.5.8 "inline" exception).
        const parentText = [...(el.parentElement?.childNodes ?? [])].some(
          (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 0,
        );
        const inline = getComputedStyle(el).display === 'inline' && parentText;
        if (crowded && !inline) {
          issues.push({
            kind: 'target-too-small',
            detail: `${describe(el)} ${Math.round(box.width)}x${Math.round(box.height)} with a neighbour inside 24px`,
          });
        } else {
          issues.push({
            kind: 'target-below-44',
            detail: `${describe(el)} ${Math.round(box.width)}x${Math.round(box.height)} (spacing/inline exception applies)`,
          });
        }
      } else if (box.width < 44 || box.height < 44) {
        issues.push({
          kind: 'target-below-44',
          detail: `${describe(el)} ${Math.round(box.width)}x${Math.round(box.height)}`,
        });
      }
    }
    // Google's sign-in button: where FedCM is missing (Firefox) Google lays a transparent
    // div#gsi_*-overlay over its own iframe on purpose; that pair is not a layout defect.
    const isGoogleButton = (el: Element) =>
      el.matches('iframe[src*="accounts.google.com"]') || /^gsi_/.test(el.id);
    // A toast or other position:fixed layer floats over the page on purpose (the service worker's
    // "new version" toast can arrive mid-test after a deploy); note it, but it is not a defect.
    const inFixedLayer = (el: Element) => {
      for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
        if (getComputedStyle(n).position === 'fixed') return true;
      }
      return false;
    };
    const overlapKind = (a: Element, b: Element): LayoutIssueKind =>
      inFixedLayer(a) !== inFixedLayer(b) ? 'covered-by-overlay' : 'overlap';
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        if (isGoogleButton(a.el) && isGoogleButton(b.el)) continue;
        const area = intersects(a.el.getBoundingClientRect(), b.el.getBoundingClientRect());
        if (area > 1) {
          issues.push({
            kind: overlapKind(a.el, b.el),
            detail: `${describe(a.el)} overlaps ${describe(b.el)} (${Math.round(area)}px²)`,
          });
        }
      }
    }

    // 4. Text blocks drawn over each other (not nested, not the same line box family).
    const owners = [...textOwners.entries()];
    for (let i = 0; i < owners.length; i++) {
      for (let j = i + 1; j < owners.length; j++) {
        const [ea, ra] = owners[i];
        const [eb, rb] = owners[j];
        if (ea.contains(eb) || eb.contains(ea)) continue;
        let worst = 0;
        let smaller = Infinity;
        for (const x of ra) {
          for (const y of rb) {
            const area = intersects(x, y);
            if (area > worst) {
              worst = area;
              smaller = Math.min(x.width * x.height, y.width * y.height);
            }
          }
        }
        // Line boxes of adjacent lines may touch by a pixel or two; require a real overlap.
        if (worst > 16 && worst > 0.15 * smaller) {
          issues.push({
            kind: overlapKind(ea, eb),
            detail: `text of ${describe(ea)} overlaps text of ${describe(eb)} (${Math.round(worst)}px²)`,
          });
        }
      }
    }

    const h1 = document.querySelector('h1');
    return {
      viewport: { width: vw, height: vh },
      scrollWidth: scroller.scrollWidth,
      innerWidth: window.innerWidth,
      fonts: [...document.fonts].map((f) => ({
        family: f.family,
        status: f.status,
        weight: f.weight,
      })),
      bodyFont: getComputedStyle(document.body).fontFamily,
      h1Font: h1 ? getComputedStyle(h1).fontFamily : '',
      issues: issues as LayoutReport['issues'],
    };
  });
}

/** Issues that fail the layout test (the 44 px recommendation and ellipsis are advisory). */
export function blockingIssues(report: LayoutReport): LayoutIssue[] {
  const advisory: LayoutIssueKind[] = ['target-below-44', 'truncated-text', 'covered-by-overlay'];
  return report.issues.filter((i) => !advisory.includes(i.kind));
}

/**
 * Service workers are blocked in every live spec except pwa.spec.ts (and install.spec.ts's own
 * Chrome profile): each fresh Firefox or WebKit context would otherwise install the worker and
 * precache the app shell, about 10 to 20 more requests to production per test that Playwright
 * cannot even see (live run, 25 Dec 2026). Playwright's `serviceWorkers: 'block'` makes
 * `register()` resolve to nothing; the app handles that since 738f3ddf (a console warning, and it
 * works without the worker), as it handles a browser that refuses service workers (Firefox private
 * windows), which rejects instead. The live `test` still makes `register()` reject wherever
 * workers are blocked, so every engine takes the same, real-browser path.
 */
export const REFUSE_SERVICE_WORKERS = `
if (self.ServiceWorkerContainer) {
  ServiceWorkerContainer.prototype.register = () =>
    Promise.reject(new DOMException('Service workers are blocked in the live suite', 'SecurityError'));
}`;

export const test = base.extend({
  context: async ({ context, serviceWorkers }, provide) => {
    if (serviceWorkers === 'block') await context.addInitScript(REFUSE_SERVICE_WORKERS);
    // So a check can tell an install card that stepped aside from one not loaded yet.
    await context.addInitScript(RECORD_CARD_MOUNT);
    await provide(context);
  },
});
export { expect };
