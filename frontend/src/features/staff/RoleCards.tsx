import { CircleCheck, Minus } from 'lucide-react';
import { RadioCard, RadioGroup } from '@/components/ui';
import type { StaffRole } from '@/lib/api/types';
import { ROLE_ORDER, roleCopy } from './roleCopy';
import { StaffRoleTag } from './StaffRoleTag';

export interface RoleCardsProps {
  name: string;
  legend: string;
  value: StaffRole;
  onChange: (role: StaffRole) => void;
  receptionApprovesIds: boolean;
}

/** `<RolePickerCards>`: 3 radio cards with "Best for / Can / Can't" (AD06). */
export function RoleCards({ name, legend, value, onChange, receptionApprovesIds }: RoleCardsProps) {
  return (
    <RadioGroup legend={legend}>
      {ROLE_ORDER.map((role) => {
        const copy = roleCopy(role, receptionApprovesIds);
        return (
          <RadioCard
            key={role}
            name={name}
            value={role}
            checked={value === role}
            onChange={() => onChange(role)}
            label={<StaffRoleTag role={role} />}
            description={`Best for: ${copy.bestFor}`}
          >
            <span className="flex items-start gap-2 text-ink">
              <CircleCheck
                aria-hidden="true"
                size={18}
                strokeWidth={2}
                className="mt-0.5 shrink-0 text-green"
              />
              {copy.can}
            </span>
            {copy.cant && (
              <span className="mt-1 flex items-start gap-2 text-slate">
                <Minus aria-hidden="true" size={18} strokeWidth={2} className="mt-0.5 shrink-0" />
                {copy.cant}
              </span>
            )}
          </RadioCard>
        );
      })}
    </RadioGroup>
  );
}
