import { describe, expect, it } from 'vitest';
import {
  ACTION_LABELS,
  actionLabel,
  actorWords,
  auditWhen,
  changeLines,
  detailLines,
  fieldLabel,
  lineText,
  valueWords,
} from './auditCopy';

describe('auditCopy', () => {
  it('turns action codes into words, tidying unknown ones', () => {
    expect(actionLabel('BLOCK_CREATED')).toBe('Block added');
    expect(actionLabel('STAFF_ROLE_CHANGED')).toBe('Role changed');
    expect(actionLabel('SOMETHING_NEW_HAPPENED')).toBe('Something new happened');
    expect(fieldLabel('capacity')).toBe('Players per time slot');
    expect(fieldLabel('some_new_field')).toBe('Some new field');
  });

  it('writes values in words, never raw codes or booleans', () => {
    expect(valueWords('capacity', 1)).toBe('Whole court');
    expect(valueWords('capacity', 4)).toBe('4 spots');
    expect(valueWords('is_active', false)).toBe('Closed');
    expect(valueWords('is_active', true)).toBe('Open');
    expect(valueWords('quota_scope', 'per_court')).toBe('per court');
    // REVOKED covers a rejected ID and stopped access alike.
    expect(valueWords('verification_status', 'REVOKED')).toBe('Rejected or stopped');
    expect(valueWords('verification_status', 'NEW_STATE')).toBe('NEW_STATE');
    expect(valueWords('weekdays', [0, 2, 4])).toBe('Mon, Wed, Fri');
    expect(valueWords('enable_self_cancellation', true)).toBe('On');
    expect(valueWords('self_cancel_cutoff_mins', 30)).toBe('30 min');
    expect(valueWords('advance_booking_days', 1)).toBe('1 day');
    expect(valueWords('expiry_reminder_days', 7)).toBe('7 days');
    expect(valueWords('verification_validity_months', 6)).toBe('6 months');
    // Programme length is gone (ADR-012): an old audit row that still carries a field this list
    // does not know reads as the tidied key and the plain number, never a crash.
    expect(fieldLabel('legacy_length_years')).toBe('Legacy length years');
    expect(valueWords('legacy_length_years', 4)).toBe('4');
    expect(valueWords('role', 'reception_admin')).toBe('Reception admin');
    expect(valueWords('id_approver_roles', ['super_admin', 'reception_admin'])).toBe(
      'Super admin and Reception admin',
    );
    expect(valueWords('name', '')).toBe('Not set');
    expect(valueWords('verified_until', null)).toBe('Not set');
    expect(valueWords('name', 'कोर्ट १ 🏸')).toBe('कोर्ट १ 🏸');
  });

  it('builds before → after lines, including added and removed keys', () => {
    expect(
      changeLines({
        before: { capacity: 2, maintenance_note: 'Net' },
        after: { capacity: 4, is_active: true },
      }),
    ).toEqual(['Players per time slot: 2 spots → 4 spots', 'Staff note was Net', 'Open: Open']);
    expect(changeLines({})).toEqual([]);
  });

  it('describes programme and renewal changes without any programme length (ADR-012)', () => {
    expect(actionLabel('PROGRAM_CREATED')).toBe('Programme added');
    expect(changeLines({ after: { name: 'BDes' } })).toEqual(['Name: BDes']);
    expect(changeLines({ before: { name: 'BCom' }, after: { name: 'Commerce' } })).toEqual([
      'Name: BCom → Commerce',
    ]);
    expect(
      changeLines({
        before: { verification_validity_months: 6 },
        after: { verification_validity_months: 1 },
      }),
    ).toEqual(['Approved access lasts: 6 months → 1 month']);
  });

  it('keeps words for old rows of removed features (no-show, programmes, courts)', () => {
    expect(actionLabel('BOOKING_NO_SHOW')).toBe('Marked a no-show');
    expect(actionLabel('BOOKING_NO_SHOW_UNDONE')).toBe('No-show undone');
    expect(actionLabel('VENUE_UPDATED')).toBe('Court changed');
    expect(fieldLabel('no_show_after_mins')).toBe('No-show can be marked after');
  });

  it('writes dates, times and hidden or nested values in words (IST)', () => {
    expect(valueWords('verified_until', '2027-06-30')).toBe('Wed 30 Jun 2027');
    expect(valueWords('effective_at', '2026-12-10T18:45:00Z')).toBe('Fri 11 Dec 2026, 12:15 AM');
    expect(valueWords('opening_time', '08:00')).toBe('8:00 AM');
    expect(valueWords('closing_time', '20:30')).toBe('8:30 PM');
    expect(valueWords('closing_time', '00:00')).toBe('12:00 AM');
    expect(valueWords('secret', '[REDACTED]')).toBe('hidden');
    expect(valueWords('deep', '[TRUNCATED]')).toBe('too long to show');
    expect(valueWords('role', 'student')).toBe('Student');
    expect(valueWords('status', 'NO_SHOW')).toBe('No-show');
    expect(valueWords('reason_code', 'PHOTO_UNCLEAR')).toBe('Photo blurry or dark');
    expect(valueWords('odd', { a: 1, nested: { b: 'x' } })).toBe('A: 1; Nested (B: x)');
    expect(valueWords('ids', [])).toBe('None');
    const deep = { a: { b: { c: { d: { e: 1 } } } } };
    expect(valueWords('deep', deep)).not.toMatch(/[{}"]/);
  });

  it('lists details in words, extras included, the reference last, and skips what is shown elsewhere', () => {
    const lines = detailLines({
      before: { opening_time: '08:00', closing_time: '20:00' },
      after: { opening_time: '08:30', closing_time: '20:00' },
      request_id: 'abcdef1234567890',
      target_label: 'Booking rules',
      batch_id: 'b1',
      cancelled_booking_ids: ['1', '2'],
      bulk: true,
      allow_reupload: false,
    }).map(lineText);
    expect(lines).toEqual([
      'Courts open from: 8:00 AM → 8:30 AM',
      'Courts close at: 8:00 PM (unchanged)',
      'Bookings cancelled: 2',
      'Approved with others: Yes',
      'Can send new photos: No',
      'Reference: abcdef12',
    ]);
    expect(detailLines(null)).toEqual([]);
    expect(detailLines({ before: 'abc' as never, after: [1] as never })).toEqual([]);
  });

  it('names the actor: role at the time first (G32), else the current role; system; deleted', () => {
    const current = new Map([['u-1', 'super_admin' as const]]);
    expect(
      actorWords(
        {
          actor_id: 'u-1',
          actor_name: 'Sonia',
          actor_email: 's@x',
          actor_role: 'view_only' as never,
        },
        current,
      ),
    ).toEqual({ name: 'Sonia', role: 'View only', system: false });
    expect(
      actorWords({ actor_id: 'u-1', actor_name: 'Sonia', actor_email: 's@x' }, current),
    ).toEqual({ name: 'Sonia', role: 'Super admin', system: false });
    expect(
      actorWords({ actor_id: 'u-2', actor_name: null, actor_email: 'k@ahduni.edu.in' }, current),
    ).toEqual({ name: 'k@ahduni.edu.in', role: null, system: false });
    expect(
      actorWords(
        {
          actor_id: 'u-3',
          actor_name: '  ',
          actor_email: 'deleted-abc@invalid',
          actor_role: 'student',
        },
        current,
      ),
    ).toEqual({ name: 'Deleted user', role: 'Student', system: false });
    expect(actorWords({ actor_id: null, actor_name: null }, current)).toEqual({
      name: 'System (automatic)',
      role: null,
      system: true,
    });
  });

  it('dates rows in IST, with the year only when it is not this year', () => {
    const now = Date.parse('2026-12-11T14:20:00+05:30');
    expect(auditWhen('2026-12-10T18:45:00Z', now)).toBe('Today, 12:15 AM');
    expect(auditWhen('2026-12-10T18:15:00Z', now)).toBe('Yesterday, 11:45 PM');
    expect(auditWhen('2026-11-03T10:00:00+05:30', now)).toBe('Tue 3 Nov, 10:00 AM');
    expect(auditWhen('2025-11-03T10:00:00+05:30', now)).toBe('Mon 3 Nov 2025, 10:00 AM');
    // Just after midnight on New Year's Day (IST): last night is "Yesterday", earlier days get the year.
    const newYear = Date.parse('2027-01-01T00:30:00+05:30');
    expect(auditWhen('2026-12-31T18:00:00Z', newYear)).toBe('Yesterday, 11:30 PM');
    expect(auditWhen('2026-12-29T10:00:00+05:30', newYear)).toBe('Tue 29 Dec 2026, 10:00 AM');
  });
});

describe('auditCopy: an email sent again (EMAIL_RETRIED, #234) reads in words', () => {
  it('names the email and its queue status, never the template code or ID-check wording', () => {
    // The row the real API writes for POST /admin/email-outbox/{id}/retry.
    const lines = detailLines({
      before: { status: 'FAILED', attempts: 5 },
      after: { status: 'PENDING', attempts: 0 },
      template: 'BOOKING_CANCELLED_BY_ADMIN',
      request_id: '431cec99f23e484395181a0bd74d8341',
    }).map(lineText);
    expect(lines).toEqual([
      "Status: Couldn't be sent → Waiting to be sent",
      'Tries: 5 → 0',
      'Email: Booking cancelled',
      'Reference: 431cec99',
    ]);
    expect(lines.join(' ')).not.toMatch(/BOOKING_CANCELLED_BY_ADMIN|Waiting for a check/);
    // A student's ID check keeps its own words (the backend stores it as verification_status).
    expect(valueWords('verification_status', 'PENDING')).toBe('Waiting for a check');
    expect(valueWords('template', 'SOMETHING_NEW')).toBe('Email');
  });
});

describe('auditCopy: staff booking a court for themselves (ADR-017)', () => {
  it('names both actions in words, never the raw code', () => {
    expect(actionLabel('BOOKING_STAFF_SELF_CREATED')).toBe('Staff booked a court');
    expect(actionLabel('BOOKING_STAFF_SELF_CANCELLED')).toBe('Staff cancelled their booking');
  });
});

describe('auditCopy: the privacy notice and the ID-check reasons (21 Dec 2026)', () => {
  it('names a published privacy notice and published rules in words', () => {
    expect(actionLabel('PRIVACY_PUBLISHED')).toBe('Privacy notice published');
    expect(actionLabel('TERMS_PUBLISHED')).toBe('Rules & regulations published');
  });

  it('lists a publication as the version change and the new text, never "null"', () => {
    const lines = changeLines({
      before: { version: 'built-in', body: null },
      after: { version: '2026-12-22.2', body: '## Who we are\nWe run the app.' },
    });
    expect(lines).toEqual([
      'Version: built-in → 2026-12-22.2',
      'Body: Not set → ## Who we are\nWe run the app.',
    ]);
    expect(lines.join(' ')).not.toMatch(/null|undefined|\[object/);
  });

  it('says "Not an Ahmedabad University ID card", never "AU", for a rejection reason', () => {
    expect(valueWords('reason_code', 'NOT_AU_ID')).toBe('Not an Ahmedabad University ID card');
    expect(detailLines({ reason_code: 'NOT_AU_ID' }).map(lineText)).toEqual([
      'Reason given: Not an Ahmedabad University ID card',
    ]);
    for (const code of [
      'PHOTO_UNCLEAR',
      'NOT_AU_ID',
      'NAME_MISMATCH',
      'PROGRAM_YEAR_MISMATCH',
      'OTHER',
    ]) {
      expect(valueWords('reason_code', code)).not.toMatch(/\bAU\b|_/);
    }
  });

  it('has no action label that says "AU" or shows a raw code', () => {
    for (const [code, label] of Object.entries(ACTION_LABELS)) {
      expect(label, code).not.toMatch(/\bAU\b/);
      expect(label, code).not.toMatch(/[A-Z]{2,}_[A-Z]/);
    }
  });
});
