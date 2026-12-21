/**
 * The Invite friends card: what it says (a pure model, shared by the on-screen preview and the
 * picture) and the 1080 × 1350 PNG drawn on a canvas for the share sheet / "Save image".
 * Set like a printed ticket on warm paper: AU's own photo of the sport, the sport in Playfair,
 * Day / Time / Court between hairlines, who booked it, and AU's logo.
 * No dependencies: the canvas uses the app's own self-hosted fonts and the bundled (same-origin)
 * photos, so it is never tainted.
 *
 * The message carries a link to the slot (`/invite?venue=…&start=…`). Chat apps show the server's
 * own 1200 × 630 preview of it (backend `app/api/invite.py`, ADR-018); a friend who taps it lands
 * on the Book page with that time picked out.
 */
import auLogo from '@/assets/brand/au-logo.webp';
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

/** "badminton-court-2-friday-11-december.jpg" */
export function inviteFileName(model: InviteCardModel): string {
  const slug = `${model.sport} ${model.court} ${model.day}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${slug || 'invite'}.jpg`;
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
/** Longest wait for the photo or logo; after that the card is drawn without it. */
export const PHOTO_TIMEOUT_MS = 4000;

/**
 * The card's layout in picture pixels (1080 × 1350). The on-screen preview scales the same
 * numbers (`InviteCardPreview`), so the two always match.
 */
export const CARD = {
  margin: 64,
  photo: { y: 64, h: 640, radius: 14 },
  invitedBaseline: 792,
  sportBaseline: 918,
  rule1: 968,
  labelBaseline: 1030,
  valueBaseline: 1084,
  rule2: 1128,
  hostBaseline: 1190,
  logo: { y: 1228, h: 72 },
  addressBaseline: 1278,
} as const;

const PAPER = '#FAF8F5';
const RED = '#801214';
const INK = '#1E2222';
const SLATE = '#5F6566';
const LINE = '#DDD7CE';
const STONE = '#EFEBE5';
const DISPLAY = '"Playfair Display", Georgia, serif';
const SANS = '"Source Sans 3", "Segoe UI", system-ui, sans-serif';
const INNER = CARD_WIDTH - CARD.margin * 2;

/** The card's photo and where to centre it: the sport's AU photo, centred (the card's frame is
 * the photo's own 952 × 640 shape). */
export function invitePhoto(sport: string): { src: string | null; focus: string } {
  return { src: sportMeta(sport).photo, focus: '50% 50%' };
}

/** "Ananya booked the whole court · Sports Complex" (the line under the details). */
export function inviteHostLine(model: InviteCardModel, where: string | null): string {
  const who = model.host ? `${model.host} booked the whole court` : 'The whole court is booked';
  return where ? `${who} · ${where}` : who;
}

/** The three details on the card: Day, Time and Court (or Table, Net, Ground). */
export function inviteDetails(model: InviteCardModel): Array<[string, string]> {
  return [
    ['Day', shortDay(model.day)],
    ['Time', model.time],
    [inviteUnit(model.court, model.sport), model.court],
  ];
}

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
  for (let size = max; size >= min; size -= 2) {
    ctx.font = `${weight} ${size}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) return { text, size };
  }
  ctx.font = `${weight} ${min}px ${family}`;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
  return { text: `${cut.trimEnd()}…`, size: min };
}

/** Loads a bundled image; null when there is none, it fails, or it takes too long. */
function loadImage(src: string | null): Promise<HTMLImageElement | null> {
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

/** "52% 66%" → [0.52, 0.66]; the centre when it can't be read. */
function focusPoint(focus: string): [number, number] {
  const [x, y] = focus.split(/\s+/).map((part) => parseFloat(part) / 100);
  return [Number.isFinite(x) ? x : 0.5, Number.isFinite(y) ? y : 0.5];
}

/** Draws `img` to fill the box, cropped around `focus` (CSS object-fit: cover + object-position). */
function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  focus: string,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const sw = w / scale;
  const sh = h / scale;
  const [fx, fy] = focusPoint(focus);
  ctx.drawImage(
    img,
    (img.naturalWidth - sw) * fx,
    (img.naturalHeight - sh) * fy,
    sw,
    sh,
    x,
    y,
    w,
    h,
  );
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.rect(x, y, w, h);
  }
}

/** A faint film grain over the photo, so AU's small originals don't look smeared when enlarged. */
function grain(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const tile = document.createElement('canvas');
  tile.width = 160;
  tile.height = 160;
  const tctx = context2d(tile);
  if (!tctx || typeof tctx.createImageData !== 'function') return;
  const data = tctx.createImageData(160, 160);
  for (let i = 0; i < data.data.length; i += 4) {
    const v = 128 + (Math.random() - 0.5) * 90;
    data.data[i] = v;
    data.data[i + 1] = v;
    data.data[i + 2] = v;
    data.data[i + 3] = 255;
  }
  tctx.putImageData(data, 0, 0);
  const pattern = ctx.createPattern(tile, 'repeat');
  if (!pattern) return;
  ctx.save();
  ctx.globalAlpha = 0.07;
  ctx.globalCompositeOperation = 'overlay';
  ctx.fillStyle = pattern;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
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
 *
 * Layout (`CARD`): AU's photo of the sport inset like a print, "You're invited to play", the sport
 * in Playfair, Day / Time / Court between two hairlines, who booked it and where, then AU's logo
 * and the app's address.
 */
export async function renderInviteCard(model: InviteCardModel): Promise<File | null> {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = context2d(canvas);
  if (!ctx || typeof ctx.measureText !== 'function') return null;

  const meta = sportMeta(model.sport);
  const picture = invitePhoto(model.sport);
  // Without the fonts the first picture can fall back to Georgia/Arial.
  const [, photo, logo] = await Promise.all([
    Promise.allSettled([
      document.fonts?.load(`400 120px ${DISPLAY}`),
      document.fonts?.load(`600 48px ${SANS}`),
      document.fonts?.load(`400 48px ${SANS}`),
    ]),
    loadImage(picture.src),
    loadImage(auLogo),
  ]);

  const M = CARD.margin;
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  // 1. AU's photo of the sport, inset with rounded corners; a stone panel with the initials if none.
  const { y: py, h: ph, radius } = CARD.photo;
  ctx.save();
  roundedRect(ctx, M, py, INNER, ph, radius);
  ctx.clip();
  if (photo) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if ('filter' in (ctx as object)) ctx.filter = 'saturate(0.94) contrast(1.04)';
    drawCover(ctx, photo, picture.focus, M, py, INNER, ph);
    if ('filter' in (ctx as object)) ctx.filter = 'none';
    grain(ctx, M, py, INNER, ph);
  } else {
    ctx.fillStyle = STONE;
    ctx.fillRect(M, py, INNER, ph);
    ctx.fillStyle = RED;
    ctx.font = `400 180px ${DISPLAY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(meta.initials, CARD_WIDTH / 2, py + ph / 2);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }
  ctx.restore();

  // 2. "You're invited to play" and the sport.
  ctx.fillStyle = SLATE;
  ctx.font = `400 34px ${SANS}`;
  ctx.fillText("You're invited to play", M, CARD.invitedBaseline);
  const sport = fitText(ctx, model.sport, {
    weight: 400,
    family: DISPLAY,
    max: 136,
    min: 72,
    maxWidth: INNER,
  });
  ctx.fillStyle = INK;
  ctx.font = `400 ${sport.size}px ${DISPLAY}`;
  ctx.fillText(sport.text, M - 3, CARD.sportBaseline);

  // 3. Day / Time / Court between two hairlines.
  ctx.fillStyle = LINE;
  ctx.fillRect(M, CARD.rule1, INNER, 2);
  ctx.fillRect(M, CARD.rule2, INNER, 2);
  const colW = INNER / 3;
  inviteDetails(model).forEach(([label, value], i) => {
    const x = M + colW * i;
    ctx.fillStyle = SLATE;
    ctx.font = `400 28px ${SANS}`;
    ctx.fillText(label, x, CARD.labelBaseline);
    const fit = fitText(ctx, value, {
      weight: 600,
      family: SANS,
      max: 42,
      min: 28,
      maxWidth: colW - 24,
    });
    ctx.fillStyle = INK;
    ctx.font = `600 ${fit.size}px ${SANS}`;
    ctx.fillText(fit.text, x, CARD.valueBaseline);
  });

  // 4. Who booked it and where.
  const host = fitText(ctx, inviteHostLine(model, meta.where || null), {
    weight: 400,
    family: SANS,
    max: 30,
    min: 24,
    maxWidth: INNER,
  });
  ctx.fillStyle = SLATE;
  ctx.font = `400 ${host.size}px ${SANS}`;
  ctx.fillText(host.text, M, CARD.hostBaseline);

  // 5. AU's logo and the app's address.
  if (logo) {
    const h = CARD.logo.h;
    const w = (logo.naturalWidth / logo.naturalHeight) * h;
    ctx.drawImage(logo, M, CARD.logo.y, w, h);
  }
  const address = inviteAddress();
  if (address) {
    const fit = fitText(ctx, address, {
      weight: 600,
      family: SANS,
      max: 28,
      min: 20,
      maxWidth: INNER * 0.6,
    });
    ctx.fillStyle = RED;
    ctx.font = `600 ${fit.size}px ${SANS}`;
    ctx.textAlign = 'right';
    ctx.fillText(fit.text, CARD_WIDTH - M, CARD.addressBaseline);
    ctx.textAlign = 'left';
  }

  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      // JPEG at 0.9: the photo makes a PNG about 1.6 MB; this is a few hundred KB to share.
      canvas.toBlob(resolve, 'image/jpeg', 0.9);
    } catch {
      resolve(null);
    }
  });
  return blob ? new File([blob], inviteFileName(model), { type: 'image/jpeg' }) : null;
}
