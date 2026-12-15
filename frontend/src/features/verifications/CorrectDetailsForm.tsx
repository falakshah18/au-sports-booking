import { useState } from 'react';
import { Banner, Button, Select, useToast } from '@/components/ui';
import { getErrorMessage } from '@/lib/api/errors';
import { usePrograms } from '@/lib/api/queries';
import type { AdminStudent, UpdateVerificationInput } from '@/lib/api/types';
import { admissionYears, graduationYears } from '@/features/onboarding/draft';
import { useUpdateVerification } from './queries';
import { studentName } from './verificationModel';

export interface CorrectDetailsFormProps {
  student: AdminStudent;
  thisYear: number;
  onDone: () => void;
}

/**
 * Correct the programme, admission year and graduation year the student picked
 * (PATCH /admin/users/{id}/verification). The year lists are exactly the ranges onboarding (and
 * the API) accept: admission from this year back 10 years, graduation from the admission year to
 * this year + 10. Correcting never moves the end date (ADR-012). A student who onboarded before
 * the graduation year was asked may keep it empty.
 */
export function CorrectDetailsForm({ student, thisYear, onDone }: CorrectDetailsFormProps) {
  const toast = useToast();
  const { data: programs = [] } = usePrograms();
  const update = useUpdateVerification();
  const [programId, setProgramId] = useState(String(student.program?.id ?? ''));
  const [year, setYear] = useState(String(student.admission_year ?? ''));
  const [graduation, setGraduation] = useState(String(student.graduation_year ?? ''));
  const [error, setError] = useState<string | null>(null);

  const options = programs.map((p) => ({ value: String(p.id), label: p.name }));
  if (student.program && !programs.some((p) => p.id === student.program?.id)) {
    options.unshift({ value: String(student.program.id), label: student.program.name });
  }
  const years = admissionYears(thisYear);
  // Keep a stored year outside today's range visible, so saving other fields doesn't change it.
  if (student.admission_year !== null && !years.includes(student.admission_year)) {
    years.push(student.admission_year);
    years.sort((a, b) => b - a);
  }
  const graduationOptions = graduationYears(thisYear, year ? Number(year) : undefined);
  // A graduation year before a newly picked admission year is dropped: the API then checks the
  // stored one and says which year to pick.
  const graduationValue = graduationOptions.includes(Number(graduation)) ? graduation : '';

  async function save() {
    setError(null);
    const input: UpdateVerificationInput = {};
    if (programId) input.program_id = Number(programId);
    if (year) input.admission_year = Number(year);
    if (graduationValue) input.graduation_year = Number(graduationValue);
    try {
      await update.mutateAsync({ userId: student.id, input });
      toast.show({ message: `${studentName(student)}'s details were updated.`, tone: 'success' });
      onDone();
    } catch (e) {
      setError(getErrorMessage(e));
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-white p-4">
      <p className="font-semibold text-ink">Correct programme or year</p>
      {error && <Banner tone="danger" text={error} />}
      <div className="grid gap-3 sm:grid-cols-3">
        <Select
          label="Programme"
          options={options}
          value={programId}
          onChange={(event) => setProgramId(event.target.value)}
        />
        <Select
          label="Admission year"
          options={years.map((y) => ({ value: String(y), label: String(y) }))}
          value={year}
          onChange={(event) => setYear(event.target.value)}
        />
        <Select
          label="Graduation year"
          placeholder="Not given"
          options={graduationOptions.map((y) => ({ value: String(y), label: String(y) }))}
          value={graduationValue}
          onChange={(event) => setGraduation(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" loading={update.isPending} onClick={() => void save()}>
          Save details
        </Button>
        <Button size="sm" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
