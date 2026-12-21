import { afterEach, describe, expect, it, vi } from 'vitest';
import { PHOTO_HEIGHT, PHOTO_WIDTH, sportMeta } from '@/components/brand/sportMeta';
import {
  CARD,
  CARD_HEIGHT,
  CARD_WIDTH,
  firstName,
  inviteCardAlt,
  inviteCardModel,
  inviteAddress,
  inviteDetails,
  inviteFileName,
  inviteHostLine,
  inviteLink,
  inviteMessage,
  invitePhoto,
  inviteUnit,
  PHOTO_TIMEOUT_MS,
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
    expect(inviteFileName(model)).toBe('badminton-court-2-friday-11-december.jpg');
  });

  it('keeps only safe characters for hostile names', () => {
    const name = inviteFileName({
      ...model,
      sport: '<script>alert(1)</script>',
      court: '../../etc/passwd; rm -rf /',
    });
    expect(name).toMatch(/^[a-z0-9-]+\.jpg$/);
    expect(name).not.toMatch(/\.\.|\/|\\|<|>|;|^-|-\.jpg$/);
    expect(name).toBe('script-alert-1-script-etc-passwd-rm-rf-friday-11-december.jpg');
  });

  it('falls back to "invite.jpg" when nothing safe is left', () => {
    expect(inviteFileName({ ...model, sport: 'बैडमिंटन', court: '—', day: '' })).toBe('invite.jpg');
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

describe('invitePhoto', () => {
  it("is the sport's own photo, centred (the card's frame is the photo's own shape)", () => {
    expect(invitePhoto('Badminton')).toEqual({
      src: sportMeta('Badminton').photo,
      focus: '50% 50%',
    });
    expect(invitePhoto('Badminton').src).toMatch(/\.webp$/);
    expect(invitePhoto('table TENNIS').src).toBe(sportMeta('Table tennis').photo);
  });

  it('has no photo for a sport the office added later', () => {
    expect(invitePhoto('Kabaddi')).toEqual({ src: null, focus: '50% 50%' });
  });
});

describe('inviteHostLine', () => {
  it('says who booked the whole court, and where', () => {
    expect(inviteHostLine(model, 'University Centre, Level 1')).toBe(
      'Ananya booked the whole court · University Centre, Level 1',
    );
  });

  it('reads well without a host or a place', () => {
    expect(inviteHostLine({ ...model, host: null }, 'Sports Complex')).toBe(
      'The whole court is booked · Sports Complex',
    );
    expect(inviteHostLine(model, null)).toBe('Ananya booked the whole court');
    expect(inviteHostLine({ ...model, host: null }, null)).toBe('The whole court is booked');
  });
});

describe('inviteDetails', () => {
  it('is Day (short), Time and the court under its own unit', () => {
    expect(inviteDetails(model)).toEqual([
      ['Day', 'Fri 11 Dec'],
      ['Time', '5:00 – 6:00 PM'],
      ['Court', 'Court 2'],
    ]);
    expect(inviteDetails({ ...model, sport: 'Cricket nets', court: 'Net 2' })[2]).toEqual([
      'Net',
      'Net 2',
    ]);
  });
});

describe('CARD layout', () => {
  it('frames the photo in its own 952 × 640 shape, edge to edge between the margins', () => {
    expect(CARD_WIDTH - CARD.margin * 2).toBe(PHOTO_WIDTH);
    expect(CARD.photo.h).toBe(PHOTO_HEIGHT);
  });

  it('stacks everything top to bottom inside the 1080 × 1350 card', () => {
    const ys = [
      CARD.photo.y,
      CARD.photo.y + CARD.photo.h,
      CARD.invitedBaseline,
      CARD.sportBaseline,
      CARD.rule1,
      CARD.labelBaseline,
      CARD.valueBaseline,
      CARD.rule2,
      CARD.hostBaseline,
      CARD.logo.y,
      CARD.logo.y + CARD.logo.h,
    ];
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
    expect(ys.at(-1)).toBeLessThanOrEqual(CARD_HEIGHT);
  });
});

/* ── Canvas: a recording 2D context (jsdom has none) ── */

interface Drawn {
  text: string;
  x: number;
  y: number;
  font: string;
  fill: string;
  align: string;
  baseline: string;
}

interface Filled {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: unknown;
  alpha: number;
  composite: string;
}

const PATTERN = { kind: 'grain pattern' };

function fakeContext({ roundRect = true, grain = true } = {}) {
  const texts: Drawn[] = [];
  const images: Array<{ args: unknown[]; filter: unknown }> = [];
  const rects: Filled[] = [];
  const paths: Array<[string, ...number[]]> = [];
  const ctx: Record<string, unknown> = {
    font: '10px sans-serif',
    fillStyle: '#000',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    filter: 'none',
    // Half an em per character: enough to tell short names from long ones.
    measureText(text: string) {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(String(ctx.font))?.[1] ?? 10);
      return { width: [...text].length * size * 0.5 };
    },
    fillText(text: string, x: number, y: number) {
      texts.push({
        text,
        x,
        y,
        font: String(ctx.font),
        fill: String(ctx.fillStyle),
        align: String(ctx.textAlign),
        baseline: String(ctx.textBaseline),
      });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      rects.push({
        x,
        y,
        w,
        h,
        fill: ctx.fillStyle,
        alpha: Number(ctx.globalAlpha),
        composite: String(ctx.globalCompositeOperation),
      });
    },
    drawImage: (...args: unknown[]) => images.push({ args, filter: ctx.filter }),
    rect: (...args: number[]) => paths.push(['rect', ...args]),
    beginPath: () => paths.push(['beginPath']),
    clip: () => paths.push(['clip']),
    save: vi.fn(),
    restore: vi.fn(),
  };
  if (roundRect) ctx.roundRect = (...args: number[]) => paths.push(['roundRect', ...args]);
  if (grain) {
    ctx.createImageData = (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    });
    ctx.putImageData = vi.fn();
    ctx.createPattern = vi.fn(() => PATTERN);
  }
  return { ctx, texts, images, rects, paths };
}

/** Image stand-in: the sport photo and the logo each load, fail or never answer, on the next tick. */
type Outcome = 'load' | 'error' | 'never';
const loads: {
  photo: Outcome;
  logo: Outcome;
  photoSize: [number, number];
  srcs: string[];
} = { photo: 'load', logo: 'load', photoSize: [952, 640], srcs: [] };
const isLogo = (src: string) => /au-logo/.test(src);
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 0;
  naturalHeight = 0;
  set src(value: string) {
    loads.srcs.push(value);
    const logo = isLogo(value);
    [this.naturalWidth, this.naturalHeight] = logo ? [600, 150] : loads.photoSize;
    const outcome = logo ? loads.logo : loads.photo;
    setTimeout(() => {
      if (outcome === 'load') this.onload?.();
      else if (outcome === 'error') this.onerror?.();
    }, 0);
  }
}

function drawWith(options?: { roundRect?: boolean; grain?: boolean }) {
  const fake = fakeContext(options);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    fake.ctx as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb) {
    cb(new Blob(['jpg'], { type: 'image/jpeg' }));
  });
  vi.stubGlobal('Image', FakeImage);
  return fake;
}

const sizeOf = (d: Drawn) => Number(/(\d+)px/.exec(d.font)?.[1]);
const PAPER = '#FAF8F5';
const RED = '#801214';
const INK = '#1E2222';
const SLATE = '#5F6566';
const LINE = '#DDD7CE';
const STONE = '#EFEBE5';
const M = CARD.margin;
const INNER = CARD_WIDTH - 2 * M;
const HOST = window.location.host;

describe('renderInviteCard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    loads.photo = 'load';
    loads.logo = 'load';
    loads.photoSize = [952, 640];
    loads.srcs = [];
  });

  it('returns null when the canvas cannot draw (jsdom)', async () => {
    await expect(renderInviteCard(model)).resolves.toBeNull();
  });

  it('returns null when getContext throws or gives no 2D context', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      throw new Error('blocked by the browser');
    });
    await expect(renderInviteCard(model)).resolves.toBeNull();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await expect(renderInviteCard(model)).resolves.toBeNull();
  });

  it('returns null when the picture cannot be exported (toBlob throws or gives nothing)', async () => {
    drawWith();
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(() => {
      throw new DOMException('tainted', 'SecurityError');
    });
    await expect(renderInviteCard(model)).resolves.toBeNull();
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(null));
    await expect(renderInviteCard(model)).resolves.toBeNull();
  });

  it('draws the ticket top to bottom on warm paper and returns a named JPEG', async () => {
    const { texts, rects } = drawWith();
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob');
    const file = await renderInviteCard(model);

    // JPEG, not PNG: the photo makes a PNG about 1.6 MB, too heavy to share over mobile data.
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.9);

    expect(file).toBeInstanceOf(File);
    expect(file?.name).toBe('badminton-court-2-friday-11-december.jpg');
    expect(file?.type).toBe('image/jpeg');

    // Warm paper over the whole card first.
    expect(rects[0]).toMatchObject({ x: 0, y: 0, w: 1080, h: 1350, fill: PAPER });

    expect(texts.map((t) => t.text)).toEqual([
      "You're invited to play",
      'Badminton',
      'Day',
      'Fri 11 Dec',
      'Time',
      '5:00 – 6:00 PM',
      'Court',
      'Court 2',
      'Ananya booked the whole court · University Centre, Level 1',
      HOST,
    ]);
    const find = (text: string) => texts.find((t) => t.text === text)!;
    expect(find("You're invited to play")).toMatchObject({
      x: M,
      y: CARD.invitedBaseline,
      fill: SLATE,
    });
    expect(find("You're invited to play").font).toMatch(/^400 34px .*Source Sans 3/);
    // The sport in Playfair 400, ink, at its largest when it fits.
    expect(find('Badminton')).toMatchObject({ y: CARD.sportBaseline, fill: INK });
    expect(find('Badminton').font).toMatch(/^400 136px "Playfair Display"/);
    // Day / Time / Court in three equal columns: slate labels over semibold ink values.
    const col = INNER / 3;
    ['Day', 'Time', 'Court'].forEach((label, i) => {
      expect(find(label)).toMatchObject({ x: M + col * i, y: CARD.labelBaseline, fill: SLATE });
    });
    ['Fri 11 Dec', '5:00 – 6:00 PM', 'Court 2'].forEach((value, i) => {
      expect(find(value)).toMatchObject({ x: M + col * i, y: CARD.valueBaseline, fill: INK });
      expect(find(value).font).toMatch(/^600 \d+px .*Source Sans 3/);
    });
    // Two hairlines around the details.
    expect(rects.filter((r) => r.fill === LINE && r.h === 2)).toEqual([
      expect.objectContaining({ x: M, y: CARD.rule1, w: INNER }),
      expect.objectContaining({ x: M, y: CARD.rule2, w: INNER }),
    ]);
    expect(find('Ananya booked the whole court · University Centre, Level 1')).toMatchObject({
      x: M,
      y: CARD.hostBaseline,
      fill: SLATE,
    });
    // The app's own address in AU Red, right-aligned to the margin, never the made-up domain.
    expect(find(HOST)).toMatchObject({
      x: CARD_WIDTH - M,
      y: CARD.addressBaseline,
      fill: RED,
      align: 'right',
    });
    expect(find(HOST).font).toMatch(/^600 /);
  });

  it('never prints "AU", the link query or a made-up domain', async () => {
    const { texts } = drawWith();
    await renderInviteCard(model);
    const all = texts.map((t) => t.text).join(' | ');
    expect(all).not.toMatch(/\bAU\b/);
    expect(all).not.toMatch(/invite\?|venue=|start=/);
    expect(all).not.toContain('sports.ahduni.edu.in');
  });

  it('insets the photo in the CARD.photo box, cover-cropped around the centre', async () => {
    loads.photoSize = [400, 350]; // a smaller, squarer source than the frame
    const { images, paths } = drawWith();
    await renderInviteCard(model);

    expect(loads.srcs[0]).toMatch(/badminton\.webp$/);
    expect(images.length).toBeGreaterThanOrEqual(1);
    const [img, sx, sy, sw, sh, dx, dy, dw, dh] = images[0].args as [unknown, ...number[]];
    expect((img as FakeImage).naturalWidth).toBe(400);
    expect([dx, dy, dw, dh]).toEqual([64, 64, 952, 640]);
    expect([dx, dy, dw, dh]).toEqual([M, CARD.photo.y, INNER, CARD.photo.h]);
    // Cover: the source crop has the frame's shape, fills the width, centred vertically.
    expect(sw / sh).toBeCloseTo(952 / 640, 5);
    expect(sw).toBeCloseTo(400, 5);
    expect(sx).toBeCloseTo(0, 5);
    expect(sy).toBeCloseTo((350 - sh) / 2, 5);
    // Same light grade as the photos in the app.
    expect(images[0].filter).toBe('saturate(0.94) contrast(1.04)');
    // Rounded corners: a rounded clip path.
    expect(paths).toEqual(
      expect.arrayContaining([['roundRect', 64, 64, 952, 640, CARD.photo.radius], ['clip']]),
    );
  });

  it('clips to a plain rectangle where the canvas has no roundRect', async () => {
    const { paths, images } = drawWith({ roundRect: false });
    const file = await renderInviteCard(model);
    expect(file).toBeInstanceOf(File);
    expect(paths).toEqual(expect.arrayContaining([['rect', 64, 64, 952, 640], ['clip']]));
    expect(paths.some(([kind]) => kind === 'roundRect')).toBe(false);
    expect(images).toHaveLength(2);
  });

  it('lays a faint grain over the photo, and skips it where the canvas cannot make one', async () => {
    const withGrain = drawWith();
    await renderInviteCard(model);
    const grain = withGrain.rects.filter((r) => r.fill === PATTERN);
    expect(grain).toEqual([
      expect.objectContaining({ x: 64, y: 64, w: 952, h: 640, alpha: 0.07, composite: 'overlay' }),
    ]);

    vi.restoreAllMocks();
    const noGrain = drawWith({ grain: false });
    const file = await renderInviteCard(model);
    expect(file).toBeInstanceOf(File);
    expect(noGrain.rects.some((r) => r.fill === PATTERN)).toBe(false);
    expect(noGrain.images).toHaveLength(2);
  });

  it("draws the University's logo after the photo, at the logo's height and own width", async () => {
    const { images } = drawWith();
    await renderInviteCard(model);
    expect(loads.srcs).toHaveLength(2);
    expect(loads.srcs[1]).toMatch(/au-logo\.webp$/);
    expect(images).toHaveLength(2);
    const [logo, x, y, w, h] = images[1].args as [FakeImage, ...number[]];
    expect(logo.naturalWidth).toBe(600);
    expect([x, y, w, h]).toEqual([M, CARD.logo.y, (600 / 150) * CARD.logo.h, CARD.logo.h]);
  });

  it('still prints the address when the logo fails to load', async () => {
    loads.logo = 'error';
    const { images, texts } = drawWith();
    const file = await renderInviteCard(model);
    expect(file).toBeInstanceOf(File);
    expect(images).toHaveLength(1); // the photo only
    expect(texts.map((t) => t.text)).toContain(HOST);
  });

  it.each([
    ['Table tennis', 'Table 1', 'Table'],
    ['Cricket nets', 'Net 2', 'Net'],
    ['Football', 'Ground 1', 'Ground'],
    ['Squash', 'Court 1', 'Court'],
  ])('labels the third column by the unit (%s, %s → %s)', async (sport, court, label) => {
    const { texts } = drawWith();
    await renderInviteCard({ ...model, sport, court });
    const labels = texts.filter((t) => t.y === CARD.labelBaseline).map((t) => t.text);
    expect(labels).toEqual(['Day', 'Time', label]);
    expect(texts.find((t) => t.y === CARD.valueBaseline && t.text === court)).toBeDefined();
  });

  it('shrinks a long sport name to fit the width, and keeps it whole', async () => {
    const { texts } = drawWith();
    await renderInviteCard({ ...model, sport: 'Lawn tennis / Pickleball', court: 'Court 1' });
    const name = texts.find((t) => t.text === 'Lawn tennis / Pickleball')!;
    expect(name).toBeDefined();
    expect(name.font).toMatch(/^400 \d+px "Playfair Display"/);
    expect(sizeOf(name)).toBeLessThan(136);
    expect(sizeOf(name)).toBeGreaterThanOrEqual(72);
    // Fits the 952px between the margins in the fake metrics (half an em per character).
    expect(name.text.length * sizeOf(name) * 0.5).toBeLessThanOrEqual(INNER);

    vi.restoreAllMocks();
    const short = drawWith();
    await renderInviteCard({ ...model, sport: 'Table tennis', court: 'Table 1' });
    const tt = short.texts.find((t) => t.text === 'Table tennis')!;
    expect(sizeOf(tt)).toBe(136);
    expect(sizeOf(tt)).toBeGreaterThan(sizeOf(name));
  });

  it('ellipsises a name too long even at the smallest size', async () => {
    const { texts } = drawWith();
    await renderInviteCard({ ...model, sport: 'A'.repeat(60) });
    const name = texts.find((t) => /^A+…$/.test(t.text))!;
    expect(name).toBeDefined();
    expect(sizeOf(name)).toBe(72);
    expect([...name.text].length * 72 * 0.5).toBeLessThanOrEqual(INNER);
  });

  it('ellipsises a court name too long for its column, and the host line too', async () => {
    const { texts } = drawWith();
    await renderInviteCard({
      ...model,
      court: `Court ${'Ω'.repeat(40)}`,
      host: 'B'.repeat(120),
    });
    const court = texts.find((t) => t.y === CARD.valueBaseline && t.text.startsWith('Court Ω'))!;
    expect(court.text.endsWith('…')).toBe(true);
    expect([...court.text].length * sizeOf(court) * 0.5).toBeLessThanOrEqual(INNER / 3 - 24);
    const host = texts.find((t) => t.y === CARD.hostBaseline)!;
    expect(host.text.endsWith('…')).toBe(true);
    expect(sizeOf(host)).toBe(24);
  });

  it('says "The whole court is booked" when the host is unknown', async () => {
    const { texts } = drawWith();
    await renderInviteCard({ ...model, host: null });
    expect(texts.find((t) => t.y === CARD.hostBaseline)?.text).toBe(
      'The whole court is booked · University Centre, Level 1',
    );
  });

  it.each(['error', 'never'] as const)(
    'draws a stone panel with the initials when the photo fails to load (%s)',
    async (outcome) => {
      vi.useFakeTimers();
      loads.photo = outcome;
      const { texts, images, rects } = drawWith();
      const pending = renderInviteCard(model);
      await vi.advanceTimersByTimeAsync(PHOTO_TIMEOUT_MS + 10);
      const file = await pending;

      expect(file).toBeInstanceOf(File);
      // Only the logo was drawn; the photo box is stone with the sport's initials in it.
      expect(images).toHaveLength(1);
      expect(images[0].args[0]).toBeInstanceOf(FakeImage);
      expect(isLogo(loads.srcs[1])).toBe(true);
      expect(rects).toContainEqual(
        expect.objectContaining({ x: 64, y: 64, w: 952, h: 640, fill: STONE }),
      );
      const initials = texts.find((t) => t.text === 'Bd')!;
      expect(initials).toMatchObject({
        x: CARD_WIDTH / 2,
        y: CARD.photo.y + CARD.photo.h / 2,
        fill: RED,
        align: 'center',
        baseline: 'middle',
      });
      expect(initials.font).toMatch(/^400 180px "Playfair Display"/);
      // Then back to left-aligned text on the baseline for the rest of the card.
      const invited = texts.find((t) => t.text === "You're invited to play")!;
      expect(invited).toMatchObject({ align: 'left', baseline: 'alphabetic' });
      expect(texts.map((t) => t.text)).toContain('Badminton');
    },
  );

  it('gives a sport the office added later (no photo, no place) a card with its initials', async () => {
    const { texts, images, rects } = drawWith();
    const file = await renderInviteCard({ ...model, sport: 'Kabaddi', court: 'Court 1' });
    expect(file).toBeInstanceOf(File);
    // No photo is even asked for: only the logo loads.
    expect(loads.srcs).toHaveLength(1);
    expect(isLogo(loads.srcs[0])).toBe(true);
    expect(images).toHaveLength(1);
    expect(rects.some((r) => r.fill === STONE)).toBe(true);
    const drawn = texts.map((t) => t.text);
    expect(drawn.filter((t) => t === 'Ka')).toHaveLength(1);
    expect(drawn).toContain('Kabaddi');
    // No place known: the line is who booked it, alone.
    expect(drawn).toContain('Ananya booked the whole court');
    expect(drawn).toContain(HOST);
  });

  it('draws hostile names as plain text', async () => {
    const { texts } = drawWith();
    const file = await renderInviteCard({
      ...model,
      sport: '<b>Squash</b>',
      court: '<script>x</script>',
      host: '<img src=x>',
    });
    const drawn = texts.map((t) => t.text);
    expect(drawn).toContain('<b>Squash</b>');
    expect(drawn).toContain('<script>x</script>');
    expect(drawn).toContain('<img src=x> booked the whole court');
    expect(document.querySelector('script, img[src="x"], b')).toBeNull();
    expect(file?.name).toMatch(/^[a-z0-9-]+\.jpg$/);
  });

  it('waits for the fonts before drawing a single letter', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const load = vi.fn((_font: string) => gate);
    // jsdom has no document.fonts.
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    const { texts } = drawWith();
    try {
      const pending = renderInviteCard(model);
      await new Promise((resolve) => setTimeout(resolve, 20)); // the images load meanwhile
      expect(texts).toHaveLength(0);
      release();
      expect(await pending).toBeInstanceOf(File);
    } finally {
      delete (document as { fonts?: unknown }).fonts;
    }
    expect(load.mock.calls.map((c) => c[0])).toEqual([
      expect.stringMatching(/^400 \d+px "Playfair Display"/),
      expect.stringMatching(/^600 \d+px "Source Sans 3"/),
      expect.stringMatching(/^400 \d+px "Source Sans 3"/),
    ]);
    expect(texts.length).toBeGreaterThan(0);
  });

  it('still draws when a font fails to load', async () => {
    const load = vi.fn().mockRejectedValue(new Error('offline'));
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    const { texts } = drawWith();
    try {
      expect(await renderInviteCard(model)).toBeInstanceOf(File);
    } finally {
      delete (document as { fonts?: unknown }).fonts;
    }
    expect(texts.map((t) => t.text)).toContain('Badminton');
  });
});
