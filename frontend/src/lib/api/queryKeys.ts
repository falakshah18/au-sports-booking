import type {
  AuditParams,
  BlockListParams,
  HistoryParams,
  IsoDate,
  IsoDateTime,
  UserListParams,
} from './types';

/**
 * Query key factory. Keys are hierarchical so a prefix invalidates everything below it,
 * e.g. `invalidateQueries({ queryKey: queryKeys.slots.all })` refreshes every slot grid.
 * Feature folders may add keys, but should nest them under these roots.
 */
export const queryKeys = {
  me: ['me'] as const,
  terms: ['terms'] as const,
  privacy: ['privacy'] as const,
  sports: ['sports'] as const,

  slots: {
    all: ['slots'] as const,
    grid: (sportId: number | undefined, date?: IsoDate) =>
      ['slots', sportId ?? null, date ?? 'today'] as const,
    /** `GET /slots/summary`: under `slots`, so a booking or cancellation refreshes the tiles too. */
    summary: (date?: IsoDate) => ['slots', 'summary', date ?? 'today'] as const,
  },
  quota: {
    all: ['quota'] as const,
    byDate: (date?: IsoDate) => ['quota', date ?? 'today'] as const,
  },
  myBookings: ['my-bookings'] as const,

  admin: {
    all: ['admin'] as const,
    home: ['admin', 'home'] as const,
    settings: ['admin', 'settings'] as const,
    /** Today board + slot rosters share the 'bookings' prefix so one invalidation refreshes both. */
    bookingsAll: ['admin', 'bookings'] as const,
    today: (params: { date?: IsoDate; sport_id?: number } = {}) =>
      ['admin', 'bookings', 'today', params] as const,
    roster: (params: { venue_id: number; start: IsoDateTime }) =>
      ['admin', 'bookings', 'roster', params] as const,
    users: (params: UserListParams = {}) => ['admin', 'users', params] as const,
    usersAll: ['admin', 'users'] as const,
    blocks: (params: BlockListParams = {}) => ['admin', 'blocks', params] as const,
    blocksAll: ['admin', 'blocks'] as const,
    sports: ['admin', 'sports'] as const,

    staff: ['admin', 'staff'] as const,
    terms: ['admin', 'terms'] as const,
    privacy: ['admin', 'privacy'] as const,
    history: (params: HistoryParams = {}) => ['admin', 'history', params] as const,
    historyAll: ['admin', 'history'] as const,
    audit: (params: AuditParams = {}) => ['admin', 'audit', params] as const,
    auditAll: ['admin', 'audit'] as const,
    emailOutbox: ['admin', 'email-outbox'] as const,
  },
} as const;
