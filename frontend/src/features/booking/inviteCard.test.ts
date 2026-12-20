import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  firstName,
  inviteCardAlt,
  inviteCardModel,
  inviteAddress,
  inviteFileName,
  inviteLink,
  inviteMessage,
  inviteUnit,
  renderInviteCard,
  shortDay,
  type InviteBooking,
  type InviteCardModel,
} from './inviteCard';

const booking: InviteBooking = {
  venue_id: 3,
  sport_name: 'Badminton',
  venue_name: 'Court 2',
  start_time: '2026-12-11T17:00:00+05:30',
  end_time: '2026-12-11T18:00:00+05:30',
};

const model: InviteCardModel = {
  sport: 'Badminton',
  court: 'Court 2',
  day: 'Friday 11 December',
  time: '5:00 – 6:00 PM',
  host: 'Ananya',
  link: `${window.location.origin}/invite?venue=3&start=2026-12-11T17%3A00%3A00%2B05%3A30`,
};

describe('firstName', () => {
  it.each([
    ['Ananya Iyer', 'Ananya'],
    ['  Meher   Shah  ', 'Meher'],
    ['Cher', 'Cher'],
    ['Ravi\tKumar', 'Ravi'],
    ['', null],
    ['   ', null],
    [null, null],
    [undefined, null],
  ])('%j → %j', (input, expected) => {
    expect(firstName(input)).toBe(expected);
  });
});

describe('inviteCardModel', () => {
  it('writes the day out (IST), the time range and the host first name', () => {
    expect(inviteCardModel(booking, 'Ananya Iyer')).toEqual(model);
  });

  it('has no host when the name is unknown', () => {
    expect(inviteCardModel(booking).host).toBeNull();
    expect(inviteCardModel(booking, null).host).toBeNull();
    expect(inviteCardModel(booking, '  ').host).toBeNull();
  });

  it('uses the IST day and time even when the start comes in UTC', () => {
    // 19:00 UTC on 10 Dec is 12:30 AM on Friday 11 Dec in Ahmedabad.
    const utc = inviteCardModel({
      ...booking,
      start_time: '2026-12-10T19:00:00Z',
      end_time: '2026-12-10T20:00:00Z',
    });
    expect(utc.day).toBe('Friday 11 December');
    expect(utc.time).toBe('12:30 – 1:30 AM');
  });

  it('never says "today" or "tomorrow": friends may read it on another day', () => {
    const ahead = inviteCardModel({
      ...booking,
      start_time: '2026-12-14T08:00:00+05:30',
      end_time: '2026-12-14T09:00:00+05:30',
    });
    expect(ahead.day).toBe('Monday 14 December');
    expect(JSON.stringify(ahead)).not.toMatch(/today|tomorrow/i);
  });

  it('writes a range across noon with both halves of the day', () => {
    expect(
      inviteCardModel({
        ...booking,
        start_time: '2026-12-11T11:00:00+05:30',
        end_time: '2026-12-11T12:00:00+05:30',
      }).time,
    ).toBe('11:00 AM – 12:00 PM');
  });
});

describe('inviteLink', () => {
  it("points at this app's /invite page with the court and the start, encoded", () => {
    expect(inviteLink(booking, 'https://sportsbooking-ahduni.web.app')).toBe(
      'https://sportsbooking-ahduni.web.app/invite?venue=3&start=2026-12-11T17%3A00%3A00%2B05%3A30',
    );
  });

  it('uses the origin the student is on by default', () => {
    expect(inviteLink(booking)).toBe(model.link);
    expect(new URL(model.link!).origin).toBe(window.location.origin);
  });

  it('round-trips the start exactly (a raw "+" would arrive as a space)', () => {
    const url = new URL(inviteLink(booking, 'https://a.example')!);
    expect(url.pathname).toBe('/invite');
    expect(url.searchParams.get('start')).toBe(booking.start_time);
    expect(url.searchParams.get('venue')).toBe('3');
    expect([...url.searchParams.keys()]).toEqual(['venue', 'start']);
  });

  it('carries nothing about who booked', () => {
    const link = inviteLink(booking, 'https://a.example')!;
    expect(link).not.toMatch(/ananya|iyer|user|host|name|email/i);
  });

  it.each([
    ['no origin', booking, ''],
    ['a venue id of 0', { ...booking, venue_id: 0 }, 'https://a.example'],
    ['a fractional venue id', { ...booking, venue_id: 1.5 }, 'https://a.example'],
  ])('is null with %s', (_name, b, origin) => {
    expect(inviteLink(b, origin)).toBeNull();
  });
});

describe('inviteAddress', () => {
  it('is the host this app is served from, never the made-up sports.ahduni.edu.in', () => {
    expect(inviteAddress()).toBe(window.location.host);
    expect(inviteAddress()).not.toBe('sports.ahduni.edu.in');
  });
});

describe('inviteMessage', () => {
  it('names the sport, court, day and time, then the invite link on its own line', () => {
    expect(inviteMessage(model)).toBe(
      "Let's play Badminton! I've booked Court 2 for Friday 11 December, 5:00 – 6:00 PM. See you there.\n" +
        model.link,
    );
  });

  it('is the sentence alone when there is no link', () => {
    const message = inviteMessage({ ...model, link: null });
    expect(message).toBe(
      "Let's play Badminton! I've booked Court 2 for Friday 11 December, 5:00 – 6:00 PM. See you there.",
    );
    expect(message).not.toMatch(/https?:|\/book|www\.|\?sport=/);
  });

  it('never links to /book directly or names the host', () => {
    const message = inviteMessage(model);
    expect(message).not.toMatch(/\/book|\?sport=|Ananya/);
  });

  it('does not change with the host (the message is in their own voice)', () => {
    expect(inviteMessage({ ...model, host: null })).toBe(inviteMessage(model));
  });
});

describe('inviteCardAlt', () => {
  it('describes the card, with the host first name', () => {
    expect(inviteCardAlt(model)).toBe(
      'Invite card: Badminton, Court 2, Friday 11 December, 5:00 – 6:00 PM. Ananya booked the whole court.',
    );
  });

  it('still reads well without a host', () => {
    expect(inviteCardAlt({ ...model, host: null })).toBe(
      'Invite card: Badminton, Court 2, Friday 11 December, 5:00 – 6:00 PM. Booked the whole court.',
    );
  });
});

describe('inviteFileName', () => {
  it('is a lowercase slug of sport, court and day', () => {
    expect(inviteFileName(model)).toBe('badminton-court-2-friday-11-december.png');
  });

  it('keeps only safe characters for hostile names', () => {
    const name = inviteFileName({
      ...model,
      sport: '<script>alert(1)</script>',
      court: '../../etc/passwd; rm -rf /',
    });
    expect(name).toMatch(/^[a-z0-9-]+\.png$/);
    expect(name).not.toMatch(/\.\.|\/|\\|<|>|;|^-|-\.png$/);
    expect(name).toBe('script-alert-1-script-etc-passwd-rm-rf-friday-11-december.png');
  });

  it('falls back to "invite.png" when nothing safe is left', () => {
    expect(inviteFileName({ ...model, sport: 'बैडमिंटन', court: '—', day: '' })).toBe('invite.png');
  });
});

describe('inviteUnit', () => {
  it.each([
    ['Court 2', 'Badminton', 'Court'],
    ['Table 1', 'Table tennis', 'Table'],
    ['Net 2', 'Cricket nets', 'Net'],
    ['Ground 1', 'Football', 'Ground'],
    ['Football Ground', 'Football', 'Ground'],
    ['Tennis Court 2', 'Lawn tennis / Pickleball', 'Court'],
    ['Nets', 'Cricket', 'Net'],
  ])('%j (%s) → %s, from the court name', (court, sport, unit) => {
    expect(inviteUnit(court, sport)).toBe(unit);
  });

  it.each([
    ['Main', 'Cricket nets', 'Net'],
    ['Main', 'Table tennis', 'Table'],
    ['Main', 'Football', 'Ground'],
    ['Main', 'Squash', 'Court'],
    ['Network 1', 'Volleyball', 'Court'],
  ])('a court called %j falls back to the sport (%s → %s)', (court, sport, unit) => {
    expect(inviteUnit(court, sport)).toBe(unit);
  });
});

describe('shortDay', () => {
  it.each([
    ['Friday 11 December', 'Fri 11 Dec'],
    ['Saturday 19 December', 'Sat 19 Dec'],
    ['Monday 4 May', 'Mon 4 May'],
  ])('%s → %s', (day, short) => {
    expect(shortDay(day)).toBe(short);
  });
});

/* ── Canvas: a recording 2D context (jsdom has none) ── */

interface Drawn {
  text: string;
  x: number;
  y: number;
  font: string;
  fill: string;
}

function fakeContext({ letterSpacing = true } = {}) {
  const texts: Drawn[] = [];
  const images: unknown[][] = [];
  const rects: Array<{ x: number; y: number; w: number; h: number; fill: string }> = [];
  const ctx: Record<string, unknown> = {
    font: '10px sans-serif',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    // Half an em per character: enough to tell short names from long ones.
    measureText(text: string) {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(String(ctx.font))?.[1] ?? 10);
      return { width: text.length * size * 0.5 };
    },
    fillText(text: string, x: number, y: number) {
      texts.push({ text, x, y, font: String(ctx.font), fill: String(ctx.fillStyle) });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      rects.push({ x, y, w, h, fill: String(ctx.fillStyle) });
    },
    drawImage: (...args: unknown[]) => images.push(args),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
  };
  if (letterSpacing) ctx.letterSpacing = '0px';
  return { ctx, texts, images, rects };
}

/** Image stand-in: loads (400 × 350, like AU's photos) or fails, on the next tick. */
type PhotoOutcome = 'load' | 'error' | 'never';
const photo: { outcome: PhotoOutcome; srcs: string[] } = { outcome: 'load', srcs: [] };
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 400;
  naturalHeight = 350;
  set src(value: string) {
    photo.srcs.push(value);
    setTimeout(() => {
      if (photo.outcome === 'load') this.onload?.();
      else if (photo.outcome === 'error') this.onerror?.();
    }, 0);
  }
}

function drawWith(options?: { letterSpacing?: boolean }) {
  const fake = fakeContext(options);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    fake.ctx as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb) {
    cb(new Blob(['png'], { type: 'image/png' }));
  });
  vi.stubGlobal('Image', FakeImage);
  return fake;
}

const sizeOf = (d: Drawn) => Number(/(\d+)px/.exec(d.font)?.[1]);

describe('renderInviteCard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    photo.outcome = 'load';
    photo.srcs = [];
  });

  it('returns null when the canvas cannot draw (jsdom)', async () => {
    await expect(renderInviteCard(model)).resolves.toBeNull();
  });

  it('draws the AU Native card top to bottom and returns a named PNG', async () => {
    const { texts, images, rects } = drawWith();
    const file = await renderInviteCard(model);

    expect(file).toBeInstanceOf(File);
    expect(file?.name).toBe('badminton-court-2-friday-11-december.png');
    expect(file?.type).toBe('image/png');

    const order = texts.map((t) => t.text);
    expect(order).toEqual([
      'AU Sports',
      'AHMEDABAD UNIVERSITY',
      'Badminton, University Centre, Level 1',
      'Bd',
      "YOU'RE INVITED TO PLAY",
      'Badminton',
      'DAY',
      'Fri 11 Dec',
      'TIME',
      '5:00 – 6:00 PM',
      'COURT',
      'Court 2',
      window.location.host,
      'University Centre, Level 1',
    ]);
    const find = (text: string) => texts.find((t) => t.text === text)!;
    expect(find('AU Sports')).toMatchObject({ fill: '#801214' });
    expect(find('AU Sports').font).toMatch(/700 .*Playfair Display/);
    expect(find("YOU'RE INVITED TO PLAY").fill).toBe('#801214');
    expect(find(window.location.host)).toMatchObject({ fill: '#801214' });
    expect(find(window.location.host).font).toMatch(/^600 /);
    expect(order).not.toContain('sports.ahduni.edu.in');
    // The picture never prints the link's query (court id, start).
    expect(order.join(' ')).not.toMatch(/invite\?|venue=/);
    expect(find('University Centre, Level 1').fill).toBe('#5F6566');
    expect(find('Badminton').font).toMatch(/^700 160px .*Playfair Display/);
    expect(find('Court 2').font).toMatch(/^600 .*Playfair Display/);
    // The gold-ruled mark is white Playfair initials.
    expect(find('Bd')).toMatchObject({ fill: '#FFFFFF' });

    // Photo: full width, 46% of the height, cover-cropped from a 400 × 350 source.
    expect(images).toHaveLength(1);
    const [, , , sw, sh, dx, dy, dw, dh] = images[0] as number[];
    expect([dx, dy, dw, dh]).toEqual([0, 184, 1080, 621]);
    expect(sw / sh).toBeCloseTo(1080 / 621, 5);
    expect(photo.srcs[0]).toMatch(/badminton/);
    // White ground, ink rules.
    expect(rects[0]).toMatchObject({ x: 0, y: 0, w: 1080, h: 1350, fill: '#FFFFFF' });
    expect(rects.filter((r) => r.fill === '#1E2222' && r.h === 2)).toHaveLength(2);
  });

  it.each([
    ['Table tennis', 'Table 1', 'TABLE'],
    ['Cricket nets', 'Net 2', 'NET'],
    ['Football', 'Ground 1', 'GROUND'],
    ['Squash', 'Court 1', 'COURT'],
  ])('labels the third column by the unit (%s, %s → %s)', async (sport, court, label) => {
    const { texts } = drawWith();
    await renderInviteCard({ ...model, sport, court });
    const labels = texts.filter((t) => /^[A-Z]+$/.test(t.text)).map((t) => t.text);
    expect(labels).toEqual(['DAY', 'TIME', label]);
    expect(texts.some((t) => t.text === court)).toBe(true);
  });

  it('shrinks a long sport name to fit the width, and keeps it whole', async () => {
    const { texts } = drawWith();
    await renderInviteCard({ ...model, sport: 'Lawn tennis / Pickleball', court: 'Court 1' });
    const name = texts.find((t) => t.text === 'Lawn tennis / Pickleball')!;
    expect(name).toBeDefined();
    expect(sizeOf(name)).toBeLessThan(160);
    // Fits the 936px between the margins in the fake metrics (half an em per character).
    expect(name.text.length * sizeOf(name) * 0.5).toBeLessThanOrEqual(936);

    const short = drawWith();
    await renderInviteCard({ ...model, sport: 'Table tennis', court: 'Table 1' });
    const tt = short.texts.find((t) => t.text === 'Table tennis')!;
    expect(sizeOf(tt)).toBeGreaterThan(sizeOf(name));
    expect(sizeOf(tt)).toBeLessThan(160);
  });

  it('ellipsises a name too long even at the smallest size', async () => {
    const { texts } = drawWith();
    await renderInviteCard({ ...model, sport: 'A'.repeat(60) });
    expect(texts.some((t) => /^A+…$/.test(t.text))).toBe(true);
  });

  it.each(['error', 'never'] as const)(
    'skips the photo for a stone panel when it fails to load (%s)',
    async (outcome) => {
      vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 });
      photo.outcome = outcome;
      const { texts, images, rects } = drawWith();
      const file = await renderInviteCard(model);
      expect(file).toBeInstanceOf(File);
      expect(images).toHaveLength(0);
      expect(rects).toContainEqual({ x: 0, y: 184, w: 1080, h: 621, fill: '#F2EFEC' });
      expect(texts.map((t) => t.text)).not.toContain('Badminton, University Centre, Level 1');
      expect(texts.map((t) => t.text)).toContain('Badminton');
    },
  );

  it('a sport the office added later (no photo, no place) still gets a card', async () => {
    const { texts, images, rects } = drawWith();
    await renderInviteCard({ ...model, sport: 'Kabaddi', court: 'Court 1' });
    expect(photo.srcs).toEqual([]);
    expect(images).toHaveLength(0);
    expect(rects.some((r) => r.fill === '#F2EFEC')).toBe(true);
    const drawn = texts.map((t) => t.text);
    expect(drawn).toContain('Kabaddi');
    expect(drawn.filter((t) => t === 'Ka')).toHaveLength(2); // stone-panel mark + "on" mark
    expect(drawn).toContain(window.location.host);
  });

  it('draws tracked caps letter by letter where the canvas has no letterSpacing', async () => {
    const { texts } = drawWith({ letterSpacing: false });
    await renderInviteCard(model);
    const drawn = texts.map((t) => t.text);
    expect(drawn).not.toContain("YOU'RE INVITED TO PLAY");
    expect(drawn.join('')).toContain("YOU'RE INVITED TO PLAY");
    expect(drawn).toContain('Y');
    expect(drawn).toContain('Badminton');
  });

  it('waits for the fonts before drawing', async () => {
    const load = vi.fn().mockResolvedValue([]);
    // jsdom has no document.fonts.
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    const { texts } = drawWith();
    try {
      await renderInviteCard(model);
    } finally {
      delete (document as { fonts?: unknown }).fonts;
    }
    const fonts = load.mock.calls.map((c) => c[0] as string);
    expect(fonts).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^700 .*Playfair Display/),
        expect.stringMatching(/^600 .*Playfair Display/),
        expect.stringMatching(/^600 .*Source Sans 3/),
      ]),
    );
    expect(texts.length).toBeGreaterThan(0);
  });
});
