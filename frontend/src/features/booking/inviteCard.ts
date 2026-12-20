/**
 * The Invite friends card: what it says (a pure model, shared by the on-screen preview and the
 * picture) and the 1080 × 1350 PNG drawn on a canvas for the share sheet / "Save image".
 * AU Native (handoff SPEC §4.13): white ground, "AU Sports" over an ink rule, AU's own photo of
 * the venue, the sport mark, the sport in Playfair and Day / Time / Court columns.
 * No dependencies: the canvas uses the app's own self-hosted fonts and the bundled (same-origin)
 * photos, so it is never tainted.
 *
 * The message carries a link to the slot (`/invite?venue=…&start=…`). Chat apps show the server's
 * own 1200 × 630 preview of it (backend `app/api/invite.py`, ADR-018); a friend who taps it lands
 * on the Book page with that time picked out.
 */
import { sportMeta } from '@/components/brand/sportMeta';
import type { Booking } from '@/lib/api/types';
import { toIstDateString } from '@/lib/time';
import { formatLongDay, formatSlotRange } from './bookingUtils';

export interface InviteCardModel {
  sport: string;
  court: string;
  /** "Friday 11 December" — written out, never "today": friends may read it another day. */
  day: string;
  /** "5:00 – 6:00 PM" */
  time: string;
  /** First name of the student who booked, or null when unknown. */
  host: string | null;
  /** The invite link (`https://<this app>/invite?venue=…&start=…`); null outside a browser. */
  link: string | null;
}

export type InviteBooking = Pick<
  Booking,
  'venue_id' | 'sport_name' | 'venue_name' | 'start_time' | 'end_time'
>;

/** The origin the student is using ("https://sportsbooking-ahduni.web.app"); '' if unknown. */
function appOrigin(): string {
  const origin = typeof window === 'undefined' ? '' : window.location?.origin;
  return origin && /^https?:\/\/[^/]+$/.test(origin) ? origin : '';
}

/**
 * The link in the message: the server's preview page for this court and time, which sends people
 * on to `/book?sport=&venue=&start=`. It names only the court and the time, like the card.
 */
export function inviteLink(
  booking: Pick<InviteBooking, 'venue_id' | 'start_time'>,
  origin: string = appOrigin(),
): string | null {
  if (!origin || !Number.isInteger(booking.venue_id) || booking.venue_id <= 0) return null;
  const query = new URLSearchParams({ venue: String(booking.venue_id), start: booking.start_time });
  return `${origin}/invite?${query.toString()}`;
}

/**
 * The address printed on the card: the host this app is served from (there is no
 * `sports.ahduni.edu.in`). Empty outside a browser, and then nothing is printed.
 */
export function inviteAddress(): string {
  const host = typeof window === 'undefined' ? '' : window.location?.host;
  return host ?? '';
}

export function firstName(fullName: string | null | undefined): string | null {
  const first = fullName?.trim().split(/\s+/)[0];
  return first ? first : null;
}

export function inviteCardModel(
  booking: InviteBooking,
  hostFullName?: string | null,
): InviteCardModel {
  return {
    sport: booking.sport_name,
    court: booking.venue_name,
    day: formatLongDay(toIstDateString(booking.start_time)),
    time: formatSlotRange(booking.start_time, booking.end_time),
    host: firstName(hostFullName),
    link: inviteLink(booking),
  };
}

/**
 * "Let's play Badminton! I've booked Court 2 for Friday 11 December, 5:00 – 6:00 PM. See you there."
 * and, on the next line, the invite link (chat apps turn it into the picture preview).
 */
export function inviteMessage(model: InviteCardModel): string {
  const text = `Let's play ${model.sport}! I've booked ${model.court} for ${model.day}, ${model.time}. See you there.`;
  return model.link ? `${text}\n${model.link}` : text;
}

/** Accessible description of the card picture. */
export function inviteCardAlt(model: InviteCardModel): string {
  const by = model.host ? `${model.host} booked` : 'Booked';
  return `Invite card: ${model.sport}, ${model.court}, ${model.day}, ${model.time}. ${by} the whole court.`;
}

/** "badminton-court-2-friday-11-december.png" */
export function inviteFileName(model: InviteCardModel): string {
  const slug = `${model.sport} ${model.court} ${model.day}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${slug || 'invite'}.png`;
}

/** What a sport's bookable place is called on the card: "Court", "Table", "Net" or "Ground". */
export type InviteUnit = 'Court' | 'Table' | 'Net' | 'Ground';

/**
 * The COURT column's label. The API has no unit field: the seed names places "Court 1",
 * "Table 1", "Net 1", "Ground 1" (backend/app/seed/courts.py), so the court's own word wins;
 * a renamed place falls back to the sport ("Cricket nets" → Net).
 */
export function inviteUnit(court: string, sport: string): InviteUnit {
  const word = /\b(court|table|net|ground)s?\b/i.exec(court)?.[1].toLowerCase();
  if (word) return (word.charAt(0).toUpperCase() + word.slice(1)) as InviteUnit;
  const s = sport.toLowerCase();
  if (/cricket/.test(s)) return 'Net';
  if (/table tennis/.test(s)) return 'Table';
  if (/football|hockey/.test(s)) return 'Ground';
  return 'Court';
}

/** "Friday 11 December" → "Fri 11 Dec", so the day fits a third of the card. */
export function shortDay(day: string): string {
  return day.replace(/[A-Za-z]{4,}/g, (word) => word.slice(0, 3));
}

/* ───────────────────────────── Canvas picture ───────────────────────────── */

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;
/** Longest wait for the venue photo; after that the card is drawn without it. */
export const PHOTO_TIMEOUT_MS = 4000;

const RED = '#801214';
const INK = '#1E2222';
const SLATE = '#5F6566';
const STONE = '#F2EFEC';
const GOLD = '#AE9562';
const WHITE = '#FFFFFF';
const DISPLAY = '"Playfair Display", Georgia, serif';
const SANS = '"Source Sans 3", "Segoe UI", system-ui, sans-serif';

const MARGIN = 72;
const INNER = CARD_WIDTH - MARGIN * 2;
const RULE_Y = 152;
const PHOTO_Y = 184;
const PHOTO_H = Math.round(CARD_HEIGHT * 0.46); // 621
const MARK_Y = PHOTO_Y + PHOTO_H + 40;
const MARK_SIZE = 84;
const SPORT_BASELINE = 1090;
const COLUMNS_Y = 1140;
const FOOT_BASELINE = 1305;

/** Largest font size (down to `min`) at which `text` fits `maxWidth`; ellipsised below that. */
function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  {
    weight,
    family,
    max,
    min,
    maxWidth,
  }: {
    weight: number;
    family: string;
    max: number;
    min: number;
    maxWidth: number;
  },
): { text: string; size: number } {
  for (let size = max; size >= min; size -= 4) {
    ctx.font = `${weight} ${size}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) return { text, size };
  }
  ctx.font = `${weight} ${min}px ${family}`;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
  return { text: `${cut.trimEnd()}…`, size: min };
}

/**
 * Small caps with tracking ("AHMEDABAD UNIVERSITY"). Uses the canvas's own letterSpacing where
 * the browser has it, otherwise draws letter by letter.
 */
function drawTracked(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  tracking: number,
  align: 'left' | 'right' = 'left',
) {
  ctx.textAlign = 'left';
  // Older Safari and Firefox have no letterSpacing; `as object` keeps TypeScript from narrowing
  // ctx to never in the fallback.
  if ('letterSpacing' in (ctx as object)) {
    ctx.letterSpacing = `${tracking}px`;
    // The spacing also follows the last letter: leave it out of a right-aligned line.
    const width = ctx.measureText(text).width - tracking;
    ctx.fillText(text, align === 'right' ? x - width : x, y);
    ctx.letterSpacing = '0px';
    return;
  }
  const chars = Array.from(text);
  const width =
    chars.reduce((sum, c) => sum + ctx.measureText(c).width, 0) + tracking * (chars.length - 1);
  let at = align === 'right' ? x - width : x;
  for (const c of chars) {
    ctx.fillText(c, at, y);
    at += ctx.measureText(c).width + tracking;
  }
}

const OUTER: Array<[number, number]> = [
  [17, 1.5],
  [83, 1.5],
  [98.5, 17],
  [98.5, 83],
  [83, 98.5],
  [17, 98.5],
  [1.5, 83],
  [1.5, 17],
];
const INNER_RULE: Array<[number, number]> = [
  [19.5, 8],
  [80.5, 8],
  [92, 19.5],
  [92, 80.5],
  [80.5, 92],
  [19.5, 92],
  [8, 80.5],
  [8, 19.5],
];

function plaque(ctx: CanvasRenderingContext2D, points: Array<[number, number]>) {
  ctx.beginPath();
  points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
  ctx.closePath();
}

/**
 * The SportMark (components/brand/SportMark.tsx) on a canvas: `on` is AU Red with a gold inner
 * rule and white initials; `line` is an AU Red outline on white (used on the stone panel).
 */
function drawSportMark(
  ctx: CanvasRenderingContext2D,
  sport: string,
  x: number,
  y: number,
  size: number,
  mode: 'on' | 'line',
) {
  const on = mode === 'on';
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 100, size / 100);
  plaque(ctx, OUTER);
  ctx.fillStyle = on ? RED : WHITE;
  ctx.fill();
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = RED;
  ctx.stroke();
  plaque(ctx, INNER_RULE);
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = on ? GOLD : RED;
  ctx.globalAlpha = on ? 1 : 0.55;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = on ? WHITE : RED;
  ctx.font = `700 42px ${DISPLAY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(sportMeta(sport).initials, 50, 53);
  ctx.restore();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

/** Loads a bundled photo; null when there is none, it fails, or it takes too long. */
function loadPhoto(src: string | null): Promise<HTMLImageElement | null> {
  if (!src || typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => resolve(null), PHOTO_TIMEOUT_MS);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img.naturalWidth > 0 && img.naturalHeight > 0 ? img : null);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

/** Draws `img` to fill the box, cropping the overflow from the middle (CSS object-fit: cover). */
function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, h);
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  try {
    return canvas.getContext('2d');
  } catch {
    return null;
  }
}

/**
 * Draws the card and returns it as a PNG file, or null when the browser can't draw on a canvas
 * (then the sheet still shares the message on its own).
 */
export async function renderInviteCard(model: InviteCardModel): Promise<File | null> {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = context2d(canvas);
  if (!ctx || typeof ctx.measureText !== 'function') return null;

  const meta = sportMeta(model.sport);
  // Without the fonts the first picture can fall back to Georgia/Arial; the photo is drawn only
  // once it has loaded.
  const [, photo] = await Promise.all([
    Promise.allSettled([
      document.fonts?.load(`700 120px ${DISPLAY}`),
      document.fonts?.load(`600 48px ${DISPLAY}`),
      document.fonts?.load(`600 48px ${SANS}`),
      document.fonts?.load(`400 48px ${SANS}`),
    ]),
    loadPhoto(meta.photo),
  ]);

  ctx.fillStyle = WHITE;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  // 1. "AU Sports" and "AHMEDABAD UNIVERSITY" over an ink rule.
  ctx.fillStyle = RED;
  ctx.font = `700 60px ${DISPLAY}`;
  ctx.fillText('AU Sports', MARGIN, 118);
  ctx.fillStyle = SLATE;
  ctx.font = `600 27px ${SANS}`;
  drawTracked(ctx, 'AHMEDABAD UNIVERSITY', CARD_WIDTH - MARGIN, 112, 27 * 0.11, 'right');
  ctx.fillStyle = INK;
  ctx.fillRect(MARGIN, RULE_Y, INNER, 2);

  // 2. The venue photo with its caption tab, or a stone panel with the mark when there is none.
  if (photo) {
    drawCover(ctx, photo, 0, PHOTO_Y, CARD_WIDTH, PHOTO_H);
    const caption = meta.where ? `${model.sport}, ${meta.where}` : model.sport;
    const tab = fitText(ctx, caption, {
      weight: 400,
      family: SANS,
      max: 28,
      min: 22,
      maxWidth: CARD_WIDTH - MARGIN * 2,
    });
    ctx.font = `400 ${tab.size}px ${SANS}`;
    const tabW = MARGIN + ctx.measureText(tab.text).width + 28;
    const tabH = tab.size + 26;
    ctx.fillStyle = WHITE;
    ctx.fillRect(0, PHOTO_Y + PHOTO_H - tabH, tabW, tabH);
    ctx.fillStyle = SLATE;
    ctx.fillText(tab.text, MARGIN, PHOTO_Y + PHOTO_H - 12);
  } else {
    ctx.fillStyle = STONE;
    ctx.fillRect(0, PHOTO_Y, CARD_WIDTH, PHOTO_H);
    drawSportMark(
      ctx,
      model.sport,
      (CARD_WIDTH - 200) / 2,
      PHOTO_Y + (PHOTO_H - 200) / 2,
      200,
      'line',
    );
  }

  // 3. SportMark beside "YOU'RE INVITED TO PLAY".
  drawSportMark(ctx, model.sport, MARGIN, MARK_Y, MARK_SIZE, 'on');
  ctx.fillStyle = RED;
  ctx.font = `600 30px ${SANS}`;
  drawTracked(ctx, "YOU'RE INVITED TO PLAY", MARGIN + MARK_SIZE + 28, MARK_Y + 53, 30 * 0.16);

  // 4. The sport, as large as fits.
  const sport = fitText(ctx, model.sport, {
    weight: 700,
    family: DISPLAY,
    max: 160,
    min: 72,
    maxWidth: INNER,
  });
  ctx.fillStyle = INK;
  ctx.font = `700 ${sport.size}px ${DISPLAY}`;
  ctx.fillText(sport.text, MARGIN - 4, SPORT_BASELINE);

  // 5. Day / Time / Court under an ink rule.
  ctx.fillStyle = INK;
  ctx.fillRect(MARGIN, COLUMNS_Y, INNER, 2);
  const colW = INNER / 3;
  const columns: Array<[string, string]> = [
    ['DAY', shortDay(model.day)],
    ['TIME', model.time],
    [inviteUnit(model.court, model.sport).toUpperCase(), model.court],
  ];
  columns.forEach(([label, value], i) => {
    const x = MARGIN + colW * i;
    ctx.fillStyle = SLATE;
    ctx.font = `600 23px ${SANS}`;
    drawTracked(ctx, label, x, COLUMNS_Y + 44, 23 * 0.1);
    const fit = fitText(ctx, value, {
      weight: 600,
      family: DISPLAY,
      max: 48,
      min: 28,
      maxWidth: colW - 24,
    });
    ctx.fillStyle = INK;
    ctx.font = `600 ${fit.size}px ${DISPLAY}`;
    ctx.fillText(fit.text, x, COLUMNS_Y + 104);
  });

  // 6. Where (slate) and the app's address (AU Red), the host the student is using.
  const address = inviteAddress()
    ? fitText(ctx, inviteAddress(), {
        weight: 600,
        family: SANS,
        max: 30,
        min: 22,
        maxWidth: INNER * 0.6,
      })
    : null;
  let urlW = 0;
  if (address) {
    ctx.font = `600 ${address.size}px ${SANS}`;
    urlW = ctx.measureText(address.text).width;
    ctx.fillStyle = RED;
    ctx.fillText(address.text, CARD_WIDTH - MARGIN - urlW, FOOT_BASELINE);
  }
  if (meta.where) {
    const where = fitText(ctx, meta.where, {
      weight: 400,
      family: SANS,
      max: 30,
      min: 22,
      maxWidth: INNER - urlW - (address ? 32 : 0),
    });
    ctx.fillStyle = SLATE;
    ctx.font = `400 ${where.size}px ${SANS}`;
    ctx.fillText(where.text, MARGIN, FOOT_BASELINE);
  }

  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob(resolve, 'image/png');
    } catch {
      resolve(null);
    }
  });
  return blob ? new File([blob], inviteFileName(model), { type: 'image/png' }) : null;
}
