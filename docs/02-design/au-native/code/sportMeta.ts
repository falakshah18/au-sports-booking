/**
 * Front-end lookup for what the API does not send yet: the sport's initials (for SportMark),
 * where it is played, and its AU photo. Keyed by the sport's name as `GET /sports` returns it.
 * Drop into frontend/src/components/brand/sportMeta.ts and put the photos in
 * frontend/src/assets/sports/ (from assets/photos/ in this kit).
 *
 * CHECK WITH THE SPORTS OFFICE: the `where` values are our best reading of AU's sports page.
 * Long term, `where` and a photo URL belong on the sport (or venue) in the API.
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
import volleyball from '@/assets/sports/volleyball.jpg';

export interface SportMeta {
  initials: string;
  where: string;
  photo: string | null;
  /** One-line caption under the photo ("Badminton hall, University Centre, Level 1"). */
  caption: string;
}

const META: Record<string, SportMeta> = {
  badminton: { initials: 'Bd', where: 'University Centre, Level 1', photo: badminton, caption: 'Badminton hall, University Centre, Level 1' },
  squash: { initials: 'Sq', where: 'University Centre', photo: squash, caption: 'Squash courts, University Centre' },
  'table tennis': { initials: 'Tt', where: 'University Centre', photo: tableTennis, caption: 'Table tennis, University Centre' },
  futsal: { initials: 'Fs', where: 'University Centre rooftop', photo: futsal, caption: 'Futsal, University Centre rooftop' },
  football: { initials: 'Fb', where: 'Sports Complex', photo: football, caption: 'Football ground, Sports Complex' },
  basketball: { initials: 'Bb', where: 'Sports Complex', photo: basketball, caption: 'Basketball, Sports Complex' },
  'lawn tennis': { initials: 'Lt', where: 'Sports Complex', photo: lawnTennis, caption: 'Lawn tennis, Sports Complex' },
  pickleball: { initials: 'Pb', where: 'Sports Complex', photo: pickleball, caption: 'Pickleball, Sports Complex' },
  'cricket nets': { initials: 'Cr', where: 'Sports Complex', photo: cricket, caption: 'Cricket nets, Sports Complex' },
  cricket: { initials: 'Cr', where: 'Sports Complex', photo: cricket, caption: 'Cricket nets, Sports Complex' },
  volleyball: { initials: 'Vb', where: 'Sports Complex', photo: volleyball, caption: 'Volleyball, Sports Complex' },
};

/** A sport the office adds later still gets a mark: initials from its name, no photo. */
export function sportMeta(sportName: string): SportMeta {
  const key = sportName.trim().toLowerCase();
  const known = META[key];
  if (known) return known;
  const words = sportName.trim().split(/\s+/);
  const initials =
    words.length > 1
      ? (words[0][0] + words[1][0]).toUpperCase().replace(/^(.)(.)$/, (_, a, b) => a + b.toLowerCase())
      : (sportName.slice(0, 1).toUpperCase() + sportName.slice(1, 2).toLowerCase());
  return { initials, where: '', photo: null, caption: sportName };
}
