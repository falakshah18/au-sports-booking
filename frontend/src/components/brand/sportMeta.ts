/**
 * Front-end lookup for what the API does not send yet (AU Native, handoff SPEC §4.1): the sport's
 * initials for its SportMark, where it is played, its AU facility photo and the caption under
 * that photo. Keyed by the sport's name as `GET /sports` returns it, case and spaces ignored.
 *
 * CHECK WITH THE SPORTS OFFICE (SPEC §9): the `where` values are our best reading of AU's sports
 * page. Long term, `where` and a photo URL belong on the sport in the API, so the office can change
 * them without a release.
 */
import badminton from '@/assets/invite/badminton.jpg';
import basketball from '@/assets/invite/basketball.jpg';
import cricket from '@/assets/invite/cricket.jpg';
import football from '@/assets/invite/football.jpg';
import futsal from '@/assets/invite/futsal.jpg';
import lawnTennis from '@/assets/invite/lawn-tennis.jpg';
import pickleball from '@/assets/invite/pickleball.jpg';
import squash from '@/assets/invite/squash.jpg';
import tableTennis from '@/assets/invite/table-tennis.jpg';
import campusAerial from '@/assets/sports/university-centre-aerial-hd.jpg';
import volleyball from '@/assets/invite/volleyball.jpg';

export interface SportMeta {
  /** Two letters drawn in the SportMark ("Bd", "Tt"). */
  initials: string;
  /** Where it is played ("University Centre, Level 1"); empty when unknown. */
  where: string;
  /** AU's own photo of the sport being played, or null for a sport the office added later. */
  photo: string | null;
  /** One-line caption under the photo ("Badminton hall, University Centre, Level 1"). */
  caption: string;
  /** Where the play is in the photo, as a CSS position ("48% 64%"): crops keep it in frame. */
  focus: string;
  /** How far small tiles and thumbnails zoom in on `focus`, so the players read at 56–80px. */
  zoom: number;
}

type SportEntry = Omit<SportMeta, 'focus' | 'zoom'>;

/**
 * Framing per photo (AU's own action photos, 952 × 640, from the annual reports, prospectus,
 * Sports Handbook and AU Cup 2024 page; 21 Dec 2026): where the players are, and how far the
 * small square tiles zoom in so they read at 56–104px.
 */
const FRAMING = new Map<string, Pick<SportMeta, 'focus' | 'zoom'>>([
  [badminton, { focus: '36% 62%', zoom: 1.1 }],
  [basketball, { focus: '44% 50%', zoom: 1.1 }],
  [cricket, { focus: '42% 58%', zoom: 1.05 }],
  [football, { focus: '46% 55%', zoom: 1.1 }],
  [futsal, { focus: '74% 62%', zoom: 1.1 }],
  [lawnTennis, { focus: '50% 58%', zoom: 1.15 }],
  [pickleball, { focus: '30% 58%', zoom: 1.1 }],
  [squash, { focus: '36% 52%', zoom: 1.05 }],
  [tableTennis, { focus: '64% 62%', zoom: 1.25 }],
  [volleyball, { focus: '56% 42%', zoom: 1.1 }],
]);
const CENTRED = { focus: '50% 50%', zoom: 1 } as const;

/** The University Centre from above: the sign-in hero (SPEC §4.10). */
export const CAMPUS_PHOTO = campusAerial;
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
  if (known) return { ...known, ...((known.photo && FRAMING.get(known.photo)) || CENTRED) };
  return {
    initials: initialsFor(sportName),
    where: '',
    photo: null,
    caption: sportName.trim(),
    ...CENTRED,
  };
}
