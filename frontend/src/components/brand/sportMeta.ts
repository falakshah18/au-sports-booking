/**
 * Front-end lookup for what the API does not send yet (AU Native, handoff SPEC §4.1): the sport's
 * initials for its SportMark, where it is played, its AU facility photo and the caption under
 * that photo. Keyed by the sport's name as `GET /sports` returns it, case and spaces ignored.
 *
 * CHECK WITH THE SPORTS OFFICE (SPEC §9): the `where` values are our best reading of AU's sports
 * page. Long term, `where` and a photo URL belong on the sport in the API, so the office can change
 * them without a release.
 */
import badminton from '@/assets/sports/badminton.jpg';
import basketball from '@/assets/sports/basketball.jpg';
import cricket from '@/assets/sports/cricket.jpg';
import football from '@/assets/sports/football.jpg';
import futsal from '@/assets/sports/futsal.jpg';
import lawnTennis from '@/assets/sports/lawn-tennis.jpg';
import pickleball from '@/assets/sports/pickleball.jpg';
import squash from '@/assets/sports/squash.jpg';
import tableTennis from '@/assets/sports/table-tennis.jpg';
import campusAerial from '@/assets/sports/university-centre-aerial.jpg';
import volleyball from '@/assets/sports/volleyball.jpg';

export interface SportMeta {
  /** Two letters drawn in the SportMark ("Bd", "Tt"). */
  initials: string;
  /** Where it is played ("University Centre, Level 1"); empty when unknown. */
  where: string;
  /** AU's own facility photo, or null for a sport the office added later. */
  photo: string | null;
  /** One-line caption under the photo ("Badminton hall, University Centre, Level 1"). */
  caption: string;
}

/** The University Centre from above: the sign-in hero (SPEC §4.10). */
export const CAMPUS_PHOTO = campusAerial;
export const CAMPUS_CAPTION = 'The University Centre. Futsal is on the roof.';

const META: Record<string, SportMeta> = {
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
  if (known) return known;
  return { initials: initialsFor(sportName), where: '', photo: null, caption: sportName.trim() };
}
