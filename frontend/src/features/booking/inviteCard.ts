/**
 * The Invite friends card: what it says (a pure model, shared by the on-screen preview and the
 * picture) and the 1080 × 1350 PNG drawn on a canvas for the share sheet / "Save image".
 * No dependencies: the canvas uses the app's own self-hosted fonts and the official white logo.
 */
import logoWhite from '@/assets/brand/au-logo-horizontal-white.svg';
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
}

export type InviteBooking = Pick<Booking, 'sport_name' | 'venue_name' | 'start_time' | 'end_time'>;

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
  };
}

/** "Let's play Badminton! I've booked Court 2 for Friday 11 December, 5:00 – 6:00 PM. See you there." */
export function inviteMessage(model: InviteCardModel): string {
  return `Let's play ${model.sport}! I've booked ${model.court} for ${model.day}, ${model.time}. See you there.`;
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

/* ───────────────────────────── Canvas picture ───────────────────────────── */

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;

const RED = '#801214';
const RED_DEEP = '#3f0809';
const GOLD_LIGHT = '#dcc69b';
const INK = '#1f1f1f';
const DISPLAY = '"Playfair Display", Georgia, serif';
const SANS = '"Source Sans 3", "Segoe UI", system-ui, sans-serif';

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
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
  for (let size = max; size >= min; size -= 4) {
    ctx.font = `${weight} ${size}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) return { text, size };
  }
  ctx.font = `${weight} ${min}px ${family}`;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
  return { text: `${cut.trimEnd()}…`, size: min };
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Faint court lines in the lower half, away from the logo's clear space. */
function drawCourtLines(ctx: CanvasRenderingContext2D) {
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.09)';
  ctx.lineWidth = 6;
  const x = 120;
  const y = 470;
  const w = CARD_WIDTH - 240;
  const h = 980;
  ctx.strokeRect(x, y, w, h);
  ctx.beginPath();
  ctx.moveTo(x, y + h / 2);
  ctx.lineTo(x + w, y + h / 2);
  ctx.moveTo(x + w / 2, y);
  ctx.lineTo(x + w / 2, y + h);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x + w / 2, y + h / 2, 120, 0, Math.PI * 2);
  ctx.stroke();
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
 */
export async function renderInviteCard(model: InviteCardModel): Promise<File | null> {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = context2d(canvas);
  if (!ctx || typeof ctx.measureText !== 'function') return null;

  // Without this the first picture can fall back to Georgia/Arial.
  await Promise.allSettled([
    document.fonts?.load(`700 120px ${DISPLAY}`),
    document.fonts?.load(`700 48px ${SANS}`),
    document.fonts?.load(`600 48px ${SANS}`),
  ]);
  const logo = await loadImage(logoWhite);

  // Background: AU red, deepening towards the bottom right.
  const background = ctx.createLinearGradient(0, 0, CARD_WIDTH, CARD_HEIGHT);
  background.addColorStop(0, RED);
  background.addColorStop(1, RED_DEEP);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  drawCourtLines(ctx);

  const left = 96;
  const maxWidth = CARD_WIDTH - left * 2;
  ctx.textBaseline = 'alphabetic';

  if (logo) {
    const height = 96;
    ctx.drawImage(logo, left, 96, height * (382.92 / 125.32), height);
  }

  ctx.fillStyle = GOLD_LIGHT;
  ctx.font = `700 40px ${SANS}`;
  ctx.fillText("YOU'RE INVITED TO PLAY", left, 360);

  const sport = fitText(ctx, model.sport, {
    weight: 700,
    family: DISPLAY,
    max: 150,
    min: 84,
    maxWidth,
  });
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${sport.size}px ${DISPLAY}`;
  ctx.fillText(sport.text, left, 360 + 40 + sport.size);

  const court = fitText(ctx, model.court, {
    weight: 600,
    family: SANS,
    max: 64,
    min: 44,
    maxWidth,
  });
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.font = `600 ${court.size}px ${SANS}`;
  ctx.fillText(court.text, left, 400 + sport.size + 40 + court.size);

  // White ticket with the day and time.
  const ticketY = 860;
  const ticketH = 300;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.25)';
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, left, ticketY, maxWidth, ticketH, 44);
  ctx.fill();
  ctx.restore();

  const inner = maxWidth - 120;
  const day = fitText(ctx, model.day, {
    weight: 600,
    family: SANS,
    max: 52,
    min: 36,
    maxWidth: inner,
  });
  ctx.fillStyle = INK;
  ctx.font = `600 ${day.size}px ${SANS}`;
  ctx.fillText(day.text, left + 60, ticketY + 112);
  const time = fitText(ctx, model.time, {
    weight: 700,
    family: SANS,
    max: 96,
    min: 56,
    maxWidth: inner,
  });
  ctx.fillStyle = RED;
  ctx.font = `700 ${time.size}px ${SANS}`;
  ctx.fillText(time.text, left + 60, ticketY + 112 + 30 + time.size);

  const footer = model.host
    ? `${model.host} booked the whole court · See you there`
    : 'The whole court is booked · See you there';
  const foot = fitText(ctx, footer, { weight: 600, family: SANS, max: 40, min: 28, maxWidth });
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.font = `600 ${foot.size}px ${SANS}`;
  ctx.fillText(foot.text, left, CARD_HEIGHT - 96);

  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob(resolve, 'image/png');
    } catch {
      resolve(null);
    }
  });
  return blob ? new File([blob], inviteFileName(model), { type: 'image/png' }) : null;
}
