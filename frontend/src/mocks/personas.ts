/**
 * Mock personas for the dev persona switcher (only when VITE_USE_MOCKS=true).
 * The chosen persona is stored in localStorage; `GET /me` returns that user.
 */
export type PersonaId =
  | 'signed_out'
  | 'student_new'
  | 'student_pending'
  | 'student_rejected'
  | 'student_terms'
  | 'student_approved'
  | 'student_expired'
  | 'super_admin'
  | 'admin';

export interface Persona {
  id: PersonaId;
  label: string;
  /** The seeded user id this persona signs in as (null = signed out). */
  userId: string | null;
}

export const PERSONAS: readonly Persona[] = [
  { id: 'student_new', label: 'New student (not onboarded)', userId: 'u-student-new' },
  { id: 'student_pending', label: 'Student – waiting', userId: 'u-aarav' },
  { id: 'student_rejected', label: 'Student – photos rejected', userId: 'u-student-rejected' },
  { id: 'student_terms', label: 'Student – just approved (terms)', userId: 'u-student-terms' },
  { id: 'student_approved', label: 'Student – approved', userId: 'u-student-approved' },
  { id: 'student_expired', label: 'Student – access expired', userId: 'u-student-expired' },
  { id: 'super_admin', label: 'Super admin', userId: 'u-sonia' },
  { id: 'admin', label: 'Admin', userId: 'u-ravi' },
  { id: 'signed_out', label: 'Signed out', userId: null },
];

const PERSONA_KEY = 'au-mock-persona';
const LAST_PERSONA_KEY = 'au-mock-last-persona';
const DEFAULT_PERSONA: PersonaId = 'student_approved';

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function getPersonaId(): PersonaId {
  const stored = storage()?.getItem(PERSONA_KEY);
  return PERSONAS.some((p) => p.id === stored) ? (stored as PersonaId) : DEFAULT_PERSONA;
}

export function setPersonaId(id: PersonaId): void {
  const store = storage();
  if (!store) return;
  if (id !== 'signed_out') store.setItem(LAST_PERSONA_KEY, id);
  store.setItem(PERSONA_KEY, id);
}

/** Persona to restore on mock "Sign in with Google" after signing out. */
export function getLastSignedInPersonaId(): PersonaId {
  const stored = storage()?.getItem(LAST_PERSONA_KEY);
  return PERSONAS.some((p) => p.id === stored && p.id !== 'signed_out')
    ? (stored as PersonaId)
    : DEFAULT_PERSONA;
}

export function personaById(id: PersonaId): Persona {
  return PERSONAS.find((p) => p.id === id) ?? PERSONAS[0];
}

/* Extra dev toggles shown in the persona menu. */

const RACE_KEY = 'au-mock-simulate-race';

/** When on, the next booking fails once with 409 SLOT_FULL (to test screen S8). */
export function getSimulateRace(): boolean {
  return storage()?.getItem(RACE_KEY) === 'true';
}

export function setSimulateRace(on: boolean): void {
  storage()?.setItem(RACE_KEY, String(on));
}
