/**
 * The terms and conditions the mock serves (`GET /terms`, #150): a copy of `TERMS_VERSION` and
 * `TERMS_RULES` in backend/app/services/terms.py. backend/tests/unit/test_terms.py reads this file
 * and fails when the two differ, so change both together.
 */
import type { Terms } from '@/lib/api/types';

export const MOCK_TERMS: Terms = {
  version: '2026-12-14',
  rules: [
    'Only current Ahmedabad University students, faculty and staff whose ID check is approved may book and play.',
    'Alumni, past students and past faculty are not allowed to play; outside members and family are not allowed to play.',
    'Book only for yourself, and bring your AU ID card: staff may ask to see it at the court.',
    'Keep to the booking rules shown in the app: how many bookings a day, when you can book and until when you can cancel.',
    "Come on time. If you don't come, staff can mark you as a no-show.",
    "If you can't come, cancel in the app so someone else can play.",
    'The sports office may block a court or cancel a booking for an event, repairs or safety. We email you when that happens.',
    'If you break these rules, the sports office can stop your access.',
    'You accept these terms again each time you renew your ID check.',
  ],
};
