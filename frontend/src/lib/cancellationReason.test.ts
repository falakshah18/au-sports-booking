import { describe, expect, it } from 'vitest';
import {
  officeReasonForStaff,
  officeReasonForStudent,
  VERIFICATION_EXPIRED,
} from './cancellationReason';

describe('office cancellation reasons', () => {
  it('turns VERIFICATION_EXPIRED into a plain sentence for students and staff', () => {
    expect(officeReasonForStudent(VERIFICATION_EXPIRED)).toEqual({
      text: 'Your ID check runs out before this date, so this booking was cancelled.',
      quoted: false,
    });
    expect(officeReasonForStaff(VERIFICATION_EXPIRED)).toBe('ID check expired');
  });

  it('quotes free text and falls back when there is no reason', () => {
    expect(officeReasonForStudent(' Court repair ')).toEqual({
      text: 'Court repair',
      quoted: true,
    });
    expect(officeReasonForStudent(null)).toEqual({
      text: 'The sports office cancelled this booking.',
      quoted: false,
    });
    expect(officeReasonForStaff('')).toBeNull();
  });
});
