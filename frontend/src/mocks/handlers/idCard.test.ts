import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, idCardSvg, resetDb } from '../db';
import { server } from '../node';
import { setPersonaId, type PersonaId } from '../personas';
import { findUser } from '../rules';

/*
 * `GET /admin/users/{id}/id-card/{side}` in the mock (22 Dec 2026): staff who review IDs see the
 * booker's ID card on Today, so approved students' photos are served too, even where the seed
 * left no upload time. The placeholder card is portrait, like the Ahmedabad University card.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

function idCard(persona: PersonaId, userId: string, side = 'front') {
  setPersonaId(persona);
  return fetch(`/api/v1/admin/users/${encodeURIComponent(userId)}/id-card/${side}`);
}

/** An approved student from the seed pool: approved, but with no upload time on file. */
const approvedPoolStudent = () =>
  db.users.find(
    (u) => u.role === 'student' && u.verification_status === 'APPROVED' && !u.id_card_uploaded_at,
  )!;

const parse = (svg: string) => new DOMParser().parseFromString(svg, 'image/svg+xml');

describe('GET /admin/users/{id}/id-card/{side} (mock)', () => {
  it.each(['super_admin', 'admin'] as const)(
    'serves an approved student’s front and back to %s, even with no upload time on file',
    async (persona) => {
      const student = approvedPoolStudent();
      expect(student).toBeDefined();
      for (const side of ['front', 'back']) {
        const response = await idCard(persona, student.id, side);
        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toBe('image/svg+xml');
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(await response.text()).toContain('<svg');
      }
    },
  );

  it('serves a waiting student’s photos (the ID checks queue)', async () => {
    const response = await idCard('admin', 'u-aarav');
    expect(response.status).toBe(200);
  });

  it('has no photo for a new student who never sent any, or for a staff member (staff bookings)', async () => {
    expect(findUser('u-student-new')!.id_card_uploaded_at).toBeFalsy();
    expect((await idCard('admin', 'u-student-new')).status).toBe(404);
    // A staff booker has no ID card on file: Today shows none for staff bookings.
    expect((await idCard('super_admin', 'u-pooja')).status).toBe(404);
    expect((await idCard('super_admin', 'u-no-such-user')).status).toBe(404);
  });

  it.each(['left', 'FRONT', '..%2Ffront', '0'])('refuses the side %j with 404', async (side) => {
    expect((await idCard('admin', approvedPoolStudent().id, side)).status).toBe(404);
  });

  it('is for staff who review IDs only: students get 403, signed out 401', async () => {
    const student = approvedPoolStudent();
    expect((await idCard('student_approved', student.id)).status).toBe(403);
    // Not even their own card through the staff address.
    expect((await idCard('student_approved', 'u-student-approved')).status).toBe(403);
    expect((await idCard('signed_out', student.id)).status).toBe(401);
  });
});

describe('the mock ID card image', () => {
  it.each(['front', 'back'] as const)(
    'the %s is portrait, like the real card (54 x 85.6)',
    (side) => {
      const svg = parse(idCardSvg(findUser('u-aarav')!, side)).documentElement;
      expect(svg.getAttribute('viewBox')).toBe('0 0 540 856');
      expect(Number(svg.getAttribute('height'))).toBeGreaterThan(Number(svg.getAttribute('width')));
    },
  );

  it('draws the student’s name on the front and says it is not a real document', () => {
    const svg = idCardSvg(findUser('u-aarav')!, 'front');
    expect(svg).toContain('Aarav Patel');
    expect(svg).toContain('Mock ID card, not a real document');
  });

  it.each([
    ['an ampersand', 'Tom & Jerry'],
    ['markup', '<script>alert(1)</script>'],
    ['quotes and a closing tag', `O'Neil "</text><image href='x'/>`],
  ])('stays a valid image when the name has %s, and shows the name as text', (_label, name) => {
    const user = { ...findUser('u-aarav')!, full_name: name };
    const doc = parse(idCardSvg(user, 'front'));
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(doc.getElementsByTagName('script')).toHaveLength(0);
    expect(doc.getElementsByTagName('image')).toHaveLength(0);
    expect([...doc.getElementsByTagName('text')].map((t) => t.textContent)).toContain(name);
  });
});
