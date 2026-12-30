import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GoogleSignInButton, {
  GOOGLE_LOAD_TIMEOUT_MS,
  GOOGLE_RESIZE_SETTLE_MS,
} from './GoogleSignInButton';

type Draw = 'iframe' | 'button' | 'nothing';
const google = vi.hoisted(() => {
  const state: {
    draw: Draw;
    props: Record<string, unknown>;
    provider: { onScriptLoadError?: () => void; onScriptLoadSuccess?: () => void };
    mounts: number;
    providerMounts: number;
    widths: unknown[];
  } = { draw: 'iframe', props: {}, provider: {}, mounts: 0, providerMounts: 0, widths: [] };
  return state;
});
vi.mock('@react-oauth/google', () => ({
  GoogleOAuthProvider: ({
    children,
    clientId,
    nonce,
    onScriptLoadError,
    onScriptLoadSuccess,
  }: {
    children: React.ReactNode;
    clientId: string;
    nonce?: string;
    onScriptLoadError?: () => void;
    onScriptLoadSuccess?: () => void;
  }) => {
    google.provider = { onScriptLoadError, onScriptLoadSuccess };
    useEffect(() => {
      // Mounting the provider is what requests Google's script.
      google.providerMounts += 1;
    }, []);
    return (
      <div data-client-id={clientId} data-nonce={nonce ?? 'none'}>
        {children}
      </div>
    );
  },
  GoogleLogin: (props: {
    onSuccess: (r: { credential?: string }) => void;
    onError: () => void;
    width?: number;
  }) => {
    google.props = props;
    useEffect(() => {
      // Each mount is one `renderButton`: a fresh button (and iframe) from Google.
      google.mounts += 1;
      google.widths.push(props.width);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    if (google.draw === 'nothing') return <div data-gis-container="" />;
    return google.draw === 'iframe' ? (
      <div data-gis-container="">
        <iframe title="Sign in with Google" />
      </div>
    ) : (
      <div data-gis-container="">
        <div
          role="button"
          tabIndex={0}
          onClick={() => props.onSuccess({ credential: 'tok' })}
          onKeyDown={() => props.onSuccess({ credential: 'tok' })}
        >
          Continue with Google
        </div>
      </div>
    );
  },
}));

function setup(overrides: Partial<React.ComponentProps<typeof GoogleSignInButton>> = {}) {
  const props = {
    clientId: 'cid.apps.googleusercontent.com',
    onCredential: vi.fn(),
    onError: vi.fn(),
    onLoadTimeout: vi.fn(),
    onRecovered: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<GoogleSignInButton {...props} />) };
}

/** Google draws its button late (after the script finally arrived). */
async function drawLate(container: HTMLElement) {
  // async: the MutationObserver that notices it reports in a microtask.
  await act(async () => {
    container.querySelector('[data-gis-container]')!.append(document.createElement('iframe'));
    await Promise.resolve();
  });
}

/** Pretend layout: every element is `width` px wide, and ResizeObserver can be fired by hand. */
let width = 0;
let observers: Array<() => void> = [];
class FakeResizeObserver {
  private callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
  }
  observe() {
    observers.push(this.callback);
  }
  unobserve() {}
  disconnect() {
    observers = observers.filter((callback) => callback !== this.callback);
  }
}
function resizeTo(next: number) {
  width = next;
  act(() => {
    observers.forEach((callback) => callback());
  });
}

beforeEach(() => {
  google.draw = 'iframe';
  google.props = {};
  google.provider = {};
  google.mounts = 0;
  google.providerMounts = 0;
  google.widths = [];
  width = 0;
  observers = [];
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('GoogleSignInButton', () => {
  it("asks Google for the University domain, the 'continue with' text and a large white outline button", () => {
    const { container } = setup();
    expect(container.querySelector('[data-client-id]')).toHaveAttribute(
      'data-client-id',
      'cid.apps.googleusercontent.com',
    );
    expect(google.props).toMatchObject({
      hosted_domain: 'ahduni.edu.in',
      text: 'continue_with',
      size: 'large',
      shape: 'rectangular',
      // White "outline" button: reads on the dark sign-in page and on the light desktop column.
      theme: 'outline',
      logo_alignment: 'center',
    });
  });

  it("leaves the width to Google's default without layout (jsdom measures 0px)", () => {
    setup();
    expect(google.props.width).toBeUndefined();
  });

  it('passes the credential on, and a success without one is an error', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    google.draw = 'button';
    const { props } = setup();
    await user.click(screen.getByRole('button', { name: 'Continue with Google' }));
    expect(props.onCredential).toHaveBeenCalledWith('tok');
    act(() => (google.props.onSuccess as (r: object) => void)({}));
    expect(props.onError).toHaveBeenCalledTimes(1);
  });

  it("gives Google's script the page's CSP nonce, which it puts on its inline <style> (#31)", () => {
    const meta = document.createElement('meta');
    meta.name = 'csp-nonce';
    meta.content = 'feedfacefeedfacefeedfacefeedface';
    document.head.append(meta);
    try {
      const { container } = setup();
      expect(container.querySelector('[data-nonce]')).toHaveAttribute(
        'data-nonce',
        'feedfacefeedfacefeedfacefeedface',
      );
    } finally {
      meta.remove();
    }
  });

  it('passes no nonce when the page has none (dev server, tests)', () => {
    const { container } = setup();
    expect(container.querySelector('[data-nonce]')).toHaveAttribute('data-nonce', 'none');
  });

  it('is dimmed and marked busy while a sign-in is in flight', () => {
    const { container } = setup({ disabled: true });
    const box = container.querySelector('[aria-busy="true"]');
    expect(box).toHaveClass('pointer-events-none');
  });
});

/*
 * Raters (22 Dec 2026): the button sat centred, 8 to 164px in from the text column's edges, kept
 * its first width after a resize or rotation (sticking out of the column, or 155px short), and
 * while Google loaded its fallback button and its iframe showed stacked, then jumped up 42px.
 */
describe('GoogleSignInButton layout', () => {
  it("starts at the text column's left edge, in a row at least 52px tall", () => {
    const { container } = setup();
    const row = container.querySelector('[data-gis-row]')!;
    // At least 52px: the row grows if Google draws its taller personalized button.
    expect(row).toHaveClass('min-h-[52px]', 'justify-start');
    expect(row).not.toHaveClass('justify-center');
  });

  it('fits Google\'s personalized "Continue as <name>" button: the box takes its height', async () => {
    // A browser signed in to a Google account gets a taller button than the 40px one, and the
    // fixed 44px box cut its bottom edge off (F-11, 30 Dec 2026).
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ height: 44 } as DOMRect);
    try {
      const { container } = setup();
      const clip = container.querySelector<HTMLElement>('[data-gis-clip]')!;
      // 44 + Google's 2px margin above and below.
      await waitFor(() => expect(clip.style.height).toBe('48px'));
    } finally {
      rect.mockRestore();
    }
  });

  it('grows again when Google swaps in its taller personalized button', async () => {
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ height: 44 } as DOMRect);
    try {
      const { container } = setup();
      const clip = container.querySelector<HTMLElement>('[data-gis-clip]')!;
      await waitFor(() => expect(clip.style.height).toBe('48px'));
      // Signed in to Google: a taller button replaces the first one after it has been drawn.
      rect.mockReturnValue({ height: 50 } as DOMRect);
      await act(async () => {
        clip.querySelector('iframe')!.remove();
        clip.querySelector('[data-gis-container]')!.appendChild(document.createElement('iframe'));
        // Lets the MutationObserver run, so the new height is measured inside this act().
        await Promise.resolve();
      });
      await waitFor(() => expect(clip.style.height).toBe('54px'));
    } finally {
      rect.mockRestore();
    }
  });

  it("keeps Google's own 44px box until a height is known", () => {
    const { container } = setup();
    // jsdom reports 0 for every box: nothing to measure, so the class's 44px stands.
    expect(container.querySelector<HTMLElement>('[data-gis-clip]')!.style.height).toBe('');
  });

  it("shows only one button while Google's loads: the box clips anything stacked below it", () => {
    const { container } = setup();
    const clip = container.querySelector('[data-gis-clip]')!;
    // 44px: Google's 40px button plus its iframe's 2px margins; overflow below is clipped,
    // sideways it is not (the iframe reaches 10px past each side).
    expect(clip).toHaveClass('h-11', 'overflow-y-clip');
    expect(clip).not.toHaveClass('overflow-hidden');
  });

  it('asks for the column width, at most 400px, before Google draws anything', () => {
    width = 343.6;
    setup();
    expect(google.mounts).toBe(1);
    expect(google.widths).toEqual([343]);
    width = 900;
    const second = setup();
    expect(google.widths.at(-1)).toBe(400);
    second.unmount();
  });

  it('draws a new button at the new width once a resize or rotation settles', () => {
    width = 350;
    setup();
    resizeTo(699);
    // Not on every frame of the resize…
    expect(google.mounts).toBe(1);
    act(() => {
      vi.advanceTimersByTime(GOOGLE_RESIZE_SETTLE_MS);
    });
    // …but once it settles: a fresh button, as wide as the column allows.
    expect(google.mounts).toBe(2);
    expect(google.widths).toEqual([350, 400]);
    resizeTo(320);
    act(() => {
      vi.advanceTimersByTime(GOOGLE_RESIZE_SETTLE_MS);
    });
    expect(google.widths).toEqual([350, 400, 320]);
  });

  it('a resize storm (rotate back and forth, drag the window) redraws once, at the final width', () => {
    width = 390;
    setup();
    for (let i = 0; i < 60; i++) {
      resizeTo(i % 2 ? 844 : 390);
      act(() => {
        vi.advanceTimersByTime(10);
      });
    }
    resizeTo(372);
    act(() => {
      vi.advanceTimersByTime(GOOGLE_RESIZE_SETTLE_MS);
    });
    expect(google.mounts).toBe(2);
    expect(google.widths).toEqual([390, 372]);
  });

  it('does not redraw for a change that leaves the button the same width', () => {
    width = 900;
    setup();
    resizeTo(1200); // still capped at 400
    resizeTo(390.4);
    resizeTo(390.9); // same whole pixel
    act(() => {
      vi.advanceTimersByTime(GOOGLE_RESIZE_SETTLE_MS);
    });
    expect(google.widths).toEqual([400, 390]);
    resizeTo(390.2);
    act(() => {
      vi.advanceTimersByTime(GOOGLE_RESIZE_SETTLE_MS);
    });
    expect(google.mounts).toBe(2);
  });

  it('leaving the page mid-resize changes nothing afterwards', () => {
    width = 390;
    const { unmount } = setup();
    resizeTo(844);
    unmount();
    expect(observers).toHaveLength(0);
    expect(() =>
      act(() => {
        vi.advanceTimersByTime(GOOGLE_RESIZE_SETTLE_MS * 4);
      }),
    ).not.toThrow();
    expect(google.mounts).toBe(1);
  });

  it('works in a browser without ResizeObserver (keeps its first width)', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    width = 360;
    setup();
    expect(google.widths).toEqual([360]);
  });

  it('shows a visible focus ring around the button for keyboard focus (Firefox and Safari)', () => {
    const { container } = setup();
    const clip = container.querySelector('[data-gis-clip]')!;
    // Google's in-page div[role=button] draws no ring of its own in Firefox and WebKit.
    expect(clip.className).toContain('has-[:focus-visible]:outline-3');
    expect(clip.className).toContain('has-[:focus-visible]:outline-white');
    expect(clip.className).toContain('lg:has-[:focus-visible]:outline-blue');
  });
});

/*
 * Raters: "Google sign-in couldn't load… content blockers" stayed on screen after the button had
 * appeared (slow networks), and once it was up there was no way to try again. Before Google drew
 * anything the row was blank for 1 to 5 s.
 */
describe('GoogleSignInButton loading', () => {
  it("says it is loading until Google draws, then shows only Google's button", async () => {
    google.draw = 'nothing';
    const { container } = setup();
    expect(screen.getByText('Loading Google sign-in…')).toBeInTheDocument();
    await drawLate(container);
    expect(screen.queryByText('Loading Google sign-in…')).not.toBeInTheDocument();
  });

  it.each(['iframe', 'button'] as const)(
    'does not report a load failure when Google drew its %s in time',
    (draw) => {
      google.draw = draw;
      const { props } = setup();
      act(() => {
        vi.advanceTimersByTime(GOOGLE_LOAD_TIMEOUT_MS + 1000);
      });
      expect(props.onLoadTimeout).not.toHaveBeenCalled();
      expect(screen.queryByText('Loading Google sign-in…')).not.toBeInTheDocument();
    },
  );

  it('reports a load failure after 8 s when nothing was drawn, exactly once, and offers Try again', () => {
    google.draw = 'nothing';
    const { props } = setup();
    act(() => {
      vi.advanceTimersByTime(GOOGLE_LOAD_TIMEOUT_MS - 1);
    });
    expect(props.onLoadTimeout).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(props.onLoadTimeout).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByText('Loading Google sign-in…')).not.toBeInTheDocument();
  });

  it('reports a blocked or failed script at once, without waiting 8 s', () => {
    google.draw = 'nothing';
    const { props } = setup();
    act(() => google.provider.onScriptLoadError?.());
    expect(props.onLoadTimeout).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(GOOGLE_LOAD_TIMEOUT_MS * 2);
    });
    expect(props.onLoadTimeout).toHaveBeenCalledTimes(1);
  });

  it('clears the failure when the button appears after all (a slow network)', async () => {
    google.draw = 'nothing';
    const { props, container } = setup();
    act(() => {
      vi.advanceTimersByTime(GOOGLE_LOAD_TIMEOUT_MS + 100);
    });
    expect(props.onLoadTimeout).toHaveBeenCalledTimes(1);
    await drawLate(container);
    expect(props.onRecovered).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    // Google drawing more (its fallback, then the iframe) changes nothing further.
    await drawLate(container);
    expect(props.onRecovered).toHaveBeenCalledTimes(1);
  });

  it('does not call onRecovered when nothing had gone wrong', async () => {
    google.draw = 'nothing';
    const { props, container } = setup();
    await drawLate(container);
    expect(props.onRecovered).not.toHaveBeenCalled();
  });

  it('Try again asks for the script again, clears the notice and waits another 8 s', () => {
    google.draw = 'nothing';
    const { props } = setup();
    act(() => {
      vi.advanceTimersByTime(GOOGLE_LOAD_TIMEOUT_MS + 100);
    });
    expect(google.providerMounts).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(props.onRecovered).toHaveBeenCalledTimes(1);
    // A fresh provider is a fresh <script> request.
    expect(google.providerMounts).toBe(2);
    expect(screen.getByText('Loading Google sign-in…')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(GOOGLE_LOAD_TIMEOUT_MS - 1);
    });
    expect(props.onLoadTimeout).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(2);
    });
    expect(props.onLoadTimeout).toHaveBeenCalledTimes(2);
  });

  it('a script that errors and then loads anyway (loads twice) ends with the button and no notice', async () => {
    google.draw = 'nothing';
    const { props, container } = setup();
    act(() => google.provider.onScriptLoadError?.());
    act(() => google.provider.onScriptLoadSuccess?.());
    await drawLate(container);
    expect(props.onLoadTimeout).toHaveBeenCalledTimes(1);
    expect(props.onRecovered).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('leaving /login before 8 s reports nothing', () => {
    google.draw = 'nothing';
    const { props, unmount } = setup();
    unmount();
    act(() => {
      vi.advanceTimersByTime(GOOGLE_LOAD_TIMEOUT_MS * 2);
    });
    expect(props.onLoadTimeout).not.toHaveBeenCalled();
  });
});

/*
 * Review of #354 (student-8): Try again went away under the keyboard focus that pressed it, so
 * focus fell to <body> (the next Tab started at the top of the page) and nothing was announced:
 * the page's notice emptied and "Loading Google sign-in…" was not a live region.
 */
describe('GoogleSignInButton: Try again keeps focus and says what happens', () => {
  function failToLoad() {
    google.draw = 'nothing';
    const view = setup();
    act(() => {
      vi.advanceTimersByTime(GOOGLE_LOAD_TIMEOUT_MS + 100);
    });
    return view;
  }
  const row = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-gis-row]')!;
  /** The loading line: a polite live region (the page's own notice is its role="status"). */
  const loadingLine = (container: HTMLElement) =>
    row(container).querySelector<HTMLElement>('[aria-live="polite"]')!;

  it('pressing Try again moves focus to the sign-in row, never <body>', () => {
    const { container } = failToLoad();
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    fireEvent.click(tryAgain);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(row(container));
    // Not a stop of its own: Tab moves on to Google's button once it is there.
    expect(row(container)).toHaveAttribute('tabindex', '-1');
  });

  it('"Loading Google sign-in…" is read out: a live region already on the page fills in', () => {
    const { container } = failToLoad();
    const line = loadingLine(container);
    expect(line).toHaveTextContent('');
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    fireEvent.click(tryAgain);
    expect(loadingLine(container)).toBe(line);
    expect(line).toHaveTextContent('Loading Google sign-in…');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('Google’s button turning up while Try again has focus keeps focus in the row', async () => {
    const { container } = failToLoad();
    screen.getByRole('button', { name: 'Try again' }).focus();
    await drawLate(container);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(row(container));
  });

  it('Try again clicked while focus is elsewhere (Safari does not focus buttons) leaves focus alone', () => {
    failToLoad();
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    elsewhere.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it('failing again brings Try again back, and the loading line empties', () => {
    const { container } = failToLoad();
    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    tryAgain.focus();
    fireEvent.click(tryAgain);
    act(() => {
      vi.advanceTimersByTime(GOOGLE_LOAD_TIMEOUT_MS + 100);
    });
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(loadingLine(container)).toHaveTextContent('');
  });

  it('the loading line never covers Google’s button (it lets clicks through)', () => {
    google.draw = 'nothing';
    const { container } = setup();
    expect(loadingLine(container)).toHaveClass('pointer-events-none');
  });
});
