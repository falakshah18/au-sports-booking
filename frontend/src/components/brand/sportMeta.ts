/**
 * Front-end lookup for what the API does not send yet (AU Native, handoff SPEC §4.1): the sport's
 * initials for its SportMark, where it is played, its AU facility photo and the caption under
 * that photo. Keyed by the sport's name as `GET /sports` returns it, case and spaces ignored.
 *
 * CHECK WITH THE SPORTS OFFICE (SPEC §9): the `where` values are our best reading of AU's sports
 * page. Long term, `where` and a photo URL belong on the sport in the API, so the office can change
 * them without a release.
 */
// WebP, 952 px wide (banners, the confirm sheet, the invite card) and 480 px wide (tiles and
// thumbnails, through `photoSrcSet`), so a phone never downloads a large photo for a 56–104px tile.
import badminton from '@/assets/invite/badminton.webp';
import badmintonSmall from '@/assets/invite/badminton-480.webp';
import basketball from '@/assets/invite/basketball.webp';
import basketballSmall from '@/assets/invite/basketball-480.webp';
import cricket from '@/assets/invite/cricket.webp';
import cricketSmall from '@/assets/invite/cricket-480.webp';
import football from '@/assets/invite/football.webp';
import footballSmall from '@/assets/invite/football-480.webp';
import futsal from '@/assets/invite/futsal.webp';
import futsalSmall from '@/assets/invite/futsal-480.webp';
import lawnTennis from '@/assets/invite/lawn-tennis.webp';
import lawnTennisSmall from '@/assets/invite/lawn-tennis-480.webp';
import pickleball from '@/assets/invite/pickleball.webp';
import pickleballSmall from '@/assets/invite/pickleball-480.webp';
import squash from '@/assets/invite/squash.webp';
import squashSmall from '@/assets/invite/squash-480.webp';
import tableTennis from '@/assets/invite/table-tennis.webp';
import tableTennisSmall from '@/assets/invite/table-tennis-480.webp';
import volleyball from '@/assets/invite/volleyball.webp';
import volleyballSmall from '@/assets/invite/volleyball-480.webp';
// The sign-in hero: 1800 × 930 for desktop, and a 790 × 930 crop of it (same pixels, centred on
// the hero's 56% focus) for portrait phones, which only ever show that part of it.
import campusAerial from '@/assets/sports/university-centre-aerial.webp';
import campusAerialPortrait from '@/assets/sports/university-centre-aerial-portrait.webp';

export interface SportMeta {
  /** Two letters drawn in the SportMark ("Bd", "Tt"). */
  initials: string;
  /** Where it is played ("University Centre, Level 1"); empty when unknown. */
  where: string;
  /** AU's own photo of the sport being played, or null for a sport the office added later. */
  photo: string | null;
  /** `srcset` of the photo ("<480 px> 480w, <952 px> 952w"), or null with no photo. */
  photoSrcSet: string | null;
  /** One-line caption under the photo ("Badminton hall, University Centre, Level 1"). */
  caption: string;
  /** Where the play is in the photo, as a CSS position ("48% 64%"): crops keep it in frame. */
  focus: string;
  /** How far small tiles and thumbnails zoom in on `focus`, so the players read at 56–80px. */
  zoom: number;
}

type SportEntry = Omit<SportMeta, 'focus' | 'zoom' | 'photoSrcSet'>;
type Framing = Pick<SportMeta, 'focus' | 'zoom'> & { small: string };

/**
 * Framing per photo (AU's own action photos, 952 × 640, from the annual reports, prospectus,
 * Sports Handbook and AU Cup 2024 page; 21 Dec 2026): where the players are, and how far the
 * small square tiles zoom in so they read at 56–104px.
 */
const FRAMING = new Map<string, Framing>([
  [badminton, { focus: '36% 62%', zoom: 1.1, small: badmintonSmall }],
  [basketball, { focus: '44% 50%', zoom: 1.1, small: basketballSmall }],
  [cricket, { focus: '42% 58%', zoom: 1.05, small: cricketSmall }],
  [football, { focus: '46% 55%', zoom: 1.1, small: footballSmall }],
  [futsal, { focus: '74% 62%', zoom: 1.1, small: futsalSmall }],
  [lawnTennis, { focus: '50% 58%', zoom: 1.15, small: lawnTennisSmall }],
  [pickleball, { focus: '30% 58%', zoom: 1.1, small: pickleballSmall }],
  [squash, { focus: '36% 52%', zoom: 1.05, small: squashSmall }],
  [tableTennis, { focus: '64% 62%', zoom: 1.25, small: tableTennisSmall }],
  [volleyball, { focus: '56% 42%', zoom: 1.1, small: volleyballSmall }],
]);
const CENTRED = { focus: '50% 50%', zoom: 1 } as const;

/** Width of the large sport photos (the small ones are 480 px wide). */
export const PHOTO_WIDTH = 952;
export const PHOTO_HEIGHT = 640;

/** The University Centre from above: the sign-in hero (SPEC §4.10), 1800 × 930. */
export const CAMPUS_PHOTO = campusAerial;
/** The part of the hero a portrait phone shows (790 × 930), for `<source media>`. */
export const CAMPUS_PHOTO_PORTRAIT = campusAerialPortrait;
export const CAMPUS_CAPTION = 'The University Centre. Futsal is on the roof.';

const META: Record<string, SportEntry> = {
  badminton: {
    initials: 'Bd',
    where: 'University Centre, Level 1',
    photo: badminton,
    caption: 'Badminton hall, University Centre, Level 1',
  },
  squash: {
    initials: 'Sq',
    where: 'University Centre',
    photo: squash,
    caption: 'Squash courts, University Centre',
  },
  'table tennis': {
    initials: 'Tt',
    where: 'University Centre',
    photo: tableTennis,
    caption: 'Table tennis, University Centre',
  },
  futsal: {
    initials: 'Fs',
    where: 'University Centre rooftop',
    photo: futsal,
    caption: 'Futsal, University Centre rooftop',
  },
  football: {
    initials: 'Fb',
    where: 'Sports Complex',
    photo: football,
    caption: 'Football ground, Sports Complex',
  },
  basketball: {
    initials: 'Bb',
    where: 'Sports Complex',
    photo: basketball,
    caption: 'Basketball, Sports Complex',
  },
  'lawn tennis': {
    initials: 'Lt',
    where: 'Sports Complex',
    photo: lawnTennis,
    caption: 'Lawn tennis, Sports Complex',
  },
  // Production has one shared sport for the tennis court (open item 33, #307).
  'tennis / pickleball': {
    initials: 'Tp',
    where: 'Sports Complex',
    photo: lawnTennis,
    caption: 'Tennis and pickleball court, Sports Complex',
  },
  tennis: {
    initials: 'Tn',
    where: 'Sports Complex',
    photo: lawnTennis,
    caption: 'Tennis court, Sports Complex',
  },
  pickleball: {
    initials: 'Pb',
    where: 'Sports Complex',
    photo: pickleball,
    caption: 'Pickleball, Sports Complex',
  },
  'cricket nets': {
    initials: 'Cr',
    where: 'Sports Complex',
    photo: cricket,
    caption: 'Cricket nets, Sports Complex',
  },
  cricket: {
    initials: 'Cr',
    where: 'Sports Complex',
    photo: cricket,
    caption: 'Cricket nets, Sports Complex',
  },
  volleyball: {
    initials: 'Vb',
    where: 'Sports Complex',
    photo: volleyball,
    caption: 'Volleyball, Sports Complex',
  },
};

/** Case and spacing never matter: "Table Tennis" (production) and "Table tennis" (mocks) match. */
function lookupKey(sportName: string): string {
  return sportName.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Initials for a sport the office adds later: first letters of two words, or the first two. */
export function initialsFor(sportName: string): string {
  const words = sportName
    .trim()
    .split(/[\s/&,-]+/)
    .filter(Boolean);
  if (words.length === 0) return '';
  const pair = words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2);
  return pair.charAt(0).toUpperCase() + pair.slice(1).toLowerCase();
}

/** What the app knows about a sport. A sport the office adds later still gets a mark, no photo. */
export function sportMeta(sportName: string): SportMeta {
  const key = lookupKey(sportName);
  const known = META[key] ?? META[key.split('/')[0].trim()];
  if (known) {
    const framing = known.photo ? FRAMING.get(known.photo) : undefined;
    if (!framing) return { ...known, photoSrcSet: null, ...CENTRED };
    const { small, ...frame } = framing;
    return {
      ...known,
      photoSrcSet: `${small} 480w, ${known.photo} ${PHOTO_WIDTH}w`,
      ...frame,
    };
  }
  return {
    initials: initialsFor(sportName),
    where: '',
    photo: null,
    photoSrcSet: null,
    caption: sportName.trim(),
    ...CENTRED,
  };
}
